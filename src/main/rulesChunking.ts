// Pure rules/reference chunking, source classification and query building.
// No filesystem/electron/DB imports live here — the module is deliberately
// unit-testable in isolation and reusable if the retrieval backend changes.

import type { RulesHit } from '../shared/types'

export interface ReferenceChunk {
  /** chunk body as indexed and shown to the model (without injected headings) */
  text: string
  /** breadcrumb of parent markdown headings, e.g. "Pravidla › Grapple" */
  heading: string
  /** 1-based line in the source markdown, or in the extracted page text for PDFs */
  startLine: number
  endLine: number
  /** 1-based PDF page; undefined for markdown */
  page?: number
}

export interface ChunkingOptions {
  /** target maximum chunk size in characters (~4 chars/token for Czech/English) */
  maxChars?: number
  /** repeated tail context carried into the next chunk inside the same section */
  overlapChars?: number
}

const DEFAULT_MAX_CHARS = 1400
const DEFAULT_OVERLAP_CHARS = 180

interface TextBlock {
  text: string
  heading: string
  startLine: number
  endLine: number
}

function normalizedOptions(options: ChunkingOptions): { maxChars: number; overlapChars: number } {
  const maxChars = Math.max(80, Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS))
  const requestedOverlap = Math.max(0, Math.floor(options.overlapChars ?? DEFAULT_OVERLAP_CHARS))
  // overlap must leave clear forward progress even when a boundary is unfavorable
  const overlapChars = Math.min(requestedOverlap, Math.floor(maxChars * 0.35))
  return { maxChars, overlapChars }
}

/** diacritic/case-insensitive fold for Czech text matching */
export function foldSearchText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

const MARKDOWN_INLINE_CLEAN_RE = /\*\*|__|`|\[([^\]]*)\]\([^)]*\)/g

export function cleanMarkdownHeading(raw: string): string {
  return raw.trim().replace(MARKDOWN_INLINE_CLEAN_RE, '$1').trim()
}

function headingPath(headings: string[]): string {
  return headings
    .slice(1)
    .filter(Boolean)
    .join(' › ')
}

/** parse markdown into paragraph blocks, each annotated with its current heading
 * breadcrumb and exact source line span. Fenced code is ignored just like in the
 * lore index — it usually contains commands/templates, not retrievable prose. */
function markdownBlocks(markdown: string): TextBlock[] {
  const blocks: TextBlock[] = []
  const headings = Array.from({ length: 7 }, () => '')
  let para: { text: string; line: number }[] = []
  let fence: '```' | '~~~' | null = null

  const flush = (): void => {
    if (!para.length) return
    const text = para.map((l) => l.text).join('\n').trim()
    if (text) {
      blocks.push({
        text,
        heading: headingPath(headings),
        startLine: para[0].line,
        endLine: para[para.length - 1].line
      })
    }
    para = []
  }

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    const fenceMark = trimmed.startsWith('```') ? '```' : trimmed.startsWith('~~~') ? '~~~' : null
    if (fence) {
      if (fenceMark === fence) fence = null
      continue
    }
    if (fenceMark) {
      flush()
      fence = fenceMark
      continue
    }

    const h = raw.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (h) {
      flush()
      const level = h[1].length
      headings[level] = cleanMarkdownHeading(h[2])
      for (let deeper = level + 1; deeper <= 6; deeper++) headings[deeper] = ''
      continue
    }

    if (!trimmed) {
      flush()
      continue
    }
    para.push({ text: raw.trimEnd(), line: i + 1 })
  }
  flush()
  return blocks
}

function newlineOffsets(text: string): number[] {
  const offsets: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) offsets.push(i)
  }
  return offsets
}

/** number of the 1-based line containing `offset`, given offsets of newline chars */
function lineAtOffset(offsets: number[], offset: number): number {
  let lo = 0
  let hi = offsets.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] < offset) lo = mid + 1
    else hi = mid
  }
  return lo + 1
}

/** split one oversize paragraph/block by characters, preferring newline/word
 * boundaries and carrying `overlapChars` of trailing context into the next piece. */
