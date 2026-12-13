// AI assistant continuous loop — phase 3.
//
// A trigger engine, NOT a nonstop LLM: interval scans run only when new transcript
// arrived (or an event trigger fired), memory updates condense the session every
// ~10 ticks, and a hard per-session token budget caps all autonomous spending.
// Manual quick actions (brain.ts) are exempt from the budget — they are user-initiated.
//
// Long-term memory is written deterministically from the tick's strict-JSON output
// (canon facts as status=proposed, NPC names as entities) — never by letting a cheap
// tick model loose on the write tools. Dedupe happens against existing canon/entities
// via foldText so repeated scans do not spam the review queues.

import type { BrowserWindow } from 'electron'
import {
  addCanon,
  foldText,
  getActiveCombat,
  getActiveSession,
  getAssistantScanState,
  getSessionMemory,
  getSessionUiState,
  insertAssistantHint,
  insertAssistantUsage,
  listCanon,
  listEntities,
  listHooks,
  listPcs,
  listTranscriptSegments,
  listTranscriptSince,
  sumAssistantUsage,
  upsertAssistantScanState,
  upsertEntity,
  upsertSessionMemory
} from '../db'
import { llmChat, type LlmEndpoint, type LlmResult } from '../llm'
import { getSettings } from '../settings'
import {
  buildMemoryMessages,
  buildTickMessages,
  parseTickResponse
} from './prompts'
import { detectEventTriggers, transcriptTriggerReasons } from './triggers'
import { emitAssistantHintCreated } from './hintEvents'
import type { AssistantHint, ChatMessage, ContinuousState, TranscriptSegment } from '../../shared/types'

type GetWindow = () => BrowserWindow | null

interface LoopState {
  campaignId: string
  sessionId: number
  fileRel: string
  /** slow fallback cadence — keeps the old interval behavior as a safety net */
  timer: ReturnType<typeof setInterval> | null
  /** cheap DB watcher (2.5 s); never calls the LLM by itself */
  watcher: ReturnType<typeof setInterval> | null
  /** trailing-debounce timer for meaningful transcript/game events */
  eventScanTimer: ReturnType<typeof setTimeout> | null
  /** first trigger time of the currently debounced batch (caps endless silence waits) */
  eventScanFirstAt: number | null
  /** scan watermark — persisted in assistant_scan_state after each real LLM attempt */
  lastSegmentId: number
  /** watcher watermark — independent, so it can detect segments arriving during a scan */
  lastObservedSegmentId: number
  /** a trigger fired while another scan was busy; run one cheap follow-up scan */
  scanQueued: boolean
  ticks: number
  llmTicks: number
  lastTickAt: string | null
  lastCombatActive: boolean
  lastChecklistJson: string
  budgetExceeded: boolean
  busy: boolean
}

const TRANSCRIPT_WATCH_MS = 2500
const EVENT_SCAN_QUIET_MS = 4000
const EVENT_SCAN_MAX_WAIT_MS = 12000

type ScanCause = 'startup' | 'interval' | 'event' | 'queued'

let loop: LoopState | null = null
let getWindow: GetWindow = () => null

export function initContinuousLoop(resolveWindow: GetWindow): void {
  getWindow = resolveWindow
}

function pushState(): void {
  getWindow()?.webContents.send('assistant:continuous', continuousState())
}

/** build the endpoint override for tick/memory calls — returns undefined when the
 * tick profile should fall back to the main llm settings */
function tickEndpoint(settings: { tickBaseUrl: string; tickApiKey: string }): LlmEndpoint | undefined {
  if (!settings.tickBaseUrl.trim()) return undefined
  return { baseUrl: settings.tickBaseUrl.trim(), apiKey: settings.tickApiKey }
}

