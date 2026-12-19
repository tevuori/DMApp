import type { AssistantHint, TranscriptSegment } from './types'

export interface CopilotRuntimeStatus {
  running: boolean
  owned: boolean
  model: string
  gpu: string
  freeRamMiB: number
  totalRamMiB: number
  gpuOffload: boolean
  cpuMode: boolean
  error: string | null
  log: string
}
export interface CopilotApi {
  copilotOpen(campaign: string, fileRel: string | null): Promise<boolean>
  copilotSnapshot(): Promise<CopilotSnapshot>
  onCopilotState(callback: (state: CopilotSnapshot) => void): () => void
  copilotPause(paused: boolean): Promise<boolean>
  copilotCancel(): Promise<boolean>
  copilotContext(fileRel: string, anchor: string | null): Promise<boolean>
  copilotRequest(question: string, category?: CopilotCategory): Promise<{ ok: boolean; error?: string; busy?: boolean }>
  copilotCard(id: number, action: 'pin' | 'unpin' | 'dismiss'): Promise<boolean>
  copilotSource(file: string): Promise<boolean>
  copilotFullscreen(enabled: boolean): Promise<boolean>
  copilotRefreshIndex(): Promise<boolean>
  copilotRuntimeStatus(): Promise<CopilotRuntimeStatus>
  copilotRuntimeStart(): Promise<CopilotRuntimeStatus>
  copilotRuntimeStop(): Promise<boolean>
  copilotTest(): Promise<{ content: string; firstTokenMs: number | null; totalMs: number }>
}
export type ListeningProfile = 'online' | 'table'
export type CopilotCategory = 'now' | 'npc' | 'hook' | 'item' | 'rules' | 'combat' | 'readaloud'
export type CopilotEvidence = 'source' | 'uncertain' | 'idea'
export interface CopilotSource {
  id: string
  file: string
  text: string
  line?: number
  endLine?: number
  page?: number
  heading?: string
  kind?: 'markdown' | 'pdf'
  scope?: 'campaign' | 'global'
  ruleLike?: boolean
  sourcePriority?: number
}
export interface CopilotMeta {
  category: CopilotCategory
  evidence: CopilotEvidence
  sources: CopilotSource[]
  requestId: string
  expiresAt: number
}
export interface CopilotMetric {
  requestId: string
  campaign: string
  sessionId: number | null
  kind: 'manual' | 'auto' | 'memory'
  queuedMs: number
  retrievalMs: number
  firstTokenMs: number | null
  firstTextMs: number | null
  firstCardMs: number | null
  totalMs: number
  inputChars: number
  outputChars: number
  outputPreview?: string
  promptTokens: number
  completionTokens: number
  estimatedUsage: boolean
  error?: string
  validationFailures?: string[]
}
export interface CopilotSnapshot {
  sequence: number
  campaign: string | null
  sessionId: number | null
  fileRel: string | null
  sceneAnchor: string | null
  paused: boolean
  busy: boolean
  generationKind: 'auto' | 'manual' | 'memory' | null
  phase: 'idle' | 'retrieval' | 'generating' | 'memory'
  error: string | null
  indexStatus: string
  profile: ListeningProfile
  cards: AssistantHint[]
  references: CopilotSource[]
  transcript: TranscriptSegment[]
  draft: { requestId: string; content: string } | null
  metrics: CopilotMetric[]
}
export const CATEGORY_LABELS: Record<CopilotCategory, string> = {
  now: 'Teď', npc: 'NPC', hook: 'Hook', item: 'Předmět', rules: 'Pravidlo', combat: 'Bojová inspirace', readaloud: 'Popis scény'
}
export function cardMeta(hint: AssistantHint): CopilotMeta | null {
  try { return hint.metadata_json ? JSON.parse(hint.metadata_json) as CopilotMeta : null } catch { return null }
}
export function foldCopilot(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
}
export interface ParsedCopilotCard {
  content: string
  category: CopilotCategory
  evidence: CopilotEvidence
  sources: CopilotSource[]
}