function splitLongBlock(block: TextBlock, maxChars: number, overlapChars: number): TextBlock[] {
  const text = block.text
  if (text.length <= maxChars) return [block]
  const offsets = newlineOffsets(text)
  const pieces: TextBlock[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const minUsefulEnd = start + Math.floor(maxChars * 0.55)
      // lastIndexOf is inclusive; search inside the current slice so choosing
      // a boundary can never extend the piece past maxChars by one character.
      const newline = text.lastIndexOf('\n', end - 1)
      const space = text.lastIndexOf(' ', end - 1)
      if (newline >= minUsefulEnd) end = newline + 1
      else if (space >= minUsefulEnd) end = space + 1
    }

    const rawPiece = text.slice(start, end)
    const leading = rawPiece.match(/^\s*/)?.[0].length ?? 0
    const trailing = rawPiece.match(/\s*$/)?.[0].length ?? 0
    const contentStart = Math.min(end, start + leading)
    const contentEnd = Math.max(contentStart, end - trailing)
    if (contentEnd > contentStart) {
      const relStartLine = lineAtOffset(offsets, contentStart)
      const relEndLine = lineAtOffset(offsets, Math.max(contentStart, contentEnd - 1))
      pieces.push({
        text: text.slice(contentStart, contentEnd),
        heading: block.heading,
        startLine: block.startLine + relStartLine - 1,
        endLine: block.startLine + relEndLine - 1
      })
    }
    if (end >= text.length) break
    const pieceLen = end - start
    const nextStart = end - Math.min(overlapChars, Math.max(0, pieceLen - 1))
    if (nextStart <= start) start = end // defensive: never loop forever on pathological input
    else start = nextStart
  }
  return pieces
}

function overlapTail(text: string, overlapChars: number): string {
  if (!overlapChars || text.length < overlapChars * 0.8) return ''
  const tail = text.slice(-overlapChars)
  // avoid starting mid-word when possible
  const firstBoundary = tail.search(/\s/)
  const clean = (firstBoundary >= 0 ? tail.slice(firstBoundary + 1) : tail).trim()
  return clean.length >= 24 ? clean : ''
}

/** pack section-annotated paragraph blocks into bounded chunks. Chunks never
 * cross a heading boundary; when a section continues in another chunk, a short
 * overlapping tail is repeated while the full parent heading breadcrumb is kept
 * separately in `heading` (and indexed by the retrieval layer). */
function packBlocks(blocks: TextBlock[], options: ChunkingOptions): ReferenceChunk[] {
  const { maxChars, overlapChars } = normalizedOptions(options)
  const chunks: ReferenceChunk[] = []
  let cur: TextBlock | null = null

  const flush = (): void => {
    if (!cur) return
    const text = cur.text.trim()
    if (text) chunks.push({ ...cur, text })
    cur = null
  }

  for (const block of blocks) {
    if (block.text.length > maxChars) {
      flush()
      for (const piece of splitLongBlock(block, maxChars, overlapChars)) {
        chunks.push({ ...piece, text: piece.text.trim() })
      }
      continue
    }

    if (cur && cur.heading !== block.heading) flush()
    if (!cur) {
      cur = { ...block }
      continue
    }

    const separator = '\n\n'
    if (cur.text.length + separator.length + block.text.length <= maxChars) {
      cur.text += separator + block.text
      cur.endLine = block.endLine
      continue
    }

    const tail = overlapTail(cur.text, overlapChars)
    flush()
    const seed = tail && tail.length + separator.length + block.text.length <= maxChars
      ? tail + separator
      : ''
    // The citation line points at the first new content; the repeated tail is
    // only retrieval context and lies inside the same section anyway.
    cur = {
      text: seed + block.text,
      heading: block.heading,
      startLine: block.startLine,
      endLine: block.endLine
    }
  }
  flush()
  return chunks
}

/** chunk markdown by headings and paragraphs. Parent heading breadcrumbs are
 * retained even when a long section is split across multiple chunks. */
export function chunkMarkdown(markdown: string, options: ChunkingOptions = {}): ReferenceChunk[] {
  return packBlocks(markdownBlocks(markdown), options)
}