export function continuousState(): ContinuousState {
  const settings = getSettings().assistant
  const active = getActiveSession()
  let budgetUsed = 0
  let memoryChars = 0
  let memorySummary = ''
  if (active) {
    const usage = sumAssistantUsage(active.id)
    budgetUsed = usage.prompt + usage.completion
    const mem = getSessionMemory(active.id)
    memoryChars = mem?.summary.length ?? 0
    memorySummary = mem?.summary ?? ''
  }
  let reason = ''
  if (!settings.continuousEnabled) reason = 'kontinuální režim vypnutý v nastavení/panelu'
  else if (!active) reason = 'nezapočatá session — kontinuální režim vyžaduje běžící session timer'
  else if (!loop) reason = 'poslech neběží'
  else if (loop.budgetExceeded) reason = 'vyčerpán token budget pro tuto session'
  return {
    running: loop !== null && !loop.budgetExceeded,
    enabled: settings.continuousEnabled,
    reason,
    ticks: loop?.llmTicks ?? 0,
    budgetUsed,
    budgetCap: settings.tickBudgetTokens,
    lastTickAt: loop?.lastTickAt ?? null,
    memoryChars,
    memorySummary
  }
}

/** start the loop for the active session if enabled. Idempotent. */
export function startContinuousLoop(campaignId: string): void {
  const settings = getSettings().assistant
  if (!settings.continuousEnabled) return
  const active = getActiveSession()
  if (!active || active.campaign !== campaignId) return
  if (loop) {
    // already running — restart only when the session identity changed
    if (loop.sessionId === active.id) return
    stopContinuousLoop()
  }
  const segments = listTranscriptSegments(campaignId, { sessionId: active.id, limit: 1 })
  const newestExistingId = segments.length ? segments[segments.length - 1].id : 0
  // First start in a session: do not scan the pre-listening backlog. Later starts
  // (renderer reload, app restart, sidecar restart) resume from the persisted scan
  // watermark so segments written shortly before shutdown are not skipped.
  const persisted = getAssistantScanState(active.id)
  const scanWatermark = persisted
    ? Math.min(persisted.last_segment_id, newestExistingId)
    : newestExistingId
  if (!persisted) {
    try {
      upsertAssistantScanState({
        session_id: active.id,
        campaign: campaignId,
        last_segment_id: scanWatermark
      })
    } catch (err) {
      console.error('[assistant] scan watermark init failed', err)
    }
  }
  const state: LoopState = {
    campaignId,
    sessionId: active.id,
    fileRel: active.file_rel,
    timer: null,
    watcher: null,
    eventScanTimer: null,
    eventScanFirstAt: null,
    lastSegmentId: scanWatermark,
    // The watcher observes only segments written after this process started. The
    // scan watermark remains older on purpose: the startup/interval scan will
    // consume the shutdown gap without reclassifying hours-old speech as "live".
    lastObservedSegmentId: newestExistingId,
    scanQueued: false,
    ticks: 0,
    llmTicks: 0,
    lastTickAt: null,
    lastCombatActive: getActiveCombat(campaignId, active.file_rel)?.status === 'active',
    lastChecklistJson: getSessionUiState(campaignId, active.file_rel)?.checklistJson ?? '',
    budgetExceeded: false,
    busy: false
  }
  loop = state
  state.timer = setInterval(() => void runTick('interval'), settings.tickIntervalSec * 1000)
  state.watcher = setInterval(() => watchForEventTriggers(state), TRANSCRIPT_WATCH_MS)
  // first watcher pass quickly, then the original slower startup scan as a fallback
  setTimeout(() => {
    if (loop === state) watchForEventTriggers(state)
  }, 1000)
  setTimeout(() => {
    if (loop === state) void runTick('startup')
  }, 8000)
  pushState()
}

export function stopContinuousLoop(): void {
  if (loop?.timer) clearInterval(loop.timer)
  if (loop?.watcher) clearInterval(loop.watcher)
  if (loop?.eventScanTimer) clearTimeout(loop.eventScanTimer)
  loop = null
  pushState()
}

/** reconcile loop state with reality — call after settings saves, session
 * start/end and app start. The loop lives whenever continuous mode is enabled
 * AND a session is active; with no fresh transcript the scans cost nothing
 * (they return before any LLM call), so listening state is irrelevant here. */
