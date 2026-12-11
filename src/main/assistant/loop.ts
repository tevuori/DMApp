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
  upsertEntity,
  upsertSessionMemory
} from '../db'
import { llmChat, type LlmEndpoint } from '../llm'
import { getSettings } from '../settings'
import {
  buildMemoryMessages,
  buildTickMessages,
  detectEventTriggers,
  parseTickResponse
} from './prompts'
import type { AssistantHint, ChatMessage, ContinuousState, TranscriptSegment } from '../../shared/types'

type GetWindow = () => BrowserWindow | null

interface LoopState {
  campaignId: string
  sessionId: number
  fileRel: string
  timer: ReturnType<typeof setInterval> | null
  lastSegmentId: number
  ticks: number
  llmTicks: number
  lastTickAt: string | null
  lastCombatActive: boolean
  lastChecklistJson: string
  budgetExceeded: boolean
  busy: boolean
}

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
  loop = {
    campaignId,
    sessionId: active.id,
    fileRel: active.file_rel,
    timer: null,
    // start watermark at the newest existing segment — backlog from before the loop
    // started is the memory updater's job, not the scan's
    lastSegmentId: segments.length ? segments[segments.length - 1].id : 0,
    ticks: 0,
    llmTicks: 0,
    lastTickAt: null,
    lastCombatActive: getActiveCombat(campaignId, active.file_rel)?.status === 'active',
    lastChecklistJson: getSessionUiState(campaignId, active.file_rel)?.checklistJson ?? '',
    budgetExceeded: false,
    busy: false
  }
  loop.timer = setInterval(() => void runTick(), settings.tickIntervalSec * 1000)
  // first scan quickly — the DM just started listening, early value matters
  setTimeout(() => void runTick(), 8000)
  pushState()
}

export function stopContinuousLoop(): void {
  if (loop?.timer) clearInterval(loop.timer)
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

async function runTick(): Promise<void> {
  const state = loop
  if (!state || state.busy) return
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

    // 4) hard budget cap — autonomous spending stops dead here
    const usage = sumAssistantUsage(state.sessionId)
    if (usage.prompt + usage.completion >= settings.tickBudgetTokens) {
      if (!state.budgetExceeded) {
        state.budgetExceeded = true
        pushState()
      }
      return
    }

    state.lastSegmentId = newestId

    // 5) assemble context — rolling memory + ground truth + new transcript
    const memory = getSessionMemory(state.sessionId)
    const canon = listCanon(state.campaignId)
      .filter((f) => f.status === 'confirmed')
      .map((f) => `- ${f.fact}`)
    const { system, user } = buildTickMessages({
      memory: memory?.summary ?? '',
      newTranscript: newSegments,
      trigger: trigger.fired ? trigger.reasons.join(', ') : 'intervalový scan',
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
    const res = await llmChat(messages, model, endpoint)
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
    for (const h of parsed.hints) {
      const id = insertAssistantHint({
        session_id: state.sessionId,
        campaign: state.campaignId,
        kind: h.kind === 'auto' ? 'auto' : h.kind,
        prompt_hint: `auto: ${trigger.fired ? trigger.reasons.join(', ') : 'interval'}`,
        content: h.content,
        actions: []
      })
      const hint: AssistantHint = {
        id,
        session_id: state.sessionId,
        campaign: state.campaignId,
        kind: h.kind,
        prompt_hint: '',
        content: h.content,
        actions: '[]',
        status: 'new',
        created_at: new Date().toISOString()
      }
      getWindow()?.webContents.send('assistant:hintNew', hint)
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
  } catch (err) {
    console.error('[assistant] memory update failed', err)
  }
}