function plainTextBlocks(text: string, pageNumber?: number): TextBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: TextBlock[] = []
  let para: { text: string; line: number }[] = []
  const flush = (): void => {
    if (!para.length) return
    const body = para.map((l) => l.text).join('\n').trim()
    if (body) {
      blocks.push({
        text: body,
        heading: '',
        startLine: para[0].line,
        endLine: para[para.length - 1].line
      })
    }
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    // Positional PDF text (especially character sheets) often contains large
    // visual padding. Retrieval does not need the alignment; collapsing it keeps
    // chunks semantic instead of spending most of the char budget on spaces.
    const line = lines[i].trim().replace(/\s{2,}/g, ' ')
    // Drop only likely physical page numbers at the top/bottom margin. A bare
    // numeric line elsewhere can be meaningful data (spell DC, ability score or
    // a character-sheet value), so recall wins over aggressive cleanup.
    const likelyPageNumber =
      pageNumber !== undefined &&
      Number(line) === pageNumber &&
      /^\d{1,4}$/.test(line) &&
      lines.length > 8 &&
      (i < 3 || i >= lines.length - 3)
    if (!line || likelyPageNumber) {
      flush()
      continue
    }
    para.push({ text: line, line: i + 1 })
  }
  flush()
  return blocks
}

/** chunk pdftotext output. Form feeds split physical pages, so every chunk gets
 * a stable page citation. `startLine` is the line inside that extracted page —
 * useful for debugging, but the page number is the primary citation. */
export function chunkPdfText(pdfText: string, options: ChunkingOptions = {}): ReferenceChunk[] {
  const chunks: ReferenceChunk[] = []
  const pages = pdfText.replace(/\r\n?/g, '\n').split('\f')
  for (let p = 0; p < pages.length; p++) {
    const pageText = pages[p].trim()
    if (!pageText) continue
    for (const chunk of packBlocks(plainTextBlocks(pageText, p + 1), options)) {
      chunks.push({ ...chunk, page: p + 1 })
    }
  }
  return chunks
}

// ---- deterministic source classification ----

export type RulesSourceKind = 'markdown' | 'pdf'

export interface RulesSourceClassification {
  ownerCampaign: string
  ruleLike: boolean
  /** whether this file is part of this campaign's retrieval corpus */
  eligible: boolean
  /** dynamic scope seen by the current campaign; PDFs are deliberately global */
  scope: 'campaign' | 'global'
  /** lower is better; cross-campaign non-rule markdown (3) is filtered out */
  priority: number
}

const RULE_TOKENS = new Set([
  'pravidla',
  'pravidlo',
  'rules',
  'rule',
  'homebrew',
  'phb',
  'dmg',
  'reference',
  'referencni',
  'tahak',
  'prirucka',
  'handbook',
  'guide'
])

function pathParts(rel: string): { stemTokens: string[]; allTokens: string[]; normalized: string } {
  const normalized = foldSearchText(rel).replace(/\\/g, '/')
  const parts = normalized.split('/')
  const filename = parts[parts.length - 1] ?? normalized
  const stem = filename.replace(/\.[^.]+$/, '')
  const splitTokens = (s: string): string[] => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return {
    stemTokens: splitTokens(stem),
    allTokens: splitTokens(normalized),
    normalized
  }
}

/** deterministic rule/reference filename heuristic — `dm-pravidla`, `pravidla`,
 * `rules`, PHB/DMG/handbook-ish names, quick references and DM screens. It is
 * intentionally filename/path based, never content-sniffing, so selection stays
 * explainable and stable. */