export function reconcileContinuousLoop(): void {
  const settings = getSettings().assistant
  const active = getActiveSession()
  if (!settings.continuousEnabled || !active) {
    if (loop) stopContinuousLoop()
    return
  }
  if (!loop) startContinuousLoop(active.campaign)
  else if (loop.sessionId !== active.id) {
    stopContinuousLoop()
    startContinuousLoop(active.campaign)
  }
}

/** trailing debounce with a max wait: the scan should usually happen after a few
 * seconds of silence, but continuous table chatter must not postpone it forever. */
function scheduleEventScan(state: LoopState): void {
  if (loop !== state || state.budgetExceeded) return
  const now = Date.now()
  if (state.eventScanFirstAt === null) state.eventScanFirstAt = now
  if (state.eventScanTimer) clearTimeout(state.eventScanTimer)
  const elapsed = now - state.eventScanFirstAt
  const maxWaitRemaining = Math.max(0, EVENT_SCAN_MAX_WAIT_MS - elapsed)
  const delay = Math.min(EVENT_SCAN_QUIET_MS, maxWaitRemaining)
  state.eventScanTimer = setTimeout(() => {
    if (loop !== state) return
    state.eventScanTimer = null
    state.eventScanFirstAt = null
    void runTick('event')
  }, delay)
}

/** cheap watcher tick: reads only SQLite state, never the LLM. It notices newly
 * completed transcript segments and diffs combat/checklist state. Meaningful
 * transcript triggers come from the deterministic pure classifier. */
function watchForEventTriggers(state: LoopState): void {
  if (loop !== state || state.budgetExceeded) return
  try {
    let schedule = false

    // Do not reclassify rows already handed to a scan attempt. During an in-flight
    // scan lastSegmentId still points at the old watermark, so genuinely new rows
    // remain visible here and queue a follow-up scan as intended.
    const observeSince = Math.max(state.lastObservedSegmentId, state.lastSegmentId)
    const observed = listTranscriptSince(state.sessionId, observeSince, 100)
    if (observed.length) {
      const newestObserved = observed[observed.length - 1].id
      state.lastObservedSegmentId = Math.max(state.lastObservedSegmentId, newestObserved)
      if (transcriptTriggerReasons(observed).length) schedule = true
      // Any continued speech extends the quiet window of an already scheduled scan.
      else if (state.eventScanTimer) schedule = true
    }

    const combatActive = getActiveCombat(state.campaignId, state.fileRel)?.status === 'active'
    const checklistJson = getSessionUiState(state.campaignId, state.fileRel)?.checklistJson ?? ''
    if (combatActive !== state.lastCombatActive || checklistJson !== state.lastChecklistJson) {
      schedule = true
    }

    if (schedule) scheduleEventScan(state)
  } catch (err) {
    console.error('[assistant] event watcher failed', err)
  }
}

/** Advance the scan watermark only after the LLM scan was actually attempted
 * (success or failure). Persisting it is restart/resync insurance; failure to
 * persist must not break the live in-memory loop. */
function advanceScanWatermark(state: LoopState, newestId: number): void {
  if (newestId <= state.lastSegmentId) return
  state.lastSegmentId = newestId
  state.lastObservedSegmentId = Math.max(state.lastObservedSegmentId, newestId)
  try {
    upsertAssistantScanState({
      session_id: state.sessionId,
      campaign: state.campaignId,
      last_segment_id: newestId
    })
  } catch (err) {
    console.error('[assistant] scan watermark persist failed', err)
  }
}

