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
export function sanitizePlainCard(raw: string): string {
  let text = plainLead(raw)
    .replace(/^[\s>*\-•]+/, '')
    .replace(/^(?:(?:přímo reagující|konkrétní|krátká|užitečná)\s+)?(?:odpověď|rada|nápověda|věta)\s*[:\-–—]\s*/iu, '')
    .trim()
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('„') && text.endsWith('“'))) text = text.slice(1, -1).trim()
  const folded = foldCopilot(text).replace(/[.!?\s]+$/u, '')
  if (!text || ['mlc', 'mlcim', 'zadna rada', 'zadna relevantni rada', 'nic'].includes(folded)) return ''
  if (text.startsWith('{') || text.startsWith('[') || text.includes('```')) return ''
  const end = text.match(/[.!?]["'“”»)\]]?(?=\s|$)/u)
  if (end?.index !== undefined) text = text.slice(0, end.index + end[0].length)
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
    .map(piece => piece.replace(/^[\s>*\-•]+/u, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const best = pieces.map((piece, index) => {
    const available = wordStems(piece)
    const overlap = [...needed].filter(word => available.has(word)).length
    return { piece, index, overlap }
  }).sort((a, b) => b.overlap - a.overlap || a.index - b.index)[0]
  if (!best || best.overlap < 2 || best.piece.length > 240 || !hasTerminalPunctuation(best.piece)) return null
  return best.piece
}
export function inferCardEvidence(content: string, sources: CopilotSource[], category: CopilotCategory, question = ''): { evidence: CopilotEvidence; sources: CopilotSource[] } {
  const foldedContent = foldCopilot(content)
  const verbatim = sources.filter(source => source.file && foldCopilot(source.text).includes(foldedContent)).slice(0, 3)
  if (verbatim.length) return { evidence: 'source', sources: verbatim }
  const needed = wordStems(content)
  const ranked = sources.map(source => {
    const available = wordStems(source.text)
    const overlap = [...needed].filter(word => available.has(word)).length
    return { source, overlap, ratio: needed.size ? overlap / needed.size : 0 }
  }).sort((a, b) => b.overlap - a.overlap || b.ratio - a.ratio)
  const refs = ranked.filter(item => item.overlap > 0).slice(0, 3).map(item => item.source)
  const best = ranked[0]
  const asksForIdea = /\b(navrh|napad|replik|improviz|inspirac|hook)\p{L}*/u.test(foldCopilot(question))
  if (asksForIdea || category === 'hook' || category === 'readaloud') return { evidence: 'idea', sources: refs }
  if (best?.overlap >= 4 && best.ratio >= 0.5) return { evidence: 'source', sources: refs }
  if (best?.overlap >= 2 && best.ratio >= 0.18) return { evidence: 'idea', sources: refs }
  return { evidence: 'uncertain', sources: refs }
}
export function parseCard(line: string, sources: CopilotSource[], fallbackCategory: CopilotCategory = 'now', question = ''): ParsedCopilotCard | null {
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
  const content = sanitizePlainCard(trimmed)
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
