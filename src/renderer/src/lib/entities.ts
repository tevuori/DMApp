import type { EntityWithAliases } from '../../../shared/types'

/** diacritic/case-insensitive fold for Czech text matching */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
}

export interface MentionName {
  /** display/canonical text as written in text sources */
  text: string
  /** entity id the mention resolves to */
  entityId: number
  entityName: string
}

/**
 * Flatten entities into (name + aliases) mention entries.
 * Canonical name first; duplicates (same folded form inside one entity) removed.
 */
export function mentionNames(entities: EntityWithAliases[]): MentionName[] {
  const out: MentionName[] = []
  for (const e of entities) {
    const seen = new Set<string>([foldText(e.name)])
    out.push({ text: e.name, entityId: e.id, entityName: e.name })
    for (const a of e.aliases) {
      const f = foldText(a)
      if (!f || seen.has(f)) continue
      seen.add(f)
      out.push({ text: a, entityId: e.id, entityName: e.name })
    }
  }
  return out
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Build one regex matching any of the given names/aliases on word boundaries,
 * case-insensitive. Longest alternatives first so "Kapitán Mirek" wins over
 * "Mirek". Returns null for empty input. Minimum length 2 chars — one-letter
 * aliases would highlight noise.
 */
export function buildMentionRegex(names: string[]): RegExp | null {
  const uniq = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2))].sort(
    (a, b) => b.length - a.length
  )
  if (!uniq.length) return null
  const alt = uniq.map(escapeRe).join('|')
  return new RegExp(`(?<![\\p{L}\\p{N}])(${alt})(?![\\p{L}\\p{N}])`, 'giu')
}

/**
 * Find all mention occurrences in plain text. Overlaps can't happen — regex
 * alternation is ordered longest-first and matching is sequential.
 */
export function findMentions(
  text: string,
  re: RegExp
): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = []
  re.lastIndex = 0
  for (const m of text.matchAll(re)) {
    if (m.index === undefined) continue
    out.push({ start: m.index, end: m.index + m[0].length, text: m[0] })
  }
  return out
}

/**
 * Split text into segments — plain vs. entity mention — for the markdown
 * highlight plugin. Segments cover the whole input without gaps.
 */
export function splitByMentions(
  text: string,
  re: RegExp
): { text: string; mention: boolean }[] {
  const matches = findMentions(text, re)
  if (!matches.length) return [{ text, mention: false }]
  const out: { text: string; mention: boolean }[] = []
  let pos = 0
  for (const m of matches) {
    if (m.start > pos) out.push({ text: text.slice(pos, m.start), mention: false })
    out.push({ text: m.text, mention: true })
    pos = m.end
  }
  if (pos < text.length) out.push({ text: text.slice(pos), mention: false })
  return out.filter((s) => s.text.length > 0)
}

/**
 * Entity extraction heuristic: scan markdown text for capitalized multiword
 * names of non-NPC entity kinds. Used for "navrhni entity" — places/factions/
 * artifacts in headings like `### Místo — popis` are not auto-NPCs, this
 * finds candidates in plain text: 2–3 capitalized words not at sentence start
 * is too noisy, so we only extract explicit `[[WikiLink]]` style and
 * bolded **názvy** as candidates.
 */
export function extractEntityCandidates(md: string): string[] {
  const found = new Set<string>()
  let inFence = false
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    // wiki-style links [[Název]] / [[Název|popisek]]
    for (const m of line.matchAll(/\[\[([^\]|]{2,60})(?:\|[^\]]*)?\]\]/g)) {
      found.add(m[1].trim())
    }
  }
  return [...found].sort((a, b) => a.localeCompare(b, 'cs'))
}
