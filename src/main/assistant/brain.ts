// AI assistant brain — phase 2: on-demand hint generation.
//
// Key architectural principle (from PLAN-assistant.md): structured game state is
// NEVER inferred from the transcript — it is read from the database as ground truth
// (combat tracker, party HP, canon, hooks). The transcript only carries what the DB
// does not have: what was actually said at the table, improvisation, NPC promises.

import { readFileSync } from 'fs'
import type { BrowserWindow } from 'electron'
import { resolveInWorkspace } from '../campaigns'
import { llmAgentChat } from '../llm'
import { requestAiApproval } from '../aiApproval'
import {
  getActiveCombat,
  getActiveSession,
  getAssistantHint,
  insertAssistantHint,
  insertAssistantUsage,
  listCanon,
  listHooks,
  listPcs,
  listTranscriptSegments
} from '../db'
import type { AssistantHint, AssistantHintKind, ChatMessage } from '../../shared/types'
import { buildHintMessages, HINT_KIND_DEFS, recentTranscriptWindow } from './prompts'
import { emitAssistantHintCreated } from './hintEvents'

type GetWindow = () => BrowserWindow | null

export interface HintResult {
  ok: boolean
  hint?: AssistantHint
  error?: string
  busy?: boolean
}

let generationInFlight = false

export function hintGenerationBusy(): boolean {
  return generationInFlight
}

/** generate one hint of the given kind: assemble DB ground-truth context + transcript,
 * run the agent, persist the result and return it. Never throws. */
export async function generateHint(
  campaignId: string,
  fileRel: string | null,
  kind: AssistantHintKind,
  promptHint: string | undefined,
  getWindow: GetWindow
): Promise<HintResult> {
  if (generationInFlight) {
    return { ok: false, error: 'Jiný hint se právě generuje — počkej na jeho dokončení.', busy: true }
  }
  if (!HINT_KIND_DEFS[kind]) return { ok: false, error: `Neznámý druh hintu: ${kind}` }
  generationInFlight = true
  // busy-state push events keep the panel's „…přemýšlím" indicator correct even when
  // generation was triggered by the global hotkey rather than a panel button. They must
  // fire only here — after the busy guard — otherwise a refused concurrent call would
  // clear the indicator of the generation actually in flight.
  getWindow()?.webContents.send('assistant:hintBusy', true)
  try {
    const segments = recentTranscriptWindow(listTranscriptSegments(campaignId, { limit: 400 }))
    const canon = listCanon(campaignId)
      .filter((f) => f.status === 'confirmed')
      .map((f) => `- ${f.fact}`)
    const pcs = listPcs(campaignId)
    const combat = fileRel ? getActiveCombat(campaignId, fileRel) : null
    const hooks = listHooks(campaignId)
    let docContent = ''
    let docName = ''
    if (fileRel) {
      const abs = resolveInWorkspace(fileRel)
      if (abs) {
        try {
          docContent = readFileSync(abs, 'utf-8')
          docName = fileRel.split('/').pop() ?? fileRel
        } catch {
          /* unreadable doc is not fatal — hint works without it */
        }
      }
    }
    const { system, user } = buildHintMessages({
      kind,
      promptHint,
      docName,
      docContent,
      canonFacts: canon,
      pcs,
      combat,
      hooks,
      transcript: segments
    })
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
    const res = await llmAgentChat(messages, { campaignId, fileRel }, undefined, (request) =>
      requestAiApproval(request, getWindow)
    )
    if (!res.ok) return { ok: false, error: res.error ?? 'LLM generování selhalo' }
    const activeSession = getActiveSession()
    if (activeSession?.campaign === campaignId && res.usage) {
      // audit trail for manual actions — deliberately NOT budget-counted
      // (the budget caps autonomous activity only), but visible in the DB
      insertAssistantUsage({
        session_id: activeSession.id,
        campaign: campaignId,
        kind: 'manual',
        model: res.model,
        prompt_tokens: res.usage.prompt,
        completion_tokens: res.usage.completion
      })
    }
    const id = insertAssistantHint({
      session_id: activeSession?.campaign === campaignId ? activeSession.id : null,
      campaign: campaignId,
      kind,
      prompt_hint: promptHint ?? '',
      content: res.content,
      actions: res.actions ?? []
    })
    const row = getAssistantHint(id)
    const hint: AssistantHint =
      row ??
      ({
        id,
        session_id: activeSession?.campaign === campaignId ? activeSession.id : null,
        campaign: campaignId,
        kind,
        prompt_hint: promptHint ?? '',
        content: res.content,
        actions: JSON.stringify(res.actions ?? []),
        suggestions_json: '[]',
        status: 'new',
        created_at: new Date().toISOString()
      } as AssistantHint)
    // Emit immediately at the insertion point. Besides updating the panel this
    // powers unread badges/toasts even when generation was started by hotkey.
    emitAssistantHintCreated(getWindow, hint)
    return { ok: true, hint }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    generationInFlight = false
    getWindow()?.webContents.send('assistant:hintBusy', false)
  }
}
