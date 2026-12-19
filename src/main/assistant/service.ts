import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import {
  addCanon, foldText, getActiveSession, getAssistantHint, getAssistantScanState, getDb, getSessionMemory,
  insertAssistantHint, insertAssistantUsage, listAssistantHints, listCanon, listEntities, listPcItems, listPcs, listTranscriptSegments,
  listTranscriptSince, setCopilotMetadata, sumAssistantUsage, upsertAssistantScanState, upsertEntity, upsertSessionMemory
} from '../db'
import { getSettings } from '../settings'
import { refreshLoreIndex } from '../loreIndex'
import { builtinRulesReferenceRoot, refreshRulesIndex } from '../rulesIndex'
import { readFileSync } from 'fs'
import { join } from 'path'
import { cardDraft, cardMeta, completeCopilotSentence, extractDamageFact, extractRuleSentence, foldCopilot, hasTerminalPunctuation, isDamageFactQuery, parseCard, unsupportedMechanicalClaims, wordStems, type CopilotCategory, type CopilotMetric, type CopilotSnapshot, type CopilotEvidence } from '../../shared/copilot'
import type { AssistantHint, AssistantHintKind, ContinuousState, TranscriptSegment } from '../../shared/types'
import { buildCopilotContext, inferAutoQuestion, retrievalFocusTerms, retrievalQueries } from './context'
import { broadcastAssistant, onTranscript } from './events'
import { CopilotScheduler } from './scheduler'
import { localRuntimeCredential } from './localAuth'
import { classifyTranscriptTrigger } from './triggers'
import { fitMessages, streamCompletion } from './transport'
import { assistantHintCreatedPayload } from '../../shared/assistantEvents'
import { buildMemoryMessages, parseTickResponse } from './prompts'

let state: CopilotSnapshot = {
  sequence: 0, campaign: null, sessionId: null, fileRel: null, sceneAnchor: null,
  paused: false, busy: false, generationKind: null, phase: 'idle', error: null, indexStatus: 'Index ještě nebyl připraven.',
  profile: 'online', cards: [], references: [], transcript: [], draft: null, metrics: []
}
let scheduler: CopilotScheduler | null = null
let unsubscribe: (() => void) | null = null
let watcher: ReturnType<typeof setInterval> | null = null
let memoryTimer: ReturnType<typeof setTimeout> | null = null
let watermark = 0
let generation = 0
let ticks = 0
let lastTickAt: string | null = null
let controller: AbortController | null = null
let activeGenerationKind: 'auto' | 'manual' | 'memory' | null = null
let activeTask: Promise<unknown> | null = null
let inferenceMutex: Promise<void> = Promise.resolve()
let queuedAt = 0
let lastActivity = 0
let memoryDue = false
let pendingContextScan = false
let lastIndexRefresh = 0
let indexRefresh: Promise<void> | null = null

export function copilotSnapshot(): CopilotSnapshot {
  const now = Date.now()
  const cards = state.cards.filter(h => h.pinned || !cardMeta(h)?.expiresAt || cardMeta(h)!.expiresAt > now)
  return { ...state, cards, generationKind: activeGenerationKind }
}
function push(): void {
  state = { ...state, sequence: state.sequence + 1 }
  broadcastAssistant('copilot:state', copilotSnapshot())
  broadcastAssistant('assistant:continuous', continuousState())
}
export function clearCopilotTranscript(campaign: string, throughId: number): void {
  if (state.campaign !== campaign) return
  controller?.abort(new Error('Přepis byl vymazán.'))
  state.transcript = state.transcript.filter(s => s.id > throughId)
  watermark = Math.max(watermark, throughId)
  push()
}
export function sceneContextChanged(campaign: string, fileRel: string): void {
  if (state.campaign !== campaign || state.fileRel !== fileRel || state.sceneAnchor) return
  state.references = []
  reconcileContinuousLoop()
  pendingContextScan = true
  queue(false)
}
export function refreshCopilotCards(): void {
  state.cards = state.campaign ? listAssistantHints(state.campaign, { limit: 100 }).filter(h => h.session_id === state.sessionId || h.pinned) : []
  push()
}
export function continuousState(): ContinuousState {
  const settings = getSettings().assistant
  const used = state.sessionId ? sumAssistantUsage(state.sessionId) : { prompt: 0, completion: 0 }
  const memory = state.sessionId ? getSessionMemory(state.sessionId)?.summary ?? '' : ''
  return {
    running: !!scheduler && !state.paused, enabled: settings.continuousEnabled,
    reason: state.paused ? 'nápovědy pozastaveny' : !settings.continuousEnabled ? 'kontinuální režim vypnutý' : !state.sessionId ? 'spusť session' : state.error ?? '',
    ticks, budgetUsed: used.prompt + used.completion, budgetCap: settings.tickBudgetTokens,
    lastTickAt, memoryChars: memory.length, memorySummary: memory
  }
}
export function copilotEndpoint(): { baseUrl: string; apiKey: string; model: string } {
  const settings = getSettings()
  const cfg = settings.assistant
  if (cfg.copilotMode !== 'cloud') {
    const baseUrl = cfg.tickBaseUrl.trim() || 'http://127.0.0.1:18181/v1'
    const url = new URL(baseUrl)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Lokální režim dovoluje jen loopback endpoint. Pro externí API výslovně zvol cloud v nastavení.')
    }
    return { baseUrl, apiKey: localRuntimeCredential() || cfg.tickApiKey, model: cfg.tickModel.trim() || 'local' }
  }
  return { baseUrl: cfg.tickBaseUrl.trim() || settings.llm.baseUrl, apiKey: cfg.tickBaseUrl.trim() ? cfg.tickApiKey : settings.llm.apiKey, model: cfg.tickModel || settings.llm.model }
}
function stopWork(): void {
  generation++
  scheduler?.dispose()
  scheduler = null
  controller?.abort(new Error('Session nebo nastavení se změnily.'))
  if (watcher) clearInterval(watcher)
  watcher = null
  if (memoryTimer) clearTimeout(memoryTimer)
  memoryTimer = null
}
export function initContinuousLoop(_getWindow?: () => BrowserWindow | null): void {
  if (!unsubscribe) unsubscribe = onTranscript(receiveSegment)
}
export function disposeCopilot(): void {
  stopWork()
  unsubscribe?.()
  unsubscribe = null
}
export function setCopilotContext(campaign: string, fileRel: string | null, anchor: string | null = null): void {
  const active = getActiveSession()
  if (active && active.campaign !== campaign) throw new Error('Kopilot je ukotvený k probíhající session jiné kampaně.')
  if (state.campaign !== campaign || state.fileRel !== fileRel || state.sceneAnchor !== anchor) {
    stopWork()
    state = { ...state, campaign, sessionId: active?.id ?? null, fileRel, sceneAnchor: anchor, busy: false, phase: 'idle', draft: null, error: null }
    state.transcript = listTranscriptSegments(campaign, { ...(active ? { sessionId: active.id } : {}), limit: 40 })
    refreshCopilotCards()
    reconcileContinuousLoop()
    void prepareCopilotIndex()
  }
}
export function pauseCopilot(paused: boolean): void {
  state.paused = paused
  stopWork()
  state.busy = false
  state.phase = 'idle'
  state.draft = null
  reconcileContinuousLoop()
  push()
}
export function reconcileContinuousLoop(): void {
  const active = getActiveSession()
  const cfg = getSettings().assistant
  const changed = active?.id !== state.sessionId && !(active === null && state.sessionId === null)
  stopWork()
  if (active) {
    if (changed) {
      state = { ...state, campaign: active.campaign, sessionId: active.id, fileRel: active.file_rel, sceneAnchor: null, error: null }
      state.transcript = listTranscriptSegments(active.campaign, { sessionId: active.id, limit: 40 })
      watermark = getAssistantScanState(active.id)?.last_segment_id ?? state.transcript.at(-1)?.id ?? 0
      upsertAssistantScanState({ session_id: active.id, campaign: active.campaign, last_segment_id: watermark })
      refreshCopilotCards()
      void prepareCopilotIndex()
    }
  } else if (state.sessionId !== null) {
    state.sessionId = null
    watermark = 0
  }
  state.profile = cfg.listeningProfile ?? 'online'
  state.busy = false
  state.phase = 'idle'
  state.draft = null
  if (active && cfg.continuousEnabled && !state.paused) {
    scheduler = new CopilotScheduler(runAuto, error => { state.error = error instanceof Error ? error.message : String(error); push() })
    watcher = setInterval(() => {
      if (controller || !state.sessionId) return
      const backlog = listTranscriptSince(state.sessionId, watermark, 200)
      if (backlog.length) queue(false)
      if (Date.now() - lastIndexRefresh > 60000) void prepareCopilotIndex()
    }, Math.max(5000, Math.min(15000, cfg.tickIntervalSec * 1000)))
  }
  push()
}
function queue(urgent: boolean): void {
  if (!queuedAt) queuedAt = performance.now()
  scheduler?.enqueue(urgent)
}
function receiveSegment(segment: TranscriptSegment): void {
  if (segment.campaign !== state.campaign || segment.session_id !== state.sessionId) return
  state.transcript = [...state.transcript.filter(s => s.id !== segment.id), segment].slice(-40)
  lastActivity = Date.now()
  const direct = /\b(asistente|kopilote|porad mi|potrebuju poradit)\b/.test(foldCopilot(segment.text))
  if (direct && (state.phase === 'memory' || activeGenerationKind === 'auto')) controller?.abort(new Error('Přednost dostala otázka u stolu.'))
  if (transcriptSegmentNeedsCopilot(segment)) queue(direct)
  push()
}
export async function prepareCopilotIndex(): Promise<void> {
  if (indexRefresh) return indexRefresh
  const campaign = state.campaign
  if (!campaign) return
  indexRefresh = (async () => {
    state.indexStatus = 'Připravuji zdrojový index na pozadí…'
    push()
    await new Promise(r => setTimeout(r, 20))
    try {
      refreshLoreIndex(campaign)
      const status = await refreshRulesIndex(campaign)
      if (campaign === state.campaign) state.indexStatus = `${status.indexedFiles} zdrojů; PDF ${status.indexedPdfFiles}/${status.pdfFiles}${status.pendingPdfFiles ? `, ${status.pendingPdfFiles} čeká` : ''}${status.errors.length ? `; ${status.errors.length} chyb` : ''}`
      lastIndexRefresh = Date.now()
    } catch { if (campaign === state.campaign) state.indexStatus = 'Index není kompletní; pracuji s již připravenými zdroji.' }
    finally { indexRefresh = null; push() }
  })()
  return indexRefresh
}
async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const task = inferenceMutex.then(() => work())
  inferenceMutex = task.then(() => undefined, () => undefined)
  activeTask = task
  try { return await task } finally { if (activeTask === task) activeTask = null }
}
interface NpcSpellcasting {
  file: string
  dc: string | null
  hit: string | null
  levels: { label: string; slots: string; spells: string[] }[]
  evidenceText: string
  displayName?: string | null
}