export function isRuleLikePath(rel: string): boolean {
  const { stemTokens, allTokens, normalized } = pathParts(rel)
  if (stemTokens.some((t) => RULE_TOKENS.has(t))) return true
  if (allTokens.includes('rules') || allTokens.includes('pravidla')) return true
  if (/player'?s[-\s]+handbook|players[-\s]+handbook|dungeon[-\s]+masters?[-\s]+guide/.test(normalized)) return true
  if (/(^|\/|[-_\s])dm[-_\s]+(pravidla|quick|screen)([-_\s.]|$)/.test(normalized)) return true
  if (/(^|\/)dm-screen(\/|[-_\s.]|$)/.test(normalized)) return true
  return false
}

export function ownerCampaignFromRel(rel: string): string {
  const normalized = rel.replace(/\\/g, '/')
  return normalized.includes('/') ? normalized.split('/')[0] : '.'
}

/** classify one file for the current campaign.
 *
 * Corpus contract:
 * - current-campaign markdown: eligible, highest rank (homebrew/session-specific
 *   rules should override generic references),
 * - rule-like markdown anywhere: globally eligible,
 * - root markdown: globally eligible but lower rank,
 * - every PDF: globally eligible (rule PDFs rank with rule markdown; character
 *   sheets and other PDFs sit one tier lower),
 * - non-rule markdown from other campaigns: not part of the rules corpus.
 */
export function classifyRulesSource(
  rel: string,
  kind: RulesSourceKind,
  currentCampaign: string
): RulesSourceClassification {
  const ownerCampaign = ownerCampaignFromRel(rel)
  const ruleLike = isRuleLikePath(rel)
  const isCurrentMarkdown = kind === 'markdown' && ownerCampaign === currentCampaign
  const eligible = isCurrentMarkdown || ruleLike || kind === 'pdf' || ownerCampaign === '.'
  const priority = isCurrentMarkdown ? 0 : ruleLike ? 1 : kind === 'pdf' || ownerCampaign === '.' ? 2 : 3
  return {
    ownerCampaign,
    ruleLike,
    eligible,
    scope: isCurrentMarkdown ? 'campaign' : 'global',
    priority
  }
}

// ---- FTS query building / excerpts ----

const QUERY_STOPWORDS = new Set([
  'jak', 'jaky', 'jaka', 'jake', 'funguje', 'fungovat', 'co', 'proc', 'kdyz',
  'je', 'jsou', 'jsem', 'jsme', 'v', 've', 'na', 'se', 'si', 'do', 'z', 'ze',
  'za', 'pro', 'a', 'i', 'o', 'u', 'k', 'ke', 's', 'ze', 'muzu', 'muze', 'mohu',
  'znamena', 'the', 'a', 'an', 'of', 'to', 'in', 'how', 'what', 'when', 'does',
  'do', 'is', 'are', 'can', 'does', 'work', 'works'
])

/** normalize a natural-language Czech/English question into distinctive FTS
 * tokens: diacritics folded, punctuation split, stopwords removed, deduped. */
export function tokenizeSearchQuery(query: string, maxTokens = 8): string[] {
  const raw = foldSearchText(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2)
  const useful = raw.filter((t) => !QUERY_STOPWORDS.has(t))
  const source = useful.length ? useful : raw
  const out: string[] = []
  for (const token of source) {
    if (out.includes(token)) continue
    out.push(token)
    if (out.length >= maxTokens) break
  }
  return out
}

/** build a safe FTS5 MATCH expression. Tokens are alphanumeric-only after the
 * split above, so they can safely become bare prefix terms. */
export function buildRulesFtsQuery(query: string, mode: 'and' | 'or' = 'and'): string | null {
  const tokens = tokenizeSearchQuery(query, 8)
  if (!tokens.length) return null
  return tokens.map((t) => `${t}*`).join(mode === 'and' ? ' AND ' : ' OR ')
}

/** compact single-line excerpt centered around the first query token when the
 * chunk is too large for an LLM tool response. */
export function excerptAroundQuery(text: string, query: string, maxChars = 650): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  const foldedClean = foldSearchText(clean)
  const tokens = tokenizeSearchQuery(query, 4)
  let hit = -1
  for (const token of tokens) {
    const idx = foldedClean.indexOf(token)
    if (idx >= 0 && (hit < 0 || idx < hit)) hit = idx
  }
  const phrase = foldSearchText(query).replace(/\s+/g, ' ').trim()
  if (phrase.length >= 4) {
    const idx = foldedClean.indexOf(phrase)
    if (idx >= 0) hit = idx
  }
  const targetStart = hit >= 0 ? Math.max(0, hit - Math.floor(maxChars * 0.35)) : 0
  let start = targetStart
  if (start > 0) {
    const space = clean.indexOf(' ', start)
    if (space >= 0 && space < start + 40) start = space + 1
  }
  let end = Math.min(clean.length, start + maxChars)
  if (end < clean.length) {
    const space = clean.lastIndexOf(' ', end)
    if (space > start + Math.floor(maxChars * 0.7)) end = space
  }
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`
}

/** stable human/LLM citation for one hit: markdown uses file:line range and
 * heading breadcrumbs, PDFs use file + physical page. */
export function formatRulesCitation(hit: RulesHit): string {
  const scope = hit.scope === 'campaign' ? 'aktuální kampaň' : 'globální reference'
  const heading = hit.heading ? `, sekce „${hit.heading}“` : ''
  if (hit.kind === 'pdf') {
    const page = hit.page ? `, strana ${hit.page}` : ''
    return `${hit.file}${page} (PDF, ${scope}${heading})`
  }
  const line = hit.line ? `:${hit.line}${hit.endLine && hit.endLine > hit.line ? `–${hit.endLine}` : ''}` : ''
  return `${hit.file}${line} (${scope}${heading})`
}