const CZECH_STOPWORDS = new Set(['aby', 'ale', 'asi', 'bez', 'kdyz', 'mezi', 'nebo', 'proto', 'pri', 'takze', 'ze'])
function plainLead(text: string): string {
  return text
    .replace(/^```(?:json|text)?\s*/i, '')
    .split('\n').map(line => line.trim()).find(Boolean) ?? ''
}
export function hasTerminalPunctuation(text: string): boolean {
  return /[.!?]["'“”»)\]]?$/u.test(text.trim())
}

const TRAILING_CONNECTORS = new Set(['a', 'ale', 'nebo', 'ze', 'aby', 'kdyz', 's', 'v', 've', 'na', 'o', 'u', 'za', 'pro', 'ze', 'k', 'ke'])

export function completeCopilotSentence(text: string, maxWords = 18): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  if (hasTerminalPunctuation(cleaned)) return cleaned
  const words = cleaned.split(' ')
  let bounded = words.length > maxWords ? words.slice(0, maxWords).join(' ') : cleaned
  if (words.length > maxWords) {
    const boundary = Math.max(bounded.lastIndexOf(':'), bounded.lastIndexOf(';'), bounded.lastIndexOf(','), bounded.lastIndexOf('—'), bounded.lastIndexOf('–'))
    if (boundary > Math.floor(bounded.length * 0.45)) bounded = bounded.slice(0, boundary)
  }
  const parts = bounded.split(' ').filter(Boolean)
  while (parts.length > 2 && TRAILING_CONNECTORS.has(foldCopilot(parts.at(-1) ?? ''))) parts.pop()
  bounded = parts.join(' ').replace(/[\s,;:—–-]+$/u, '').trim()
  if (!bounded) return ''
  return hasTerminalPunctuation(bounded) ? bounded : `${bounded}.`
}
export function sanitizePlainCard(raw: string, preserveMultiSentence = false): string {
  let text = plainLead(raw)
    .replace(/^[\s>*\-•]+/, '')
    .replace(/^(?:(?:přímo reagující|konkrétní|krátká|užitečná)\s+)?(?:odpověď|rada|nápověda|věta)\s*[:\-–—]\s*/iu, '')
    .trim()
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('„') && text.endsWith('“'))) text = text.slice(1, -1).trim()
  const folded = foldCopilot(text).replace(/[.!?\s]+$/u, '')
  if (!text || ['mlc', 'mlcim', 'zadna rada', 'zadna relevantni rada', 'nic'].includes(folded)) return ''
  if (text.startsWith('{') || text.startsWith('[') || text.includes('```')) return ''
  // czech ordinals ("3. úroveň") end with a period but are not sentence boundaries;
  // treat digit+period as terminal only when a capital letter or the string end follows
  const endRe = /[.!?]["'“”»)\]]?(?=\s|$)/gu
  let end: RegExpExecArray | null
  let endIndex = -1
  while ((end = endRe.exec(text))) {
    const digitBefore = /\d/.test(text[end.index - 1] ?? '')
    const lowercaseFollows = /^\s+\p{Ll}/u.test(text.slice(end.index + end[0].length))
    if (end[0].startsWith('.') && digitBefore && lowercaseFollows) continue
    endIndex = end.index + end[0].length
    break
  }
  if (!preserveMultiSentence && endIndex >= 0) text = text.slice(0, endIndex)
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length < 4 || text.length > 260 || !hasTerminalPunctuation(text)) return ''
  return text.slice(0, 240)
}
export function wordStems(text: string): Set<string> {
  return new Set(foldCopilot(text).split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 4 && !CZECH_STOPWORDS.has(word))
    .map(word => word.slice(0, 4)))
}
export function extractRuleSentence(text: string, query: string): string | null {
  const needed = wordStems(query)
  const pieces = text.split(/\n+|(?<=[.!?])\s+/u)
    .filter(piece => !/^#{1,6}\s/.test(piece.trim()))
    .map(piece => piece.replace(/^[\s>*\-•]+/u, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const candidates: { piece: string; index: number; span: number; overlap: number }[] = []
  for (let index = 0; index < pieces.length; index++) {
    for (let span = 1; span <= 3 && index + span <= pieces.length; span++) {
      const piece = pieces.slice(index, index + span).join(' ')
      if (piece.length > 240 || !hasTerminalPunctuation(piece)) continue
      const available = wordStems(piece)
      const overlap = [...needed].filter(word => available.has(word)).length
      candidates.push({ piece, index, span, overlap })
    }
  }
  const eligible = candidates.filter(candidate => candidate.overlap >= 2)
  const density = (candidate: { overlap: number; span: number }): number => candidate.overlap / candidate.span
  const best = eligible.sort((a, b) => density(b) - density(a) || b.overlap - a.overlap || a.span - b.span || a.index - b.index)[0]
  return best?.piece ?? null
}

const DAMAGE_FILLER_TOKENS = new Set([
  'kolik', 'dmg', 'damage', 'poskozeni', 'poskozuje', 'zraneni', 'zrani', 'dava', 'davaji', 'bere', 'zpusobi',
  'zpusobuje', 'jake', 'jaky', 'jaka', 'jak', 'je', 'ma', 'mit', 'kouzlo', 'kouzla', 'spell', 'zbran', 'zbrane',
  'weapon', 'prosim', 'asistente', 'kopilote', 'rekni', 'odpovez', 'presne', 'strucne'
])

function titleCaseSubject(subject: string): string {
  return subject.split(/\s+/).map(part => part.charAt(0).toLocaleUpperCase('cs-CZ') + part.slice(1)).join(' ')
}

export function damageFactSubject(question: string): string | null {
  const folded = foldCopilot(question)
  if (/\bfire\s*ball\b/.test(folded)) return 'Fireball'
  if (/\blong\s*sword\b|\bdlouh\w*\s+mec\b/u.test(folded)) return 'Longsword'
  const tokens = folded.split(/[^\p{L}\p{N}]+/u)
    .filter(token => token.length > 2 && !DAMAGE_FILLER_TOKENS.has(token))
  if (!tokens.length) return null
  return titleCaseSubject(tokens.slice(-2).join(' '))
}

export function isDamageFactQuery(question: string): boolean {
  const folded = foldCopilot(question)
  return /\b(?:dmg|damage|poskoz\w*|zran\w*)\b/u.test(folded) && !!damageFactSubject(question)
}

export interface DamageFact {
  subject: string
  answer: string
  evidenceSentence: string
}

const DAMAGE_TYPE_GENITIVE_CS: Record<string, string> = {
  acid: 'kyselinového', bludgeoning: 'drtivého', cold: 'chladného', fire: 'ohnivého', force: 'silového',
  lightning: 'bleskového', necrotic: 'nekrotického', piercing: 'bodného', poison: 'jedového',
  psychic: 'psychického', radiant: 'paprskového', slashing: 'sečného', thunder: 'hromového'
}

function damageAmountCs(dice: string, type = ''): string {
  const genitive = DAMAGE_TYPE_GENITIVE_CS[foldCopilot(type)]
  return `${dice}${genitive ? ` ${genitive}` : ''} poškození`
}

function formatDamageFactAnswer(subject: string, sentence: string, wholeText: string): string {
  const cells = sentence.split('|').map(cell => cell.trim()).filter(Boolean)
  if (cells.length >= 3 && /^\d+d\d+/u.test(cells[1] ?? '')) {
    const weapon = (cells[1] ?? '').match(/^(\d+d\d+)\s*([A-Za-z-]+)?/u)
    const versatile = cells.slice(2).join(' ').match(/versatile\s*\((\d+d\d+)\)/iu)
    if (!weapon) return ''
    return `${subject}: ${damageAmountCs(weapon[1], weapon[2] ?? '')} jednoručně${versatile ? `, ${damageAmountCs(versatile[1], weapon[2] ?? '')} obouručně` : ''}.`
  }
  const dice = sentence.match(/\b(\d+d\d+(?:\s*[+-]\s*\d+)?)\s*([A-Za-z-]+)?\s+damage/iu)
  const base = dice ? damageAmountCs(dice[1].replace(/\s+/g, ''), dice[2] ?? '') : ''
  if (!base) return ''
  const foldedSentence = foldCopilot(sentence)
  const upcast = wholeText.match(/damage\s+increases\s+by\s+(\d+d\d+)/iu)
  const suffix = upcast ? `; vyšší slot +${upcast[1]}` : ''
  if (/failed save/u.test(foldedSentence) && /half/u.test(foldedSentence)) {
    return `${subject}: ${base} při neúspěšném ZH, polovina při úspěchu${suffix}.`
  }
  return `${subject}: ${base}${suffix}.`
}

export function extractDamageFact(text: string, query: string, heading = ''): DamageFact | null {
  if (!isDamageFactQuery(query)) return null
  const subject = damageFactSubject(query)
  if (!subject) return null
  const haystack = foldCopilot(`${heading}\n${text}`)
  if (!haystack.includes(foldCopilot(subject))) return null
  const pieces = text.split(/\n+|(?<=[.!?])\s+/u)
    .map(piece => piece.replace(/^[\s>*\-•]+/u, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const evidence = pieces.find(piece => /\b\d+d\d+(?:\s*[+-]\s*\d+)?\b/u.test(piece)
    && /\b(?:damage|slashing|piercing|bludgeoning|fire|cold|poison|acid|necrotic|radiant|poskoz\w*|zran\w*)\b/iu.test(piece))
  if (!evidence || evidence.length > 320) return null
  const answer = formatDamageFactAnswer(subject, evidence, text)
  if (!answer || answer.length > 240) return null
  return { subject, answer, evidenceSentence: evidence }
}
export function mechanicalClaims(text: string): string[] {
  return [...text.matchAll(/\b\d+d\d+(?:\s*[+-]\s*\d+)?|\b\d+\s+(?:bod[\p{L}\p{N}_]*\s+(?:škody|poskozeni|poškození|zraneni|zranění)|damage\b)|[+-]\s*\d+\s*(?:bonus|bonusem|k\s+(?:zásahu|zasahu|poškození|poskozeni))/giu)]
    .map(match => match[0].replace(/\s+/g, ' ').trim())
}

export function unsupportedMechanicalClaims(content: string, sourceTexts: string[]): string[] {
  const compact = (text: string): string => foldCopilot(text).replace(/\s+/g, '')
  const sources = sourceTexts.map(compact)
  return mechanicalClaims(content).filter(claim => {
    const needle = compact(claim)
    return !sources.some(source => source.includes(needle))
  })
}

export function inferCardEvidence(content: string, sources: CopilotSource[], category: CopilotCategory, question = ''): { evidence: CopilotEvidence; sources: CopilotSource[] } {
  const foldedContent = foldCopilot(content)
  const sourceText = (source: CopilotSource): string => `${source.heading ?? ''}\n${source.text}`
  const verbatim = sources.filter(source => source.file && foldCopilot(sourceText(source)).includes(foldedContent)).slice(0, 3)
  if (verbatim.length) return { evidence: 'source', sources: verbatim }
  const needed = wordStems(content)
  const ranked = sources.map(source => {
    const available = wordStems(sourceText(source))
    const overlap = [...needed].filter(word => available.has(word)).length
    return { source, overlap, ratio: needed.size ? overlap / needed.size : 0 }
  }).sort((a, b) => b.overlap - a.overlap || b.ratio - a.ratio)
  const refs = ranked.filter(item => item.overlap > 0).slice(0, 3).map(item => item.source)
  const best = ranked[0]
  const asksForIdea = /\b(navrh|napad|replik|improviz|inspirac|hook|vytvor|vymysl|jmenov|osobnost|reagov|zahraj|encounter|rvacka|plan|rad|porad|pomoc)\p{L}*/u.test(foldCopilot(question))
  if (asksForIdea || category === 'hook' || category === 'readaloud') return { evidence: 'idea', sources: refs }
  if (best?.overlap >= 4 && best.ratio >= 0.5) return { evidence: 'source', sources: refs }
  if (best?.overlap >= 2 && best.ratio >= 0.18) return { evidence: 'idea', sources: refs }
  return { evidence: 'uncertain', sources: refs }
}
export function parseCard(line: string, sources: CopilotSource[], fallbackCategory: CopilotCategory = 'now', question = '', preserveMultiSentence = false): ParsedCopilotCard | null {
  const trimmed = line.trim()
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed)
      const content = typeof obj.content === 'string' ? obj.content : typeof obj.c === 'string' ? obj.c : ''
      if (!obj || !content.trim()) return null
      const rawCategory = obj.category ?? obj.k
      const category: CopilotCategory = Object.hasOwn(CATEGORY_LABELS, rawCategory) ? rawCategory : fallbackCategory
      const rawSources = Array.isArray(obj.sources) ? obj.sources : Array.isArray(obj.s) ? obj.s : []
      const refs = sources.filter(s => rawSources.includes(s.id)).slice(0, 3)
      const rawEvidence = obj.evidence ?? obj.e
      const evidence: CopilotEvidence = rawEvidence === 'idea' ? 'idea' : rawEvidence === 'source' && refs.length ? 'source' : 'uncertain'
      return { content: content.trim().slice(0, 240), category, evidence, sources: refs }
    } catch { return null }
  }
  const content = sanitizePlainCard(trimmed, preserveMultiSentence)
  if (!content) return null
  const inferred = inferCardEvidence(content, sources, fallbackCategory, question)
  return { content, category: fallbackCategory, evidence: inferred.evidence, sources: inferred.sources }
}
export function cardDraft(text: string): string {
  const start = text.search(/"(?:content|c)"\s*:\s*"/)
  if (start < 0) {
    if (text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) return ''
    const draft = plainLead(text)
      .replace(/^[\s>*\-•]+/, '')
      .replace(/^(?:(?:přímo reagující|konkrétní|krátká|užitečná)\s+)?(?:odpověď|rada|nápověda|věta)\s*[:\-–—]\s*/iu, '')
      .replace(/\s+/g, ' ')
      .slice(0, 240)
    return ['mlc', 'mlcim', 'zadna rada', 'zadna relevantni rada', 'nic'].includes(foldCopilot(draft).replace(/[.!?\s]+$/u, '')) ? '' : draft
  }
  const raw = text.slice(start).match(/"(?:content|c)"\s*:\s*"/)
  if (!raw) return ''
  const source = text.slice(start + raw[0].length)
  let output = ''
  for (let i = 0; i < source.length && output.length < 1600; i++) {
    const char = source[i]
    if (char === '"') break
    if (char !== '\\') { output += char; continue }
    if (i + 1 >= source.length) break
    const escaped = source[++i]
    if (escaped === 'u') {
      const hex = source.slice(i + 1, i + 5)
      if (!/^[\da-fA-F]{4}$/.test(hex)) break
      output += String.fromCharCode(Number.parseInt(hex, 16))
      i += 4
    } else if (escaped === 'n') output += '\n'
    else if (escaped === 'r') output += '\r'
    else if (escaped === 't') output += '\t'
    else if (escaped === 'b') output += '\b'
    else if (escaped === 'f') output += '\f'
    else if (['"', '\\', '/'].includes(escaped)) output += escaped
    else break
  }
  return output.slice(0, 1600)
}
export function transcriptLabel(source: 'mic' | 'sys', profile: ListeningProfile): string {
  return profile === 'table' ? 'stůl (mluvčí nerozlišen)' : source === 'mic' ? 'DM' : 'hráči'
}