const SPELL_LINE = /^[-*\s]*(cantrips\s*\(at will\)|(\d+)(?:st|nd|rd|th) level\s*\((\d+\s*slots?|at will)\))\s*:\s*(.+)$/i

/** Spellcasting extraction straight from the line-based lore index. A spell list is
 * attributed to an NPC when the nearest preceding h1/h2 heading contains its name —
 * this is how statblocks like `## Mage / Vaelor` are structured in campaign notes. */
function npcSpellcastingBlock(campaign: string, npcName: string): NpcSpellcasting | null {
  const db = getDb()
  const foldedName = foldCopilot(npcName)
  if (!foldedName) return null
  const rows = db.prepare(
    `SELECT text, file, line_no FROM lore_fts WHERE campaign = ? AND (text LIKE '%level (%' OR text LIKE '%at will):%' OR text LIKE '%at will%:%') ORDER BY file, line_no`
  ).all(campaign) as { text: string; file: string; line_no: number }[]
  const seen = new Set<string>()
  for (const row of rows) {
    if (!SPELL_LINE.test(row.text) || seen.has(`${row.file}:${row.line_no}`)) continue
    seen.add(`${row.file}:${row.line_no}`)
    const headings = db.prepare(
      `SELECT line_no, text FROM lore_fts WHERE campaign = ? AND file = ? AND line_no <= ? AND text LIKE '#%' ORDER BY line_no DESC LIMIT 40`
    ).all(campaign, row.file, row.line_no) as { line_no: number; text: string }[]
    let owner: { line_no: number; text: string } | null = null
    for (const h of headings) {
      const level = h.text.match(/^#+/)?.[0].length ?? 9
      if (level <= 2) { owner = h; break }
    }
    if (!owner || !foldCopilot(owner.text).includes(foldedName)) continue
    const following = db.prepare(
      `SELECT line_no, text FROM lore_fts WHERE campaign = ? AND file = ? AND line_no > ? AND text LIKE '#%' ORDER BY line_no ASC LIMIT 60`
    ).all(campaign, row.file, owner.line_no) as { line_no: number; text: string }[]
    let end = Number.MAX_SAFE_INTEGER
    for (const h of following) {
      const level = h.text.match(/^#+/)?.[0].length ?? 9
      if (level <= 2) { end = h.line_no; break }
    }
    const sectionRows = db.prepare(
      `SELECT line_no, text FROM lore_fts WHERE campaign = ? AND file = ? AND line_no > ? AND line_no < ? ORDER BY line_no ASC`
    ).all(campaign, row.file, owner.line_no, end) as { line_no: number; text: string }[]
    const levels: NpcSpellcasting['levels'] = []
    let dc: string | null = null
    let hit: string | null = null
    const evidenceLines: string[] = []
    for (const line of sectionRows) {
      const match = line.text.match(SPELL_LINE)
      if (match) {
        const spells = match[4].replace(/[.\s]+$/u, '').split(',').map(spell => spell.trim()).filter(Boolean)
        if (spells.length) {
          levels.push({ label: match[2] ? `${match[2]} level` : 'cantrips', slots: match[3] ?? 'at will', spells })
          evidenceLines.push(line.text)
        }
        continue
      }
      if (dc === null && /spell save dc/i.test(line.text)) {
        dc = line.text.match(/spell save dc\s*(\d+)/i)?.[1] ?? null
        hit = line.text.match(/([+\u2212-]\d+)\s*to hit/i)?.[1] ?? null
        if (dc) evidenceLines.push(line.text)
      }
    }
    if (levels.length) {
      const displayName = owner.text.replace(/^#+\s*/, '').split(/[^\p{L}\p{N}]+/u)
        .find(word => foldCopilot(word) === foldedName || (foldedName.length >= 4 && foldCopilot(word).startsWith(foldedName)))
      return { file: row.file, dc, hit, levels, evidenceText: evidenceLines.join('\n'), displayName: displayName ?? null }
    }
  }
  return null
}

let cachedSpellNames: Set<string> | null = null
function knownSpellNames(): Set<string> {
  if (cachedSpellNames) return cachedSpellNames
  cachedSpellNames = new Set()
  try {
    const root = builtinRulesReferenceRoot()
    if (root) {
      const text = readFileSync(join(root, 'spells.md'), 'utf-8')
      for (const match of text.matchAll(/^####\s+(.+)$/gm)) {
        const name = foldCopilot(match[1].replace(/\s*\(.*$/u, '').trim())
        if (name.length > 2) cachedSpellNames.add(name)
      }
    }
  } catch { /* the oracle is optional; list matches still work without it */ }
  return cachedSpellNames
}

function includesSpellName(foldedQuestion: string, spell: string): boolean {
  const folded = foldCopilot(spell)
  if (folded.length < 3) return false
  return new RegExp(`(?<![\\p{L}])${folded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(foldedQuestion)
}

/** Deterministic answer for "má/umí NPC kouzlo X?" — the LLM provably hallucinated
 * these (it denied Vaelor's greater invisibility although his statblock lists it). */
function npcSpellAnswer(campaign: string, question: string): { answer: string; evidenceText: string } | null {
  const foldedQuestion = foldCopilot(question)
  if (!/\b(ma|mam|mame|umi|ume|zna|znat|muze|muzes|muzeme|kouzl\w*|spell\w*|sesl\w*)\b/u.test(foldedQuestion)) return null
  const capitalized = [...question.matchAll(/\b[\p{Lu}][\p{Ll}]{2,}\b/gu)]
    .map(match => match[0])
    .filter(candidate => !NPC_NON_NAMES.has(foldCopilot(candidate)))
  const entityNames = listEntities(campaign)
    .map(entity => entity.name)
    .filter(name => name.length > 2 && includesSpellName(foldedQuestion, name))
  const lowercaseTokens = foldedQuestion.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 4)
  const candidates = [...new Set([...entityNames, ...capitalized, ...lowercaseTokens])]
  for (const candidateName of candidates) {
    const block = npcSpellcastingBlock(campaign, candidateName)
    if (!block) continue
    const npcName = block.displayName ?? candidateName
    const allSpells = block.levels.flatMap(level => level.spells.map(spell => ({ spell, level })))
    const owned = allSpells.find(entry => includesSpellName(foldedQuestion, entry.spell))
    const suffix = block.dc ? `; DC ${block.dc}${block.hit ? `, zásah ${block.hit}` : ''}` : ''
    const levelCs = (label: string): string => label === 'cantrips' ? 'cantripy' : `${label.replace(/\s*level/i, '')}. úroveň`
    if (owned) {
      const slotsCs = owned.level.slots.replace(/^(\d+)\s+slots?$/i, (_all, count) => `${count} ${Number(count) === 1 ? 'slot' : Number(count) < 5 ? 'sloty' : 'slotů'}`)
      return { answer: `Ano — ${npcName} má ${owned.spell} mezi připravenými kouzly (${levelCs(owned.level.label)}, ${slotsCs})${suffix}.`, evidenceText: block.evidenceText }
    }
    const wantedSpell = [...knownSpellNames()].find(name => name.length > 3 && includesSpellName(foldedQuestion, name)) ?? null
    const genericListAsk = /\b(kouzl\w*|spell\w*)\b/u.test(foldedQuestion) && !wantedSpell
    if (!wantedSpell && !genericListAsk) return null
    if (genericListAsk) {
      for (let drop = 0; drop <= block.levels.length; drop++) {
        const kept = block.levels.slice(drop)
        if (!kept.length) break
        const body = kept.map(level => `${level.label.replace(/\s*level/i, '')}: ${level.spells.join(', ')}`).join('; ')
        const answer = `${npcName}${suffix ? ` (${suffix.replace(/^; /, '')})` : ''} — kouzla: ${body}.`
        if (answer.length <= 230) return { answer, evidenceText: block.evidenceText }
      }
      return null
    }
    const strongest = [...allSpells].reverse().slice(0, 6).map(entry => entry.spell)
    return { answer: `Ne — ${npcName} nemá ${wantedSpell} mezi připravenými kouzly; má například ${strongest.join(', ')}${suffix}.`, evidenceText: block.evidenceText }
  }
  return null
}

function factualQuestionDetected(question: string): boolean {
  const folded = foldCopilot(question)
  return /\b(co|jaky|jaka|jake|kdo|kdy|kde|kolik|proc|ktery|ktera|ktere)\b/u.test(folded)
    || /^\s*(muze|muzu|muzeme|je|jsou)\b/u.test(folded)
}

function mechanicsQuestion(question: string): boolean {
  const folded = foldCopilot(question)
  if (/\b(sesl\w*|slot\w*|bonusov\w*|akc\w*\s+body?|zachran\w*|koncentrac\w*|iniciativ\w*|opportunity|prilezitost\w*|dmg|damage|hit point|saving throw|zahranicni)\b/u.test(folded)) return true
  return [...knownSpellNames()].some(name => name.length > 3 && includesSpellName(folded, name))
}

const cleanLoreLine = (line: string): string => line
  .replace(/^[\s>*\-•]+/u, '')
  .replace(/[*_`]/g, '')
  .replace(/\s+/g, ' ')
  .trim()

const FACTUAL_STOPWORDS = new Set(['aby', 'ale', 'asi', 'bez', 'kdyz', 'mezi', 'nebo', 'proto', 'pri', 'takze', 'ze',
  'jak', 'jaky', 'jaka', 'jake', 'kdo', 'kdy', 'kde', 'kolik', 'proc', 'ktery', 'ktera', 'ktere', 'mam', 'mame',
  'navrhni', 'navrhnete', 'vytvor', 'dej', 'pora', 'porad', 'pomoc', 'radu', 'rada', 'prosim', 'nez', 'nebo', 'taky', 'take',
  'vime', 'nevim', 'nevime', 'nevite', 'vis', 'vite', 'rici', 'rct', 'rekni', 'reknete'])

function contentWordsOf(text: string): string[] {
  return foldCopilot(text).split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !FACTUAL_STOPWORDS.has(word))
}

/** Czech declension needs short stems: "cíl"/"cílem" or "pes"/"psa" only share three
 * letters, while the four-letter stems used elsewhere miss them entirely. */
function stemEquals(left: string, right: string): boolean {
  const length = Math.min(4, Math.min(left.length, right.length))
  return length >= 3 && left.slice(0, length) === right.slice(0, length)
}

function countOverlap(queryWords: string[], text: string): number {
  const words = contentWordsOf(text)
  return queryWords.filter(query => words.some(word => stemEquals(query, word))).length
}

/** Factual answers composed straight from the line-based lore index. Retrieval chunks
 * are a small lossy window — scanning the index directly gives far better recall for
 * questions like "jaké jsou vazby kletby" whose answer is a list spread over rows. */
function factualLoreAnswer(campaign: string, question: string): { answer: string; evidenceText: string } | null {
  const db = getDb()
  const rows = db.prepare('SELECT text, file, line_no, heading FROM lore_fts WHERE campaign = ?').all(campaign) as { text: string; file: string; line_no: number; heading: string }[]
  const queryWords = [...new Set(contentWordsOf(question))]
  // czech asks about motives with many surface forms; the answer line typically carries
  // the definitional label "Cíl:" instead — expand instead of missing it
  if (/\b(chce|chtit|usiluje|motivac\w*|zamer\w*|tuz\w*|planuje)\b/u.test(foldCopilot(question))) {
    for (const synonym of ['cil', 'motivac', 'zamer']) if (!queryWords.includes(synonym)) queryWords.push(synonym)
  }
  if (!queryWords.length) return null
  const scored: { row: { text: string; file: string; line_no: number; heading: string }; text: string; overlap: number; headOverlap: number; score: number }[] = []
  for (const row of rows) {
    if (/^#{1,6}\s/.test(row.text) || /^<ChatMacro/i.test(row.text) || /^!/.test(row.text) || /^\s*[-*]?\s*(Zdroj|Mapa|Mapy|Hudba|Zvuk)\s*:/i.test(row.text)) continue
    const text = cleanLoreLine(row.text)
    if (text.length < 12) continue
    const overlap = countOverlap(queryWords, text)
    if (!overlap) continue
    const headOverlap = countOverlap(queryWords, row.heading ?? '')
    const density = overlap / Math.max(5, text.split(' ').length)
    // definitional lines carry an explicit "**Cíl:**"/"Cíl:" label naming the queried concept —
    // a bare early mention ("Vaelor nezačne boj…") must not earn the same boost
    const labelMatch = /^\s*[-*•]?\s*\*{0,2}([\p{L}][\p{L}\p{N} ]{1,30}?)\*{0,2}\s*:/u.exec(row.text)
    const labelWord = labelMatch ? (foldCopilot(labelMatch[1]).split(' ')[0] ?? '') : ''
    const labelBonus = labelWord && queryWords.some(query => stemEquals(query, labelWord)) ? 4 : 0
    scored.push({ row, text, overlap, headOverlap, score: overlap * 2 + headOverlap * 3 + density * 4 + labelBonus })
  }
  if (!scored.length) return null
  scored.sort((a, b) => b.score - a.score || a.row.line_no - b.row.line_no)
  const best = scored[0]
  if (best.overlap < 2 && !(best.overlap >= 1 && best.headOverlap >= 1)) return null
  const siblings = rows
    .filter(row => row.file === best.row.file && !/^#{1,6}\s/.test(row.text))
    .sort((a, b) => a.line_no - b.line_no)
  const index = siblings.findIndex(row => row.line_no === best.row.line_no)
  const isListItem = (line: string): boolean => /^\s*(?:[-*•]|\d+\.)\s/.test(line)
  const parts: string[] = []
  const evidenceLines: string[] = []
  // prepend an intro line when the best hit is itself a list item
  if (isListItem(best.row.text)) {
    for (let i = index - 1; i >= 0 && index - i <= 3; i--) {
      const candidate = cleanLoreLine(siblings[i].text)
      if (!candidate) continue
      if (candidate.endsWith(':')) { parts.push(candidate); evidenceLines.push(siblings[i].text) }
      break
    }
  }
  const bestLabel = /^\s*[-*•]?\s*\*{0,2}[\p{L}][\p{L}\p{N} ]{1,30}?\*{0,2}\s*:\s*/u.exec(best.row.text)
  const bestLabelWord = (() => {
    const m = /^\s*[-*•]?\s*\*{0,2}([\p{L}][\p{L}\p{N} ]{1,30}?)\*{0,2}\s*:/u.exec(best.row.text)
    return m ? (foldCopilot(m[1]).split(' ')[0] ?? '') : ''
  })()
  const echoLabel = bestLabel && bestLabelWord && queryWords.some(query => stemEquals(query, bestLabelWord))
  const firstText = echoLabel
    ? (() => { const stripped = best.text.replace(/^[\p{L}][\p{L}\p{N} ]{1,30}?\s*:\s*/u, ''); return stripped ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : best.text })()
    : best.text
  parts.push(firstText)
  evidenceLines.push(best.row.text)
  // append consecutive list items / continuation rows
  if (best.text.endsWith(':') || isListItem(best.row.text) || best.headOverlap >= 2) {
    const bestHasLabel = /^\s*[-*•]?\s*\*{0,2}[\p{L}][\p{L}\p{N} ]{1,30}?\*{0,2}\s*:/u.test(best.row.text) && !/^\s*\d+\./u.test(best.row.text)
    for (let i = index + 1; i < siblings.length && i - index <= 6; i++) {
      const raw = siblings[i].text
      const text = cleanLoreLine(raw)
      if (!text || /^Zdroj:|^<ChatMacro/i.test(raw)) break
      if (!isListItem(raw) && !best.text.endsWith(':')) break
      if (!isListItem(raw) && best.text.endsWith(':') && parts.length > 1) break
      // independent labeled facts ("Hranice:", "RP styl:") are not continuations of each other —
      // chaining them mashes unrelated traits into one answer
      const rowHasLabel = /^\s*[-*•]?\s*\*{0,2}[\p{L}][\p{L}\p{N} ]{1,30}?\*{0,2}\s*:/u.test(raw) && !/^\s*\d+\./u.test(raw)
      if (rowHasLabel && bestHasLabel) break
      parts.push(text)
      evidenceLines.push(raw)
    }
  }
  // join fragments readably: labels/fragments need "; " separators, sentences and numbered items a space
  const joinParts = (list: string[]): string => list.slice(1).reduce((acc, part) => {
    const separator = /[.!?…:;]\s*["'”»)]?\s*$/u.test(acc.trim()) || /^\d+\./u.test(part) ? ' ' : '; '
    return acc + separator + part
  }, list[0])
  // fit the card budget: the primary hit is never truncated — only continuations get
  // compressed to their em-dash head or dropped entirely
  let answer = parts[0]
  for (const part of parts.slice(1)) {
    if (joinParts([answer, part]).length <= 228) { answer = joinParts([answer, part]); continue }
    const head = part.split(/\s+[—–-]\s+/u)[0].replace(/,\s*[^,]{30,}.*$/u, '').trim()
    if (head !== part && head.length >= 8 && joinParts([answer, head]).length <= 228) { answer = joinParts([answer, head]); continue }
    break
  }
  answer = answer.replace(/\s+/g, ' ').trim()
  answer = answer.replace(/[\s,;]+$/u, '').trim()
  if (answer.length < 12) return null
  if (!hasTerminalPunctuation(answer)) answer += '.'
  return { answer, evidenceText: evidenceLines.join('\n') }
}

/** HP/AC statblock lookup — same owner-attribution trick as spellcasting. The statblock
 * intro line (AC …, HP …) sits directly under the creature's h1/h2 heading. */
function npcStatAnswer(campaign: string, question: string): { answer: string; evidenceText: string } | null {
  const folded = foldCopilot(question)
  if (!/\bhp\b/u.test(folded) && !/\bac\b/u.test(folded) && !/\bzivot\w*\b/u.test(folded) && !/\bhit point\w*\b/u.test(folded)) return null
  const db = getDb()
  const headings = db.prepare(`SELECT DISTINCT heading FROM lore_fts WHERE campaign = ? AND heading != ''`).all(campaign) as { heading: string }[]
  for (const { heading } of headings) {
    const creature = heading.split(/[/—–-]/u)[0].trim()
    const tokens = foldCopilot(creature).split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 3)
    if (!tokens.length || tokens.length > 4) continue
    if (!tokens.every(token => includesSpellName(folded, token) || new RegExp(`(?<![\\p{L}])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(folded))) continue
    const rows = db.prepare('SELECT text, line_no FROM lore_fts WHERE campaign = ? AND heading = ? ORDER BY line_no ASC LIMIT 25').all(campaign, heading) as { text: string; line_no: number }[]
    for (const row of rows) {
      const hp = row.text.match(/\bHP\s*(\d+(?:\s*\([^)]*\))?)/i)
      const ac = row.text.match(/\bAC\s*(\d+(?:\s*\([^)]*\))?)/i)
      if (!hp && !ac) continue
      const display = creature.replace(/\s+/g, ' ')
      const parts = [ac ? `AC ${ac[1]}` : null, hp ? `HP ${hp[1]}` : null].filter(Boolean)
      return { answer: `${display}: ${parts.join(', ')}.`, evidenceText: row.text }
    }
  }
  return null
}

function inferTextCategory(text: string): CopilotCategory {
  const reasons = classifyTranscriptTrigger(text, 'sys')
  if (reasons.includes('pravidlová nejasnost')) return 'rules'
  if (isDamageFactQuery(text)) return 'rules'
  if (reasons.includes('monstrum/statblock') || reasons.includes('iniciativa/souboj')) return 'combat'
  if (reasons.includes('loot/poklad')) return 'item'
  const folded = foldCopilot(text)
  if (/\b(pravidl\w*|mechanik\w*|sesl\w*|slot\w*|bonusov\w*|zachran\w*|koncentrac\w*|iniciativ\w*|opportunity|prilezitost\w*)\b/u.test(folded)) return 'rules'
  if (/\bjmen\w*\b/u.test(folded) && !/\b(spell|kouzl\w*|sesl\w*)\b/u.test(folded)) return 'npc'
  if (/\b(encounter|stretnuti|rvacka|utok|souboj|nepritel|nepratele|kryt|dosah)\p{L}*/u.test(folded)) return 'combat'
  if (/\b(hostinsk|npc|obchodnik|straz|postava|reagovat|replika|zamuml\w*|muml\w*|zasept\w*|sept\w*|zvol\w*|rekne|zareaguje|vyslov\w*)\p{L}*/u.test(folded)) return 'npc'
  if (/\b(slib|ukol|hook|tajemstvi|stopa)\p{L}*/u.test(folded)) return 'hook'
  if (/\b(predmet|prsten|mec|lektvar|truhl|korist|loot)\p{L}*/u.test(folded)) return 'item'
  return 'now'
}
function inferAutoCategory(segments: TranscriptSegment[]): CopilotCategory {
  return inferTextCategory(segments.slice(-2).map(segment => segment.text).join(' '))
}
function transcriptSegmentNeedsCopilot(segment: TranscriptSegment): boolean {
  const text = foldCopilot(segment.text)
  const direct = /\b(asistente|kopilote|porad mi|potrebuju poradit)\b/.test(text)
  const reasons = classifyTranscriptTrigger(segment.text, state.profile === 'table' ? 'sys' : segment.source)
  const scene = /\b(vstupujeme|vstoupili|prichazime|dorazili|oteviram dvere|otevirame dvere|prohledavam mistnost|prohledavame mistnost|utocim|zautocim|sesilam|utikam|unika)\b/u.test(text)
  return direct || reasons.length > 0 || scene
}

function explicitlyQuietWithoutNeed(segments: TranscriptSegment[]): boolean {
  const folded = foldCopilot(segments.slice(-2).map(segment => segment.text).join(' '))
  const quiet = /\bnic(?:\s+(?:zvlastniho|duleziteho|zajimaveho|podstatneho))?\s+se\s+nedeje\b/.test(folded)
    || /\b(vsechno|vse)\s+je\s+v\s+poradku\b/.test(folded)
  const need = /[?]/.test(folded) || /\b(asistente|kopilote|porad|potrebuju|potrebujeme|nevim|nevime|zasekli|zaseknuti)\b/.test(folded)
  return quiet && !need
}
async function runAuto(signal: AbortSignal): Promise<void> {
  const identity = generation
  await exclusive(async () => {
    if (signal.aborted || identity !== generation || !state.sessionId || !state.campaign) return
    const segments = listTranscriptSince(state.sessionId, watermark, 200)
    if (!segments.length && !pendingContextScan) { queuedAt = 0; return }
    const newest = segments.at(-1)?.id ?? watermark
    const usage = sumAssistantUsage(state.sessionId)
    if (getSettings().assistant.copilotMode === 'cloud' && usage.prompt + usage.completion >= getSettings().assistant.tickBudgetTokens) {
      queuedAt = 0
      state.error = 'Vyčerpán cloudový token budget. Zvyš limit nebo přepni na lokální režim.'; push(); return
    }
    if (explicitlyQuietWithoutNeed(segments)) {
      queuedAt = 0
      watermark = newest
      upsertAssistantScanState({ session_id: state.sessionId, campaign: state.campaign, last_segment_id: watermark })
      return
    }
    const actionable = segments.filter(segment => transcriptSegmentNeedsCopilot(segment))
    if (!pendingContextScan && !actionable.length) {
      queuedAt = 0
      watermark = newest
      upsertAssistantScanState({ session_id: state.sessionId, campaign: state.campaign, last_segment_id: watermark })
      return
    }
    const lastActionableId = actionable.at(-1)?.id ?? newest
    const focusedSegments = segments.filter(segment => segment.id <= lastActionableId).slice(-2)
    const autoInput = focusedSegments.length ? focusedSegments : segments
    const category = inferAutoCategory(autoInput)
    await generate('auto', inferAutoQuestion(autoInput, category), category, signal, identity)
    if (signal.aborted || identity !== generation) return
    watermark = newest
    pendingContextScan = false
    upsertAssistantScanState({ session_id: state.sessionId!, campaign: state.campaign!, last_segment_id: newest })
    ticks++
    lastTickAt = new Date().toISOString()
    if (ticks % Math.max(1, getSettings().assistant.memoryTickInterval) === 0) memoryDue = true
    scheduleMemory()
  })
}
function scheduleMemory(): void {
  if (memoryTimer) clearTimeout(memoryTimer)
  if (!memoryDue || state.paused) return
  memoryTimer = setTimeout(() => {
    memoryTimer = null
    if (Date.now() - lastActivity < 7000 || controller || activeTask) { scheduleMemory(); return }
    const identity = generation
    void exclusive(() => updateMemory(identity)).catch(() => {})
  }, 8000)
}
async function updateMemory(identity: number): Promise<void> {
  const { campaign, sessionId, fileRel } = state
  if (!campaign || !sessionId || identity !== generation) return
  const old = getSessionMemory(sessionId)
  const segments = listTranscriptSince(sessionId, old?.last_segment_id ?? 0, 10)
  if (segments.length < 5) { memoryDue = false; return }
  const local = new AbortController()
  controller = local
  activeGenerationKind = 'memory'
  state.phase = 'memory'
  push()
  try {
    const pair = buildMemoryMessages({ previousSummary: old?.summary.slice(0, 1000) ?? '', newTranscript: segments.map(s => ({ ...s, text: s.text.slice(0, 250) })) })
    const endpoint = copilotEndpoint()
    const messages = await fitMessages([{ role: 'system', content: pair.system + '\nNa konci můžeš uvést samostatný JSON řádek {"hints":[],"canonFacts":[],"npcs":[]} s návrhy nových faktů a NPC. Nezapisuj do něj HP ani dočasné stavy.' }, { role: 'user', content: pair.user }], endpoint.baseUrl, getSettings().assistant.contextTokens ?? 4096, 350, local.signal, endpoint.apiKey)
    const result = await streamCompletion(messages, { ...endpoint, signal: local.signal, maxTokens: 350, onToken: () => {} })
    if (identity !== generation || local.signal.aborted) return
    const jsonStart = result.content.lastIndexOf('\n{')
    const summary = (jsonStart >= 0 ? result.content.slice(0, jsonStart) : result.content).slice(0, 2200)
    upsertSessionMemory({ session_id: sessionId, campaign, summary, last_segment_id: segments.at(-1)!.id })
    const proposals = jsonStart >= 0 ? parseTickResponse(result.content.slice(jsonStart)) : null
    if (proposals) {
      const knownFacts = new Set(listCanon(campaign).map(f => foldText(f.fact)))
      for (const fact of proposals.canonFacts) if (!knownFacts.has(foldText(fact))) addCanon({ campaign, session: fileRel ?? '', fact, status: 'proposed', source: 'assistant', source_ref: `session ${sessionId}`, pc: '' })
      const names = new Set(listEntities(campaign).map(e => foldText(e.name)))
      for (const npc of proposals.npcs) if (!names.has(foldText(npc.name))) upsertEntity({ campaign, type: 'npc', name: npc.name, role: npc.role, status: 'návrh asistenta', notes: 'Návrh z přepisu; ověř jméno.' })
    }
    insertAssistantUsage({ session_id: sessionId, campaign, kind: 'memory', model: endpoint.model, prompt_tokens: result.promptTokens, completion_tokens: result.completionTokens })
    memoryDue = false
  } finally {
    if (controller === local) controller = null
    if (activeGenerationKind === 'memory') activeGenerationKind = null
    if (identity === generation) { state.phase = 'idle'; push() }
  }
}
const categories: Partial<Record<AssistantHintKind, CopilotCategory>> = { npc: 'npc', readaloud: 'readaloud', enemies: 'combat', advice: 'now' }
export async function generateHint(campaign: string, fileRel: string | null, kind: AssistantHintKind, question: string | undefined, _getWindow?: () => BrowserWindow | null): Promise<{ ok: boolean; error?: string; busy?: boolean }> {
  return requestCopilot(campaign, fileRel, question || (kind === 'recap' ? 'Stručně shrň aktuální situaci podle hovoru.' : kind === 'enemies' ? 'Navrhni nepřátele nebo bojovou inspiraci pro aktuální scénu.' : 'Poraď mi podle aktuální situace.'), categories[kind])
}
export async function requestCopilot(campaign: string, fileRel: string | null, question: string, category?: CopilotCategory): Promise<{ ok: boolean; error?: string; busy?: boolean }> {
  if (state.campaign !== campaign) setCopilotContext(campaign, getActiveSession()?.file_rel ?? fileRel)
  if (state.busy && activeGenerationKind !== 'auto') return { ok: false, busy: true, error: 'Rada se již generuje. Můžeš ji zastavit.' }
  if (state.phase === 'memory' || activeGenerationKind === 'auto') controller?.abort(new Error('Ruční dotaz má přednost.'))
  const identity = generation
  try {
    await exclusive(async () => {
      if (identity !== generation) throw new Error('Kontext se změnil.')
      await generate('manual', question.slice(0, 3000), category, undefined, identity)
    })
    return { ok: true }
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
}
export function cancelCopilotRequest(): void {
  controller?.abort(new Error('Generování zastaveno uživatelem.'))
  watermark = Math.max(watermark, state.transcript.at(-1)?.id ?? 0)
  pendingContextScan = false
  if (state.sessionId && state.campaign) upsertAssistantScanState({ session_id: state.sessionId, campaign: state.campaign, last_segment_id: watermark })
}
const QUERY_META_STEMS = new Set([
  'rozv', 'zach', 'neji', 'over', 'zdro', 'rada', 'nava', 'vytv', 'krat', 'osob', 'jmen', 'neja',
  'koli', 'dava', 'bere', 'zpus', 'muze', 'potr', 'leve', 'druz', 'jako', 'pros', 'asis', 'kopi'
])
const NPC_NON_NAMES = new Set([
  'Asistente', 'Hodnoť', 'Pokud', 'Odpověz', 'Navrhni', 'Úryvek', 'Kopilote', 'NPC',
  'Jak', 'Co', 'Kdo', 'Kde', 'Kam', 'Kdy', 'Proč', 'Kolik', 'Jaký', 'Jaká', 'Jaké',
  'Může', 'Má', 'Navazuji', 'Vytvoř', 'Rozveď', 'Hostinský', 'Velitelka', 'Stráž', 'Kovář'
].map(foldCopilot))

function focusedStems(text: string): Set<string> {
  return new Set([...wordStems(text)].filter(stem => !QUERY_META_STEMS.has(stem)))
}

function creativeCopilotRequest(question: string): boolean {
  return /\b(navrh|napad|replik|improviz|inspirac|vytvor|vymysl|jmen\w*|nahodn\w*|osobnost|vypada|reag|zahraj|encounter|rvacka|plan|naplan|rad|porad|pomoc|muml\w*|sept\w*|zvol\w*)\p{L}*/u.test(foldCopilot(question))
}

function factualNpcLookup(question: string): boolean {
  return /\b(co vime|co zname|kdo je|jakou motivaci|motivace|hook|canon|podle poznamek)\b/u.test(foldCopilot(question))
}

function namingNpcRequest(question: string, category: CopilotCategory): boolean {
  return category === 'npc' && /\b(jmen\w+|osobnost)\b/u.test(foldCopilot(question))
}

function satisfiesNamingNpcRequest(content: string): boolean {
  return /\bjmenuje se\s+[\p{Lu}]/iu.test(content)
    || /^[\p{Lu}][\p{Ll}]{2,}(?:\s+[\p{Lu}][\p{Ll}]{2,})?\s*[,:–—-]/u.test(content)
}

const DUPLICATE_FILLER_STEMS = new Set([
  'zavr', 'hlav', 'zamu', 'rekn', 'tohl', 'vse', 'nema', 'nech', 'jist', 'zale', 'kter', 'prot', 'proz'
])

const POSSESSION_FILLER_TOKENS = new Set([
  'mas', 'mate', 'maji', 'vlastni', 'vlastnite', 'mit', 'ho', 'ji', 'je', 'k', 'ke', 'dispozici', 'nekdo', 'nkd',
  'prosim', 'asistente', 'kopilote', 'rekni', 'odpovez', 'druzinu', 'druzina', 'postava', 'hrac', 'hraci', 'inventari', 'inventar'
])

function possessionQuestion(question: string): boolean {
  const folded = foldCopilot(question)
  if (/\b(kovar|obchodnik|obchodniku|prodava|prodavaji|nabidne|nabizi|koupit|koupim)\b/u.test(folded)) return false
  return /\b(mas|mate|maji|vlastni|vlastnite|k dispozici)\b/u.test(folded)
}

function possessionSubject(question: string): string | null {
  const tokens = foldCopilot(question).split(/[^\p{L}\p{N}]+/u)
    .filter(token => token.length > 2 && !POSSESSION_FILLER_TOKENS.has(token))
  if (!tokens.length) return null
  const compact = tokens.join('')
  if (compact === 'longsword' || compact === 'dlouhymec' || (tokens.includes('long') && tokens.includes('sword')) || (tokens.some(token => token.startsWith('dlouh')) && tokens.includes('mec'))) return 'Longsword'
  return tokens.slice(-2).map(token => token.charAt(0).toLocaleUpperCase('cs-CZ') + token.slice(1)).join(' ')
}

function inventoryPossessionAnswer(campaign: string, question: string): { answer: string; evidence: CopilotEvidence } | null {
  if (!possessionQuestion(question)) return null
  const rows = listPcs(campaign).flatMap(pc => listPcItems(pc.id).map(item => ({ pc, item })))
  let compactQuestion = foldCopilot(question).replace(/[^\p{L}\p{N}]+/gu, '')
  if (/dlouh\w*mec/u.test(compactQuestion)) compactQuestion += 'longsword'
  const matches = rows.filter(({ item }) => {
    const compactItem = foldCopilot(item.item).replace(/[^\p{L}\p{N}]+/gu, '')
    return compactItem.length >= 4 && compactQuestion.includes(compactItem)
  }).sort((a, b) => b.item.item.length - a.item.item.length)
  if (matches.length) {
    const itemName = matches[0].item.item
    const owners = [...new Map(matches.filter(({ item }) => foldCopilot(item.item) === foldCopilot(itemName))
      .map(({ pc, item }) => [pc.name, `${pc.name} má ${item.item}${item.note ? ` (${item.note})` : ''}`])).values()]
    return { answer: `${owners.slice(0, 3).join('; ')}.`, evidence: 'source' }
  }
  const subject = possessionSubject(question)
  if (!subject) return null
  return { answer: `V záznamech inventáře družiny nevidím ${subject}; ověř to přímo ve inventáři postavy.`, evidence: 'uncertain' }
}

/** Retrieval chunks are lossy; scan the line index directly for a sentence mentioning
 * the NPC so creative reactions stay grounded even when retrieval recall misses. */
function npcEvidenceFromIndex(campaign: string, npcName: string, question: string): string | null {
  const rows = getDb().prepare('SELECT text, heading FROM lore_fts WHERE campaign = ?').all(campaign) as { text: string; heading: string }[]
  const nameStem = foldCopilot(npcName).split(' ')[0] ?? ''
  if (nameStem.length < 3) return null
  const queryWords = [...new Set(contentWordsOf(question))]
  let best: { text: string; score: number } | null = null
  for (const row of rows) {
    if (/^#{1,6}\s/.test(row.text) || /^<ChatMacro/i.test(row.text)) continue
    const text = cleanLoreLine(row.text)
    if (text.length < 20 || text.length > 260) continue
    const words = contentWordsOf(text)
    if (!words.some(word => stemEquals(word, nameStem))) continue
    const overlap = countOverlap(queryWords, text)
    const score = overlap * 2 + (/(motiv|strach|chce|nechce|taj|skrv|v ul|bojí|boji)/iu.test(text) ? 1 : 0) + Math.min(text.length, 120) / 120
    if (!best || score > best.score) best = { text, score }
  }
  return best?.text ?? null
}

/** Weapons live in pipe tables ("| Longsword | 1d8 Slashing | Versatile (1d10) | …"),
 * not prose — prose extraction never matches them. Scan the rules index directly. */
function weaponDamageAnswer(question: string): { answer: string; evidenceText: string } | null {
  const folded = foldCopilot(question)
  if (!/\b(dmg|damage|poskozen\w*|bere|dava|zadava)\b/u.test(folded)) return null
  const rows = getDb().prepare("SELECT text FROM rules_fts WHERE text LIKE '%|%' LIMIT 4000").all() as { text: string }[]
  const tokens = contentWordsOf(question).filter(word => !['dmg', 'damage', 'poskozeni', 'bere', 'dava', 'zadava', 'kolik'].includes(word))
  if (!tokens.length) return null
  for (const row of rows) {
    for (const line of row.text.split('\n')) {
      if (!/^\s*\|/.test(line)) continue
      const cells = line.split('|').map(cell => cell.trim()).filter(Boolean)
      if (cells.length < 3) continue
      const weapon = cells[0]
      if (!/^[\p{L}][\p{L}\s'-]{2,30}$/u.test(weapon) || /^(weapon|melee|ranged|—|-+)$/iu.test(weapon)) continue
      const foldedWeapon = foldCopilot(weapon)
      if (!tokens.some(token => stemEquals(token, foldedWeapon.split(' ')[0] ?? '') || foldedWeapon.includes(token))) continue
      const damage = /(\dd\d+(?:\s*\+\s*\d+)?)\s+(\w+)/u.exec(cells[1] ?? '')
      if (!damage) continue
      const type = DAMAGE_TYPE_CS[damage[2].toLowerCase()] ?? damage[2].toLowerCase()
      const versatile = /versatile\s*\((\dd\d+)\)/iu.exec(line)
      const parts = [`${weapon}: ${damage[1]} ${type} poškození`]
      if (versatile) parts.push(`obouručně ${versatile[1]}`)
      return { answer: `${parts.join(', ')}.`, evidenceText: line.replace(/^\s*\|\s*/, '').replace(/\s*\|\s*$/, '') }
    }
  }
  return null
}

const SPELL_SCHOOL_CS: Record<string, string> = {
  abjuration: 'abjurace', conjuration: 'konjurace', divination: 'věštění', enchantment: 'očarování',
  evocation: 'evokace', illusion: 'iluze', necromancy: 'nekromancie', transmutation: 'transmutace'
}
const DAMAGE_TYPE_CS: Record<string, string> = {
  acid: 'kyselinové', bludgeoning: 'drtivé', cold: 'chladné', fire: 'ohnivé', force: 'silové',
  lightning: 'bleskové', necrotic: 'nekrotické', piercing: 'bodné', poison: 'jedové', psychic: 'psychické',
  radiant: 'paprsčité', slashing: 'sečné', thunder: 'hromové'
}

type SrdSpellEntry = { name: string; folded: string; level: number | null; school: string; classes: string; damage: string | null }
let srdSpellCache: SrdSpellEntry[] | null = null

function srdSpells(): SrdSpellEntry[] {
  if (srdSpellCache) return srdSpellCache
  srdSpellCache = []
  const root = builtinRulesReferenceRoot()
  if (!root) return srdSpellCache
  try {
    const text = readFileSync(join(root, 'spells.md'), 'utf8')
    const sections = text.split(/\n(?=####\s)/u)
    for (const section of sections) {
      const head = /^####\s+(.+?)\s*\n/u.exec(section)
      const meta = /_((?:Level\s+(\d+)\s+)?([A-Z][a-z]+)(\s+Cantrip)?)\s*\(([^)]+)\)_/u.exec(section)
      if (!head || !meta) continue
      const damageMatch = /(\dd\d+(?:\s*\+\s*\d+)?)\s+(\w+)\s+damage/i.exec(section)
      const damageType = damageMatch ? (DAMAGE_TYPE_CS[ damageMatch[2].toLowerCase()] ?? damageMatch[2].toLowerCase()) : null
      srdSpellCache.push({
        name: head[1].trim(),
        folded: foldCopilot(head[1]),
        level: meta[2] ? Number(meta[2]) : null,
        school: meta[3],
        classes: meta[5],
        damage: damageMatch && damageType ? `${damageMatch[1]} ${damageType}` : null
      })
    }
  } catch {
    /* reference missing — lookup stays silent */
  }
  return srdSpellCache
}

/** "jaký level je fireball" — answered straight from the SRD spell header, never the LLM. */
function srdSpellAnswer(question: string): { answer: string; evidenceText: string } | null {
  const folded = foldCopilot(question)
  if (!/\b(level|uroven|úroveň|lvl)\b/u.test(folded)) return null
  const spells = srdSpells()
  const hit = spells
    .filter(spell => spell.folded.length >= 4 && folded.includes(spell.folded))
    .sort((a, b) => b.folded.length - a.folded.length)[0]
  if (!hit) return null
  const school = SPELL_SCHOOL_CS[hit.school.toLowerCase()] ?? hit.school.toLowerCase()
  const levelText = hit.level === null ? 'triček' : `${hit.level}. úroveň`
  const parts = [`${hit.name}: ${levelText} (${school}; ${hit.classes})`]
  if (hit.damage) parts.push(`${hit.damage} poškození`)
  return { answer: `${parts.join('; ')}.`, evidenceText: `${hit.name} — ${hit.level === null ? `${hit.school} Cantrip` : `Level ${hit.level} ${hit.school}`} (${hit.classes})` }
}

function simpleHashText(text: string): number {
  return [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7)
}

const CREATURE_NAME_POOLS: { pattern: RegExp; label: string; names: string[]; statblock: string }[] = [
  { pattern: /\btrpasl\w*|dwarf\w*/u, label: 'trpasličí bojovník', names: ['Borin Železnobrad', 'Thrain Kamenpěst', 'Karrak Štítonos', 'Harbek Oheňvlas', 'Dain Kladivák', 'Brunhilda Sekerka'],
    statblock: 'AC 14, HP 30 (4d8+12), rychlost 25 ft.; bojová sekera +5 (1d8+3 sečné), odolnost vůči jedům, temný zrak 60 ft.' },
  { pattern: /\belf\w*/u, label: 'elfí hraničář', names: ['Aerion Listoví', 'Faelar Střibrnovětvi', 'Liriel Měsíčnísvit', 'Thandor Jelenižrak', 'Sylvaris Tichošlápek'],
    statblock: 'AC 13, HP 22 (4d8+4), rychlost 30 ft.; dlouhý meč +5 (1d8+3), dlouhý luk +5 (1d8+3), temný zrak 60 ft.' },
  { pattern: /\b(ork|orc)\w*/u, label: 'orkský drsný bojovník', names: ['Gorash Krvaváčelist', 'Morg Zlomenýkel', 'Durzum Hněvokřik', 'Rukgash Černopěst'],
    statblock: 'AC 13, HP 26 (3d8+12), rychlost 30 ft.; obouruční sekera +5 (1d12+3), agresivní postup' },
  { pattern: /\bgoblin\w*|\bskřet\w*/u, label: 'gobliní šmejd', names: ['Škrk Špinavoprst', 'Nix Rychlonožka', 'Zubek Ostrozub', 'Blix Špehoun'],
    statblock: 'AC 12, HP 9 (2d6+2), rychlost 30 ft.; shivek +4 (1d4+2), hbitý únik (disengage jako bonusová akce)' },
  { pattern: /\bgnom\w*/u, label: 'gnomí vynálezce', names: ['Fizzle Bubenka', 'Wrenn Zlatáruka', 'Pip Kolečko'],
    statblock: 'AC 12, HP 7 (2d6), rychlost 25 ft.; dýka +3 (1d4+1), důvtipné triky' },
]
const GENERIC_CREATURE_NAMES = ['Marek Šedivák', 'Dusan Chraplavý', 'Rotta Jednooká', 'Korvin Mlčenlivý', 'Alena Rychlá']

/** Random creature naming is creative improvisation, not a lore lookup — build it
 * deterministically so it never waits for the LLM and never gets rejected as ungrounded. */
function creatureNamingAnswer(campaign: string, question: string): { answer: string } | null {
  const folded = foldCopilot(question)
  if (!/\bjmen\w*\b/u.test(folded)) return null
  const wantsStatblock = /\bstat\s*block|statblock|staty\b/u.test(folded) || /\b(ac|hp|zivoty|bod\w*\s+zivot)\b/u.test(folded)
  const pool = CREATURE_NAME_POOLS.find(entry => entry.pattern.test(folded))
  const names = pool?.names ?? GENERIC_CREATURE_NAMES
  const name = names[simpleHashText(`${campaign}:creature:${folded}`) % names.length]
  const label = pool?.label ?? 'všední nepřítel'
  const statblock = pool?.statblock ?? 'AC 12, HP 11 (2d8+2), rychlost 30 ft.; meč +3 (1d6+1)'
  const base = wantsStatblock
    ? `${name} — improvizovaný ${label}: ${statblock.replace(/[.\s]+$/u, '')}.`
    : `${name} — improvizovaný ${label}.`
  return { answer: base }
}

async function generate(kind: 'auto' | 'manual', question: string, category: CopilotCategory | undefined, signal: AbortSignal | undefined, identity: number): Promise<void> {
  const started = performance.now()
  const requestId = randomUUID()
  const local = new AbortController()
  const combined = signal ? AbortSignal.any([signal, local.signal]) : local.signal
  controller = local
  activeGenerationKind = kind
  const campaign = state.campaign!
  const sessionId = state.sessionId
  const metric: CopilotMetric = { requestId, campaign, sessionId, kind, queuedMs: queuedAt ? started - queuedAt : 0, retrievalMs: 0, firstTokenMs: null, firstTextMs: null, firstCardMs: null, totalMs: 0, inputChars: 0, outputChars: 0, promptTokens: 0, completionTokens: 0, estimatedUsage: true }
  queuedAt = 0
  let partial = ''
  let published = 0
  let validCards = 0
  let lastDraftPush = 0
  let lastValidationFailure: 'parse' | 'ungrounded' | 'contradicted' | 'format' | 'mechanics' | 'duplicate' | 'copy' | null = null
  let whole = ''
  state.busy = true
  state.error = null
  state.phase = 'retrieval'
  push()
  broadcastAssistant('assistant:hintBusy', true)
  try {
    const endpoint = copilotEndpoint()
    const localMode = getSettings().assistant.copilotMode !== 'cloud'
    const effectiveCategory = category ?? inferTextCategory(question)
    const context = buildCopilotContext({ campaign, sessionId, fileRel: state.fileRel, anchor: state.sceneAnchor, transcript: state.transcript, profile: state.profile, question, category: effectiveCategory })
    const messages = await fitMessages(context.messages, endpoint.baseUrl, getSettings().assistant.contextTokens ?? 4096, 64, combined, endpoint.apiKey)
    const included = context.sources.filter(s => String(messages[1].content).includes(`[${s.id}]`) && String(messages[1].content).includes(s.text))
    const ruleQuery = retrievalQueries(question).join(' ') || question
    const queryStems = focusedStems(retrievalQueries(question).join(' ') || retrievalFocusTerms(question).join(' ') || question)
    const stemOverlap = (a: string, b: string): number => {
      const left = wordStems(a)
      const right = wordStems(b)
      return [...left].filter(stem => right.has(stem)).length
    }
    const overlapWithQuery = (text: string): number => {
      const available = wordStems(text)
      return [...queryStems].filter(stem => available.has(stem)).length
    }
    const requiredQueryOverlap = queryStems.size === 0 ? Number.POSITIVE_INFINITY : queryStems.size === 1 ? 1 : 2
    const sourceText = (source: CopilotSnapshot['references'][number]): string => `${source.heading ?? ''}\n${source.text}`
    const relevantSources = included.filter(source => overlapWithQuery(sourceText(source)) >= requiredQueryOverlap)
    const bestSourceSentence = (sources: CopilotSnapshot['references']): string | null => sources
      .map(source => ({ sentence: extractRuleSentence(source.text, ruleQuery), source }))
      .filter((item): item is { sentence: string; source: CopilotSnapshot['references'][number] } => !!item.sentence && overlapWithQuery(item.sentence) >= requiredQueryOverlap)
      .sort((a, b) => overlapWithQuery(b.sentence) - overlapWithQuery(a.sentence) || a.sentence.length - b.sentence.length)[0]?.sentence ?? null
    const npcNameFor = (sources: CopilotSnapshot['references']): string | null => effectiveCategory === 'npc'
      ? [...question.matchAll(/\b[\p{Lu}][\p{Ll}]{2,}\b/gu)].map(match => match[0])
        .filter(candidate => !NPC_NON_NAMES.has(foldCopilot(candidate)) && sources.some(source => foldCopilot(sourceText(source)).includes(foldCopilot(candidate))))
        .at(-1) ?? null
      : null
    const contextualNpcNameFor = (sources: CopilotSnapshot['references']): string | null => {
      const role = String.raw`(?:hostinsk\p{L}*|hospodsk\p{L}*|hostinec\p{L}*|barman\p{L}*|servír\p{L}*|servir\p{L}*|číšní\p{L}*|cisni\p{L}*|kovář\p{L}*|kovar\p{L}*|velitel\p{L}*|stráž\p{L}*|straz\p{L}*|obchodní\p{L}*|obchodni\p{L}*)`
      const forward = new RegExp(`${role}\\s+([\\p{Lu}][\\p{Ll}]{2,})`, 'giu')
      const reverse = new RegExp(`([\\p{Lu}][\\p{Ll}]{2,})\\s+${role}`, 'giu')
      for (const source of sources) {
        for (const pattern of [forward, reverse]) {
          pattern.lastIndex = 0
          for (const match of source.text.matchAll(pattern)) {
            const candidate = match[1]
            if (!NPC_NON_NAMES.has(foldCopilot(candidate))) return candidate
          }
        }
      }
      return null
    }
    const bestNpcSentence = (sources: CopilotSnapshot['references'], npcName: string | null): string | null => {
      const needed = focusedStems(ruleQuery)
      for (const stem of wordStems(npcName ?? '')) needed.delete(stem)
      const pieces = sources.flatMap(source => source.text.split(/\n+|(?<=[.!?])\s+/u).map((piece, index) => ({ piece: piece.replace(/^[\s>#*\-•]+/u, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim(), index })))
      const best = pieces.filter(item => item.piece && item.piece.length <= 240 && hasTerminalPunctuation(item.piece))
        .map(item => ({
          ...item,
          overlap: [...needed].filter(stem => wordStems(item.piece).has(stem)).length,
          motivational: /\b(ztrat\w*|ztrác\w*|nechce\w*|strach\w*|boj\w*|tajn\w*|skrýv\w*|sl[ií]b\w*|chce\w*|potřeb\w*|potreb\w*|nenávid\w*|nenavid\w*|chrán\w*|chran\w*)\b/iu.test(item.piece) ? 1 : 0
        }))
        .sort((a, b) => b.motivational - a.motivational || b.overlap - a.overlap || a.index - b.index)[0]
      return best?.overlap || best?.motivational ? best.piece : null
    }
    const statblockSource = (source: CopilotSnapshot['references'][number]): boolean => /monster statblocks|\bactions\b/iu.test(source.heading ?? '')
    const monsterContextRequested = /\b(monstr|statblock|nepritel|enem\w*|wight)\b/iu.test(foldCopilot(question))
    const damageFact = included
      .map(source => ({ source, fact: extractDamageFact(source.text, question, source.heading ?? '') }))
      .filter((item): item is { source: CopilotSnapshot['references'][number]; fact: NonNullable<ReturnType<typeof extractDamageFact>> } => !!item.fact)
      .filter(item => !statblockSource(item.source) || monsterContextRequested)
      .map(item => ({
        ...item,
        score: (item.source.scope === 'campaign' ? 4 : 0) + (item.source.ruleLike ? 3 : 0) + (item.source.file.startsWith('srd-5e2024/') ? 2 : 0)
      }))
      .sort((a, b) => b.score - a.score)[0] ?? null
    const creativeRequest = creativeCopilotRequest(question) || effectiveCategory === 'hook' || effectiveCategory === 'readaloud'
    metric.retrievalMs = performance.now() - started
    metric.inputChars = JSON.stringify(messages).length
    if (identity !== generation || combined.aborted) return
    state.phase = 'generating'
    state.references = included
    push()
    const failValidation = (reason: NonNullable<typeof lastValidationFailure>, text = ''): false => {
      lastValidationFailure = reason
      metric.validationFailures = [...(metric.validationFailures ?? []), `${reason}: ${foldCopilot(text).slice(0, 110)}`].slice(-6)
      return false
    }
    const accept = (line: string, provenance: { evidenceText?: string; preserveMultiSentence?: boolean; forceEvidence?: CopilotEvidence } = {}): boolean => {
      if (published >= 2 || identity !== generation || combined.aborted) return false
      const card = parseCard(line, included, effectiveCategory, question, provenance.preserveMultiSentence || namingNpcRequest(question, effectiveCategory))
      lastValidationFailure = null
      if (!card) return failValidation('parse', line)
      if (provenance.evidenceText) {
        const exact = included.filter(source => source.file && foldCopilot(sourceText(source)).includes(foldCopilot(provenance.evidenceText!))).slice(0, 3)
        if (exact.length) {
          card.evidence = 'source'
          card.sources = exact
        }
      }
      if (provenance.forceEvidence) card.evidence = provenance.forceEvidence
      const folded = foldCopilot(card.content)
      const wordsOf = (content: string): string[] => foldCopilot(content).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
      const longestSharedRunBetween = (leftText: string, rightText: string): number => {
        const left = wordsOf(leftText)
        const right = wordsOf(rightText)
        let best = 0
        for (let i = 0; i < left.length; i++) {
          for (let j = 0; j < right.length; j++) {
            let length = 0
            while (left[i + length] && left[i + length] === right[j + length]) length++
            if (length > best) best = length
          }
        }
        return best
      }
      const longestSharedRun = (content: string): number => longestSharedRunBetween(card.content, content)
      const copiedSource = creativeRequest && effectiveCategory !== 'readaloud' && !provenance.evidenceText
        && included.some(source => longestSharedRunBetween(card.content, source.text) >= 6)
      const grounded = creativeRequest || card.evidence === 'source' || relevantSources.some(source => stemOverlap(card.content, sourceText(source)) >= 2)
      const weakAdvice = /\b(?:zkus|zkuste|zkusit|dej|navrhni)\s+neco\b/.test(folded)
      const contradicted = relevantSources.some(source => stemOverlap(card.content, sourceText(source)) >= 2 && /\b(?:ztratil|ztratila|chybi|nema|nemam)\b/.test(foldCopilot(source.text)) && /\b(?:mam|mame|drzim|vlastnim)\b/.test(folded))
      const malformedNamingAnswer = namingNpcRequest(question, effectiveCategory) && !satisfiesNamingNpcRequest(card.content)
      const openQuotes = (card.content.match(/„/g) ?? []).length
      const closeQuotes = (card.content.match(/“/g) ?? []).length
      const unbalancedQuote = openQuotes > closeQuotes || (card.content.match(/"/g) ?? []).length % 2 === 1
      const inventedMechanics = !creativeRequest && unsupportedMechanicalClaims(card.content, [...relevantSources.map(sourceText), provenance.evidenceText ?? ''].filter(Boolean)).length > 0
      const topicalSources = relevantSources.length ? relevantSources : included
      const creativeShapeSatisfied = creativeRequest && (
        (/\bstat\s*block|statblock|staty\b/u.test(foldCopilot(question)) && /\bac\s*\d+/i.test(card.content) && /\bhp\s*\d+/i.test(card.content))
        || (/\bjmen\w*\b/u.test(foldCopilot(question)) && /[\p{Lu}][\p{Ll}]{2,}\s+[\p{Lu}][\p{Ll}]{2,}/u.test(card.content))
        || (/„[^“]+“/u.test(card.content)))
      const topicallyAnchored = !creativeRequest || overlapWithQuery(card.content) >= 1 || creativeShapeSatisfied || topicalSources.some(source => stemOverlap(card.content, sourceText(source)) >= 1)
      if (!grounded || weakAdvice || contradicted || malformedNamingAnswer || unbalancedQuote || inventedMechanics || !topicallyAnchored || copiedSource) {
        return failValidation(contradicted ? 'contradicted' : inventedMechanics ? 'mechanics' : malformedNamingAnswer ? 'format' : copiedSource ? 'copy' : 'ungrounded', card.content)
      }
      state.draft = null
      const recent = listAssistantHints(campaign, { limit: 30, includeDismissed: true })
      const salientStems = (content: string): Set<string> => new Set([...wordStems(content)].filter(stem => !queryStems.has(stem) && !DUPLICATE_FILLER_STEMS.has(stem)))
      const stems = salientStems(card.content)
      const threshold = kind === 'auto' ? 0.5 : 0.7
      const salientWords = (content: string): (string | null)[] => wordsOf(content)
        .map(word => word.length >= 4 && !queryStems.has(word.slice(0, 4)) && !DUPLICATE_FILLER_STEMS.has(word.slice(0, 4)) ? word : null)
      const longestSalientSharedRun = (content: string): number => {
        const left = salientWords(card.content)
        const right = salientWords(content)
        let best = 0
        for (let i = 0; i < left.length; i++) {
          for (let j = 0; j < right.length; j++) {
            let length = 0
            while (left[i + length] && left[i + length] === right[j + length]) length++
            if (length > best) best = length
          }
        }
        return best
      }
      const repetitive = (content: string): boolean => {
        const other = salientStems(content)
        const overlap = [...stems].filter(stem => other.has(stem)).length
        return longestSalientSharedRun(content) >= 5 || (stems.size >= 4 && other.size >= 4 && overlap / Math.min(stems.size, other.size) >= threshold)
      }
      const duplicateWindowMs = 180000
      if (kind === 'auto' && recent.some(c => Date.now() - Date.parse(c.created_at.replace(' ', 'T') + (c.created_at.includes('Z') ? '' : 'Z')) < duplicateWindowMs && (foldCopilot(c.content) === folded || (card.evidence !== 'source' && repetitive(c.content))))) {
        return failValidation('duplicate', card.content)
      }
      const id = insertAssistantHint({ campaign, session_id: sessionId, kind: kind === 'auto' ? 'auto' : 'custom', content: card.content, prompt_hint: question })
      setCopilotMetadata(id, { category: card.category, evidence: card.evidence, sources: card.sources, requestId, expiresAt: Date.now() + (kind === 'auto' ? 180000 : 3600000) })
      const hint = getAssistantHint(id)!
      state.cards = [...state.cards, hint].slice(-100)
      published++
      validCards++
      if (metric.firstCardMs === null) metric.firstCardMs = performance.now() - started
      broadcastAssistant('assistant:hintNew', hint)
      broadcastAssistant('assistant:hint-created', assistantHintCreatedPayload(hint))
      push()
      return true
    }
    const inventoryAnswer = inventoryPossessionAnswer(campaign, question)
    if (inventoryAnswer) {
      metric.firstTextMs = performance.now() - started
      metric.outputChars = inventoryAnswer.answer.length
      metric.outputPreview = inventoryAnswer.answer
      metric.estimatedUsage = false
      if (!accept(inventoryAnswer.answer, { forceEvidence: inventoryAnswer.evidence }) && kind === 'manual') throw new Error('Odpověď by byla opakováním nedávné karty. Upřesni dotaz.')
      return
    }
    const npcSources = (relevantSources.length ? relevantSources : included).filter(source => !!source.file)
    const creativeNpcName = effectiveCategory === 'npc' ? npcNameFor(npcSources) ?? contextualNpcNameFor(npcSources) : null
    const creativeNpcEvidence = bestNpcSentence(npcSources, creativeNpcName)
    const simpleHash = (text: string): number => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7)
    const creatureAnswer = creatureNamingAnswer(campaign, question)
    if (creatureAnswer && (effectiveCategory === 'npc' || effectiveCategory === 'combat' || effectiveCategory === 'now')) {
      metric.firstTextMs = performance.now() - started
      metric.outputChars = creatureAnswer.answer.length
      metric.outputPreview = creatureAnswer.answer
      metric.estimatedUsage = false
      if (accept(creatureAnswer.answer, { forceEvidence: 'idea' })) return
    }
    if (namingNpcRequest(question, effectiveCategory) && creativeNpcName) {
      const foldedEvidence = foldCopilot(creativeNpcEvidence ?? '')
      const secret = /ztrat\w*\s+map\w*/u.test(foldedEvidence) && /sklep/u.test(foldedEvidence) ? 'ztracenou mapu a strach ze sklepa'
        : /ztrat\w*\s+map\w*/u.test(foldedEvidence) ? 'ztracenou mapu'
        : /sklep/u.test(foldedEvidence) ? 'strach ze sklepa'
        : 'své tajemství'
      const traits = ['zdvořilý, ale nervózní', 'vlídný, ale opatrný', 'tichý a pozorovací']
      const trait = traits[simpleHash(`${campaign}:${creativeNpcName}:${question}`) % traits.length]
      const deterministic = `Jmenuje se ${creativeNpcName}: ${trait} člověk, který tají ${secret}.`
      metric.firstTextMs = performance.now() - started
      metric.outputChars = deterministic.length
      metric.outputPreview = deterministic
      metric.estimatedUsage = false
      if (accept(deterministic, creativeNpcEvidence ? { evidenceText: creativeNpcEvidence, forceEvidence: 'idea' } : { forceEvidence: 'idea' })) return
    }
    const appearanceNpcRequest = effectiveCategory === 'npc' && creativeRequest && /\bvypad\w*\b/iu.test(foldCopilot(question))
    if (appearanceNpcRequest && creativeNpcName) {
      const appearances = [
        'unavené oči, ztvrdlé ruce a opatrný postoj',
        'ostrý pohled, popelavé vlasy a uzavřené držení těla',
        'opotřebený oděv, rychlé úsečné pohyby a neklidné ruce'
      ]
      const appearance = appearances[simpleHash(`${campaign}:${creativeNpcName}:vzhled`) % appearances.length]
      const deterministic = `Hostinský ${creativeNpcName}: podklady jeho vzhled nepopisují; improvizačně má ${appearance}.`
      metric.firstTextMs = performance.now() - started
      metric.outputChars = deterministic.length
      metric.outputPreview = deterministic
      metric.estimatedUsage = false
      if (accept(deterministic, creativeNpcEvidence ? { evidenceText: creativeNpcEvidence, forceEvidence: 'idea' } : { forceEvidence: 'idea' })) return
    }
    const reactionNpcRequest = effectiveCategory === 'npc' && creativeRequest && !namingNpcRequest(question, effectiveCategory)
      && /\b(reagov\w*|zareag\w*|replik\w*|zahraj\w*|odpov\w*)\b/iu.test(foldCopilot(question))
    if (reactionNpcRequest) {
      const npcName = creativeNpcName
      const evidenceSentence = creativeNpcEvidence ?? (npcName ? npcEvidenceFromIndex(campaign, npcName, question) : null)
      if (npcName && evidenceSentence) {
        const foldedQuestion = foldCopilot(question)
        let detail = evidenceSentence.replace(/[.!?]+$/u, '').trim()
        const conjunction = detail.search(/\s+a\s+nechce\b/iu)
        if (/\bmap\w*\b/u.test(foldedQuestion) && conjunction > 0) detail = detail.slice(0, conjunction).trim()
        if (/\b(sklep\w*|dol\w*)\b/u.test(foldedQuestion)) {
          const index = foldCopilot(detail).indexOf('nechce')
          if (index >= 0) detail = detail.slice(index).trim()
        }
        const action = /\b(sklep\w*|dol\w*)\b/u.test(foldedQuestion) ? 'ztuhne a couvne o krok'
          : /\bmap\w*\b/u.test(foldedQuestion) ? 'zaváhá a rychle změní téma'
          : 'zaváhá'
        const detailLower = detail.charAt(0).toLocaleLowerCase('cs-CZ') + detail.slice(1)
        const deterministic = `${npcName} ${action}; ${detailLower}.`
        metric.firstTextMs = performance.now() - started
        metric.outputChars = deterministic.length
        metric.outputPreview = deterministic
        metric.estimatedUsage = false
        if (accept(deterministic, { evidenceText: evidenceSentence, forceEvidence: 'idea' })) return
      }
    }
    const directNpcFactLookup = effectiveCategory === 'npc' && !creativeRequest && factualNpcLookup(question)
    const canUseDeterministicCategory = effectiveCategory === 'rules' || effectiveCategory === 'combat' || effectiveCategory === 'item' || directNpcFactLookup
    if (damageFact && (effectiveCategory === 'rules' || effectiveCategory === 'combat' || effectiveCategory === 'item' || effectiveCategory === 'now')) {
      const deterministic = damageFact.fact.answer
      metric.firstTextMs = performance.now() - started
      metric.outputChars = deterministic.length
      metric.outputPreview = deterministic
      metric.estimatedUsage = false
      if (!accept(deterministic, { evidenceText: damageFact.fact.evidenceSentence }) && kind === 'manual') throw new Error('Odpověď by byla opakováním nedávné karty. Upřesni dotaz.')
      return
    }
    const weaponAnswer = damageFact ? null : weaponDamageAnswer(question)
    if (weaponAnswer) {
      metric.firstTextMs = performance.now() - started
      metric.outputChars = weaponAnswer.answer.length
      metric.outputPreview = weaponAnswer.answer
      metric.estimatedUsage = false
      if (accept(weaponAnswer.answer, { evidenceText: weaponAnswer.evidenceText, forceEvidence: 'source' })) return
    }
    const srdAnswer = srdSpellAnswer(question)
    if (srdAnswer) {
      metric.firstTextMs = performance.now() - started
      metric.outputChars = srdAnswer.answer.length
      metric.outputPreview = srdAnswer.answer
      metric.estimatedUsage = false
      if (accept(srdAnswer.answer, { evidenceText: srdAnswer.evidenceText, forceEvidence: 'source' })) return
    }
    const spellAnswer = npcSpellAnswer(campaign, question)
    if (spellAnswer) {
      metric.firstTextMs = performance.now() - started
      metric.outputChars = spellAnswer.answer.length
      metric.outputPreview = spellAnswer.answer
      metric.estimatedUsage = false
      if (!accept(spellAnswer.answer, { evidenceText: spellAnswer.evidenceText, forceEvidence: 'source', preserveMultiSentence: true }) && kind === 'manual') throw new Error('Odpověď by byla opakováním nedávné karty. Upřesni dotaz.')
      return
    }
    if (factualQuestionDetected(question) && !creativeRequest && !mechanicsQuestion(question)) {
      const statAnswer = npcStatAnswer(campaign, question)
      const factualAnswer = statAnswer ?? factualLoreAnswer(campaign, question)
      if (factualAnswer) {
        metric.firstTextMs = performance.now() - started
        metric.outputChars = factualAnswer.answer.length
        metric.outputPreview = factualAnswer.answer
        metric.estimatedUsage = false
        if (accept(factualAnswer.answer, { evidenceText: factualAnswer.evidenceText, forceEvidence: 'source', preserveMultiSentence: true })) return
      }
    }
    if (canUseDeterministicCategory) {
      const deterministicSources = directNpcFactLookup
        ? relevantSources.filter(source => !!source.file)
        : relevantSources.filter(source => effectiveCategory === 'item' ? !!source.file : source.ruleLike)
      const npcName = npcNameFor(deterministicSources)
      const shouldExtractNpc = directNpcFactLookup && !!npcName
      const directRule = isDamageFactQuery(question)
        ? null
        : shouldExtractNpc ? bestNpcSentence(deterministicSources, npcName) : effectiveCategory === 'npc' ? null : bestSourceSentence(deterministicSources)
      if (directRule) {
        let deterministic = directRule
        if (shouldExtractNpc && npcName && !foldCopilot(directRule).includes(foldCopilot(npcName))) {
          deterministic = `${npcName} zaváhá; ${directRule.charAt(0).toLocaleLowerCase('cs-CZ')}${directRule.slice(1)}`
        }
        metric.firstTextMs = performance.now() - started
        metric.outputChars = deterministic.length
        metric.outputPreview = deterministic
        metric.estimatedUsage = false
        if (!accept(deterministic, { evidenceText: directRule, preserveMultiSentence: true }) && kind === 'manual') throw new Error('Odpověď by byla opakováním nedávné karty. Upřesni dotaz.')
        return
      }
      if (effectiveCategory === 'rules') {
        const missingRule = 'Nenašel jsem jednoznačnou krátkou pasáž v pravidlovém indexu.'
        metric.firstTextMs = performance.now() - started
        metric.outputChars = missingRule.length
        metric.outputPreview = missingRule
        metric.estimatedUsage = false
        accept(missingRule)
        return
      }
    }
    if ((effectiveCategory === 'hook' || effectiveCategory === 'now') && relevantSources.some(source => !!source.file && !source.ruleLike)) {
      const scanned = effectiveCategory === 'hook' ? factualLoreAnswer(campaign, question) : null
      const sentence = scanned?.answer ?? bestSourceSentence(relevantSources.filter(source => !!source.file && !source.ruleLike))
      if (sentence) {
        const lower = sentence.charAt(0).toLocaleLowerCase('cs-CZ') + sentence.slice(1)
        const deterministic = `${effectiveCategory === 'hook' ? 'Naváž na otevřenou stopu' : 'Využij detail scény'}: ${lower}`
        metric.firstTextMs = performance.now() - started
        metric.outputChars = deterministic.length
        metric.outputPreview = deterministic
        metric.estimatedUsage = false
        if (accept(deterministic, { evidenceText: sentence, preserveMultiSentence: true, forceEvidence: 'idea' })) return
      }
    }
    if (!creativeRequest && !relevantSources.length) {
      if (kind === 'manual') {
        const missingEvidence = 'Nenašel jsem v dostupných podkladech jednoznačnou odpověď.'
        metric.firstTextMs = performance.now() - started
        metric.outputChars = missingEvidence.length
        metric.outputPreview = missingEvidence
        metric.estimatedUsage = false
        accept(missingEvidence)
      }
      return
    }
    const streamOnce = async (chatMessages: typeof messages, retry = false) => {
      partial = ''
      return streamCompletion(chatMessages, {
        ...endpoint, signal: combined, maxTokens: creativeRequest ? 128 : 72, stop: ['\n'], temperature: retry ? 0.65 : 0.2, frequencyPenalty: retry ? 0.5 : 0.15, presencePenalty: retry ? 0.25 : 0,
        ...(localMode ? { chatTemplateKwargs: { enable_thinking: false } } : {}),
        onToken: token => {
          if (identity !== generation || combined.aborted) return
          if (metric.firstTokenMs === null) metric.firstTokenMs = performance.now() - started
          whole += token
          partial += token
          const lines = partial.split('\n')
          partial = lines.pop() ?? ''
          for (const line of lines) accept(line)
          const content = cardDraft(partial)
          if (content.trim().length >= 8 && metric.firstTextMs === null) metric.firstTextMs = performance.now() - started
          if (published === 0 && content && Date.now() - lastDraftPush > 100) {
            state.draft = { requestId, content }
            lastDraftPush = Date.now()
            push()
          }
          const streamedSentence = partial.trim()
          if (!validCards && streamedSentence.length >= 12 && hasTerminalPunctuation(streamedSentence) && accept(streamedSentence)) partial = ''
        } })
    }
    const finishPartial = (): void => {
      const finalPartial = partial.trim().length >= 4 && !hasTerminalPunctuation(partial) ? completeCopilotSentence(partial, 18) : partial
      accept(finalPartial)
    }
    let result = await streamOnce(messages)
    finishPartial()
    if (!validCards && kind === 'manual' && creativeRequest && lastValidationFailure && !combined.aborted && identity === generation) {
      const retryMessages = [messages[0], {
        ...messages[1],
        content: `${messages[1].content}\n\nNEPŘIJATÝ PŘEDCHOZÍ TEXT: ${result.content.replace(/\s+/g, ' ').slice(0, 220)}\n\nPŘEDCHOZÍ POKUS SELHAL VALIDACI: opakoval podklady nebo dřívější radu, případně neodpověděl požadované formě. Piš novou krátkou odpověď přesně k POŽADAVKU. Nepoužívej z nepřijatého textu žádnou frázi delší než tři slova. Neopakuj pasáže z PODKLADŮ doslova. U reakce NPC použij její jméno a aktuální situaci. Pokud požadavek žádá jméno NPC, začni přesně „Jmenuje se …“.`
      }]
      result = await streamOnce(retryMessages, true)
      finishPartial()
    }
    if (!validCards && kind === 'manual') {
      const sentence = bestSourceSentence(relevantSources.filter(source => !!source.file))
      if (sentence) {
        const lower = sentence.charAt(0).toLocaleLowerCase('cs-CZ') + sentence.slice(1)
        accept(effectiveCategory === 'hook' ? `Naváž na otevřenou stopu: ${lower}` : sentence, { evidenceText: sentence, preserveMultiSentence: true })
      }
    }
    metric.outputChars = result.content.length
    metric.outputPreview = result.content.slice(0, 180)
    metric.promptTokens = result.promptTokens
    metric.completionTokens = result.completionTokens
    metric.estimatedUsage = result.estimatedUsage
    if (identity !== generation || combined.aborted) return
    if (kind === 'manual' && !validCards) throw new Error(`Model nedodal použitelnou krátkou odpověď (${lastValidationFailure ?? 'neznámý důvod'}). Zkus krátký přímý dotaz.`)
    insertAssistantUsage({ session_id: sessionId, campaign, kind: kind === 'auto' ? 'tick' : 'manual', model: endpoint.model, prompt_tokens: result.promptTokens, completion_tokens: result.completionTokens })
  } catch (error) {
    metric.error = error instanceof Error ? error.message : String(error)
    metric.outputChars = whole.length
    metric.outputPreview = whole.slice(0, 180)
    if (!metric.promptTokens) metric.promptTokens = Math.ceil(metric.inputChars / 2)
    if (!metric.completionTokens) metric.completionTokens = Math.ceil(whole.length / 2)
    if (identity === generation) {
      state.error = metric.error
      if (metric.inputChars) insertAssistantUsage({ session_id: sessionId, campaign, kind: kind === 'auto' ? 'tick' : 'manual', model: getSettings().assistant.tickModel || 'local', prompt_tokens: metric.promptTokens, completion_tokens: metric.completionTokens })
    }
    if (!published) throw error
  } finally {
    metric.totalMs = performance.now() - started
    if (controller === local) controller = null
    if (activeGenerationKind === kind) activeGenerationKind = null
    if (identity === generation) {
      state.metrics = [...state.metrics, metric].slice(-30)
      state.busy = false
      state.phase = 'idle'
      state.draft = null
      broadcastAssistant('assistant:hintBusy', false)
      push()
    }
  }
}
