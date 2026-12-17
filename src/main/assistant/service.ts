import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import {
  addCanon, foldText, getActiveSession, getAssistantHint, getAssistantScanState, getDb, getSessionMemory,
  insertAssistantHint, insertAssistantUsage, listAssistantHints, listCanon, listEntities, listTranscriptSegments,
  listTranscriptSince, setCopilotMetadata, sumAssistantUsage, upsertAssistantScanState, upsertEntity, upsertSessionMemory
} from '../db'
import { getSettings } from '../settings'
import { refreshLoreIndex } from '../loreIndex'
import { refreshRulesIndex } from '../rulesIndex'
import { cardDraft, cardMeta, extractRuleSentence, foldCopilot, hasTerminalPunctuation, parseCard, wordStems, type CopilotCategory, type CopilotMetric, type CopilotSnapshot } from '../../shared/copilot'
import type { AssistantHint, AssistantHintKind, ContinuousState, TranscriptSegment } from '../../shared/types'
import { buildCopilotContext, inferAutoQuestion, retrievalQueries } from './context'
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
  const text = foldCopilot(segment.text)
  const direct = /\b(asistente|kopilote|porad mi|potrebuju poradit)\b/.test(text)
  const reasons = classifyTranscriptTrigger(segment.text, state.profile === 'table' ? 'sys' : segment.source)
  const scene = /\b(vstupujeme|vstoupili|prichazime|dorazili|oteviram dvere|otevirame dvere|prohledavam mistnost|prohledavame mistnost|utocim|zautocim|sesilam|utikam|unika)\b/u.test(text)
  if (direct && (state.phase === 'memory' || activeGenerationKind === 'auto')) controller?.abort(new Error('Přednost dostala otázka u stolu.'))
  if (direct || reasons.length || scene) queue(direct)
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
  if (reasons.includes('monstrum/statblock') || reasons.includes('iniciativa/souboj')) return 'combat'
  if (reasons.includes('loot/poklad')) return 'item'
  const folded = foldCopilot(text)
  if (/\b(utok|souboj|nepritel|nepratele|kryt|dosah)\p{L}*/u.test(folded)) return 'combat'
  if (/\b(hostinsk|npc|obchodnik|straz|postava|reagovat|replika)\p{L}*/u.test(folded)) return 'npc'
  if (/\b(slib|ukol|hook|tajemstvi|stopa)\p{L}*/u.test(folded)) return 'hook'
  if (/\b(predmet|prsten|mec|lektvar|truhl|korist|loot)\p{L}*/u.test(folded)) return 'item'
  return 'now'
}
function inferAutoCategory(segments: TranscriptSegment[]): CopilotCategory {
  return inferTextCategory(segments.slice(-2).map(segment => segment.text).join(' '))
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
    const category = inferAutoCategory(segments)
    await generate('auto', inferAutoQuestion(segments, category), category, signal, identity)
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
    const ruleQuery = `${question} ${retrievalQueries(question).join(' ')}`
    const stemOverlap = (a: string, b: string): number => {
      const left = wordStems(a)
      const right = wordStems(b)
      return [...left].filter(stem => right.has(stem)).length
    }
    const relevantSources = included.filter(source => stemOverlap(`${source.heading ?? ''} ${source.text}`, ruleQuery) >= 2)
    const bestSourceSentence = (sources: CopilotSnapshot['references']): string | null => sources
      .map(source => ({ sentence: extractRuleSentence(source.text, ruleQuery), source }))
      .filter((item): item is { sentence: string; source: CopilotSnapshot['references'][number] } => !!item.sentence)
      .sort((a, b) => stemOverlap(b.sentence, ruleQuery) - stemOverlap(a.sentence, ruleQuery) || a.sentence.length - b.sentence.length)[0]?.sentence ?? null
    const npcNameFor = (sources: CopilotSnapshot['references']): string | null => effectiveCategory === 'npc'
      ? [...question.matchAll(/\b[\p{Lu}][\p{Ll}]{2,}\b/gu)].map(match => match[0])
        .filter(candidate => !new Set(['Asistente','Hodnoť','Pokud','Odpověz','Navrhni','Úryvek','Kopilote','NPC']).has(candidate) && sources.some(source => foldCopilot(source.text).includes(foldCopilot(candidate))))
        .at(-1) ?? null
      : null
    const bestNpcSentence = (sources: CopilotSnapshot['references'], npcName: string | null): string | null => {
      const needed = wordStems(ruleQuery)
      for (const stem of wordStems(npcName ?? '')) needed.delete(stem)
      const pieces = sources.flatMap(source => source.text.split(/\n+|(?<=[.!?])\s+/u).map((piece, index) => ({ piece: piece.replace(/^[\s>*\-•]+/u, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim(), index })))
      const best = pieces.filter(item => item.piece && item.piece.length <= 240 && hasTerminalPunctuation(item.piece))
        .map(item => ({ ...item, overlap: [...needed].filter(stem => wordStems(item.piece).has(stem)).length }))
        .sort((a, b) => b.overlap - a.overlap || a.index - b.index)[0]
      return best?.overlap ? best.piece : null
    }
    metric.retrievalMs = performance.now() - started
    metric.inputChars = JSON.stringify(messages).length
    if (identity !== generation || combined.aborted) return
    state.phase = 'generating'
    state.references = included
    push()
    const accept = (line: string): void => {
      if (published >= 2 || identity !== generation || combined.aborted) return
      const card = parseCard(line, included, effectiveCategory, question)
      if (!card) return
      const folded = foldCopilot(card.content)
      const grounded = card.evidence === 'source' || !relevantSources.length || relevantSources.some(source => stemOverlap(card.content, source.text) >= 2)
      const weakAdvice = /\b(?:zkus|zkuste|zkusit|dej|navrhni)\s+neco\b/.test(folded)
      const contradicted = relevantSources.some(source => stemOverlap(card.content, source.text) >= 2 && /\b(?:ztratil|ztratila|chybi|nema|nemam)\b/.test(foldCopilot(source.text)) && /\b(?:mam|mame|drzim|vlastnim)\b/.test(folded))
      if (!grounded || weakAdvice || contradicted) return
      validCards++
      state.draft = null
      const recent = listAssistantHints(campaign, { limit: 30, includeDismissed: true })
      const stems = wordStems(card.content)
      const repetitive = (content: string): boolean => {
        const other = wordStems(content)
        const overlap = [...stems].filter(stem => other.has(stem)).length
        return stems.size >= 4 && other.size >= 4 && overlap / Math.min(stems.size, other.size) >= 0.65
      }
      if (kind === 'auto' && recent.some(c => Date.now() - Date.parse(c.created_at.replace(' ', 'T') + (c.created_at.includes('Z') ? '' : 'Z')) < 180000 && (foldCopilot(c.content) === folded || foldCopilot(c.content).includes(folded) || folded.includes(foldCopilot(c.content)) || repetitive(c.content)))) return
      const id = insertAssistantHint({ campaign, session_id: sessionId, kind: kind === 'auto' ? 'auto' : 'custom', content: card.content, prompt_hint: question })
      setCopilotMetadata(id, { category: card.category, evidence: card.evidence, sources: card.sources, requestId, expiresAt: Date.now() + (kind === 'auto' ? 180000 : 3600000) })
      const hint = getAssistantHint(id)!
      state.cards = [...state.cards, hint].slice(-100)
      published++
      if (metric.firstCardMs === null) metric.firstCardMs = performance.now() - started
      broadcastAssistant('assistant:hintNew', hint)
      broadcastAssistant('assistant:hint-created', assistantHintCreatedPayload(hint))
      push()
    }
    if (effectiveCategory === 'rules' || effectiveCategory === 'combat' || effectiveCategory === 'item' || (effectiveCategory === 'npc' && (kind === 'manual' || /\b(asistente|kopilote)\b|[?]/.test(question)))) {
      const deterministicSources = effectiveCategory === 'npc'
        ? relevantSources.filter(source => !!source.file)
        : relevantSources.filter(source => effectiveCategory === 'item' ? !!source.file : source.ruleLike)
      const npcName = npcNameFor(deterministicSources)
      const directRule = effectiveCategory === 'npc' ? bestNpcSentence(deterministicSources, npcName) : bestSourceSentence(deterministicSources)
      if (directRule) {
        let deterministic = directRule
        if (effectiveCategory === 'npc' && npcName && !foldCopilot(directRule).includes(foldCopilot(npcName))) {
          deterministic = `${npcName} zaváhá; ${directRule.charAt(0).toLocaleLowerCase('cs-CZ')}${directRule.slice(1)}`
        }
        metric.firstTextMs = performance.now() - started
        metric.outputChars = deterministic.length
        metric.outputPreview = deterministic
        metric.estimatedUsage = false
        accept(deterministic)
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
    const result = await streamCompletion(messages, {
      ...endpoint, signal: combined, maxTokens: 64, stop: ['\n'],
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
      } })
    const finalPartial = result.completionTokens < 64 && partial.trim().length >= 4 && !hasTerminalPunctuation(partial) ? `${partial.trimEnd()}.` : partial
    accept(finalPartial)
    if (!validCards && kind === 'manual') {
      const sentence = bestSourceSentence(relevantSources.filter(source => !!source.file))
      if (sentence) {
        const lower = sentence.charAt(0).toLocaleLowerCase('cs-CZ') + sentence.slice(1)
        accept(effectiveCategory === 'hook' ? `Naváž na otevřenou stopu: ${lower}` : sentence)
      }
    }
    metric.outputChars = result.content.length
    metric.outputPreview = result.content.slice(0, 180)
    metric.promptTokens = result.promptTokens
    metric.completionTokens = result.completionTokens
    metric.estimatedUsage = result.estimatedUsage
    if (identity !== generation || combined.aborted) return
    if (kind === 'manual' && !validCards) throw new Error('Model nedodal použitelnou krátkou odpověď. Zkus krátký přímý dotaz.')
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