async function runTick(cause: ScanCause = 'interval'): Promise<void> {
  const state = loop
  if (!state) return
  if (state.busy) {
    // Never silently drop an event-triggered scan. The follow-up is cheap when
    // the in-flight scan already consumed everything (it returns before the LLM).
    state.scanQueued = true
    return
  }
  state.busy = true
  try {
    state.ticks++
    const settings = getSettings().assistant

    // 1) gather new transcript since last scan
    const newSegments = listTranscriptSince(state.sessionId, state.lastSegmentId, 200)
    const newestId = newSegments.length ? newSegments[newSegments.length - 1].id : state.lastSegmentId

    // 2) event triggers — cheap state diffing, no LLM involved
    const combat = getActiveCombat(state.campaignId, state.fileRel)
    const combatActive = combat?.status === 'active'
    const checklistJson =
      getSessionUiState(state.campaignId, state.fileRel)?.checklistJson ?? ''
    const trigger = detectEventTriggers({
      newSegments,
      combatActive,
      lastCombatActive: state.lastCombatActive,
      checklistJson,
      lastChecklistJson: state.lastChecklistJson
    })
    state.lastCombatActive = combatActive
    state.lastChecklistJson = checklistJson

    // 3) decide whether the scan is worth an LLM call at all
    if (!newSegments.length && !trigger.fired) return

    // 4) hard budget cap — autonomous spending stops dead here. If the DM later
    // raises the cap in settings, the same loop must be allowed to recover.
    const usage = sumAssistantUsage(state.sessionId)
    if (state.budgetExceeded && usage.prompt + usage.completion < settings.tickBudgetTokens) {
      state.budgetExceeded = false
      pushState()
    }
    if (usage.prompt + usage.completion >= settings.tickBudgetTokens) {
      if (!state.budgetExceeded) {
        state.budgetExceeded = true
        pushState()
      }
      return
    }

    // 5) assemble context — rolling memory + ground truth + the complete batch
    // of transcript segments since the persisted scan watermark (not just the
    // newest sentence that happened to fire the watcher)
    const scanCause =
      cause === 'event'
        ? 'rychlý scan po transcript/herním triggeru'
        : cause === 'startup'
          ? 'startovní scan kontinuálního režimu'
          : cause === 'queued'
            ? 'odložený scan po dokončení předchozího'
            : 'intervalový scan'
    const memory = getSessionMemory(state.sessionId)
    const canon = listCanon(state.campaignId)
      .filter((f) => f.status === 'confirmed')
      .map((f) => `- ${f.fact}`)
    const triggerLabel = trigger.fired ? trigger.reasons.join(', ') : scanCause
    const { system, user } = buildTickMessages({
      memory: memory?.summary ?? '',
      newTranscript: newSegments,
      trigger: triggerLabel,
      canonFacts: canon,
      pcs: listPcs(state.campaignId),
      combat,
      hooks: listHooks(state.campaignId),
      experimentActions: settings.experimentActions
    })
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
    const model = settings.tickModel || undefined
    const endpoint = tickEndpoint(settings)
    let res: LlmResult
    try {
      res = await llmChat(messages, model, endpoint)
    } catch (err) {
      // llmChat normally converts errors into LlmResult; this is only a defensive
      // boundary. Even a rejected promise means the scan was really attempted —
      // advancing the watermark prevents a hot retry loop that would burn tokens.
      res = {
        ok: false,
        content: '',
        model: model ?? getSettings().llm.model,
        error: err instanceof Error ? err.message : String(err)
      }
    }
    // Watermark advance is deliberately tied to the completed attempt, not to the
    // watcher and not to mere prompt assembly. Transcript arriving during the LLM
    // call stays above the watermark and is picked by the queued/next scan.
    advanceScanWatermark(state, newestId)
    state.llmTicks++
    state.lastTickAt = new Date().toISOString()
    if (!res.ok) {
      console.error('[assistant] tick LLM failed:', res.error)
      pushState()
      return
    }
    insertAssistantUsage({
      session_id: state.sessionId,
      campaign: state.campaignId,
      kind: 'tick',
      model: res.model,
      prompt_tokens: res.usage?.prompt ?? 0,
      completion_tokens: res.usage?.completion ?? 0
    })

    // 6) parse strict JSON — unparseable output is dropped, never shown raw
    const parsed = parseTickResponse(res.content)
    if (!parsed) {
      console.error('[assistant] tick returned non-JSON, dropping:', res.content.slice(0, 200))
      pushState()
      return
    }

    // 7) hints → assistant_hint rows + push events (same pipeline as manual hints)
    // The parser accepts the schema whenever a model emits it, but the settings
    // gate is authoritative: with the experiment off even spontaneous/prose-injected
    // suggestions are stripped before persistence and rendering.
    if (!settings.experimentActions) {
      for (const h of parsed.hints) h.suggestions = []
    }
    for (const h of parsed.hints) {
      const id = insertAssistantHint({
        session_id: state.sessionId,
        campaign: state.campaignId,
        kind: h.kind === 'auto' ? 'auto' : h.kind,
        prompt_hint: `auto: ${triggerLabel}`,
        content: h.content,
        actions: [],
        suggestions: h.suggestions
      })
      const hint: AssistantHint = {
        id,
        session_id: state.sessionId,
        campaign: state.campaignId,
        kind: h.kind,
        prompt_hint: '',
        content: h.content,
        actions: '[]',
        suggestions_json: JSON.stringify(h.suggestions),
        status: 'new',
        created_at: new Date().toISOString()
      }
      emitAssistantHintCreated(getWindow, hint)
    }

    // 8) long-term memory proposals — deterministic writes with fold-text dedupe.
    // Canon lands as status=proposed: the existing review flow stays in charge.
    if (parsed.canonFacts.length) {
      const existing = new Set(
        listCanon(state.campaignId).map((f) => foldText(f.fact))
      )
      for (const fact of parsed.canonFacts) {
        const folded = foldText(fact)
        if (existing.has(folded)) continue
        // near-dup guard: skip when an existing fact contains the proposal verbatim
        if ([...existing].some((e) => e.includes(folded) || folded.includes(e))) continue
        addCanon({
          campaign: state.campaignId,
          session: state.fileRel,
          fact,
          status: 'proposed',
          source: 'assistant',
          source_ref: `session ${state.sessionId}`,
          pc: ''
        })
        existing.add(folded)
      }
    }
    if (parsed.npcs.length) {
      const entities = listEntities(state.campaignId)
      const knownNames = new Set<string>()
      for (const e of entities) {
        knownNames.add(foldText(e.name))
        for (const a of e.aliases ?? []) knownNames.add(foldText(a))
      }
      for (const npc of parsed.npcs) {
        if (knownNames.has(foldText(npc.name))) continue
        upsertEntity({
          campaign: state.campaignId,
          type: 'npc',
          name: npc.name,
          role: npc.role,
          status: 'návrh asistenta',
          notes: `Zachyceno asistentem v session ${state.sessionId} — ověř přepis jména.`
        })
        knownNames.add(foldText(npc.name))
      }
    }

    // 9) rolling memory condensation — every ~10th LLM tick (configurable),
    // when new material exists
    if (state.llmTicks % Math.max(1, settings.memoryTickInterval) === 0) {
      void updateRollingMemory(state, model, endpoint)
    }
    pushState()
  } catch (err) {
    console.error('[assistant] tick failed', err)
  } finally {
    state.busy = false
    if (loop === state && state.scanQueued) {
      state.scanQueued = false
      setTimeout(() => {
        if (loop === state) void runTick('queued')
      }, 350)
    }
  }
}

