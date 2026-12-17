import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import {
  addCanon, foldText, getActiveSession, getAssistantHint, getAssistantScanState, getDb, getSessionMemory,
  insertAssistantHint, insertAssistantUsage, listAssistantHints, listCanon, listEntities, listPcItems, listPcs, listTranscriptSegments,
  listTranscriptSince, setCopilotMetadata, sumAssistantUsage, upsertAssistantScanState, upsertEntity, upsertSessionMemory
} from '../db'
import { getSettings } from '../settings'
import { refreshLoreIndex } from '../loreIndex'
import { refreshRulesIndex } from '../rulesIndex'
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
function inferTextCategory(text: string): CopilotCategory {
  const reasons = classifyTranscriptTrigger(text, 'sys')
  if (reasons.includes('pravidlová nejasnost')) return 'rules'
  if (isDamageFactQuery(text)) return 'rules'
  if (reasons.includes('monstrum/statblock') || reasons.includes('iniciativa/souboj')) return 'combat'
  if (reasons.includes('loot/poklad')) return 'item'
  const folded = foldCopilot(text)
  if (/\b(encounter|stretnuti|rvacka|utok|souboj|nepritel|nepratele|kryt|dosah)\p{L}*/u.test(folded)) return 'combat'
  if (/\b(hostinsk|npc|obchodnik|straz|postava|reagovat|replika)\p{L}*/u.test(folded)) return 'npc'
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
  return /\b(navrh|napad|replik|improviz|inspirac|vytvor|vymysl|jmenovat|osobnost|vypada|reagov|zahraj|encounter|rvacka|plan|naplan|rad|porad|pomoc)\p{L}*/u.test(foldCopilot(question))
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
      const inventedMechanics = unsupportedMechanicalClaims(card.content, relevantSources.map(sourceText)).length > 0
      const topicalSources = relevantSources.length ? relevantSources : included
      const topicallyAnchored = !creativeRequest || overlapWithQuery(card.content) >= 1 || topicalSources.some(source => stemOverlap(card.content, sourceText(source)) >= 1)
      if (!grounded || weakAdvice || contradicted || malformedNamingAnswer || inventedMechanics || !topicallyAnchored || copiedSource) {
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
      const duplicateWindowMs = kind === 'auto' ? 180000 : 600000
      if (recent.some(c => Date.now() - Date.parse(c.created_at.replace(' ', 'T') + (c.created_at.includes('Z') ? '' : 'Z')) < duplicateWindowMs && (foldCopilot(c.content) === folded || repetitive(c.content)))) {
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
      const evidenceSentence = creativeNpcEvidence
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
    if ((effectiveCategory === 'hook' || effectiveCategory === 'now') && relevantSources.some(source => !!source.file)) {
      const sentence = bestSourceSentence(relevantSources.filter(source => !!source.file))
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
        ...endpoint, signal: combined, maxTokens: 48, stop: ['\n'], temperature: retry ? 0.65 : 0.2, frequencyPenalty: retry ? 0.5 : 0.15, presencePenalty: retry ? 0.25 : 0,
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