async function updateRollingMemory(state: LoopState, model?: string, endpoint?: LlmEndpoint): Promise<void> {
  try {
    const memory = getSessionMemory(state.sessionId)
    const watermark = memory?.last_segment_id ?? 0
    const newSegments = listTranscriptSince(state.sessionId, watermark, 400)
    if (newSegments.length < 5) return // not enough new material to bother
    const { system, user } = buildMemoryMessages({
      previousSummary: memory?.summary ?? '',
      newTranscript: newSegments
    })
    const res = await llmChat(
      [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      model,
      endpoint
    )
    if (!res.ok || !res.content.trim()) return
    const newestId = newSegments[newSegments.length - 1].id
    upsertSessionMemory({
      session_id: state.sessionId,
      campaign: state.campaignId,
      summary: res.content.trim(),
      last_segment_id: newestId
    })
    insertAssistantUsage({
      session_id: state.sessionId,
      campaign: state.campaignId,
      kind: 'memory',
      model: res.model,
      prompt_tokens: res.usage?.prompt ?? 0,
      completion_tokens: res.usage?.completion ?? 0
    })
    // the memory updater runs fire-and-forget from a tick; without this push the
    // expandable memory block in the panel would lag one scan behind
    pushState()
  } catch (err) {
    console.error('[assistant] memory update failed', err)
  }
}
