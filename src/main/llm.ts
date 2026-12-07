import type { AiWritePreview, ChatMessage, ToolCall } from '../shared/types'
import { getSettings } from './settings'
import { getDb } from './db'
import { execTool, TOOLS, type AgentCtx } from './llmTools'
import type { AiApprovalFn } from './aiSafety'

export interface LlmResult {
  ok: boolean
  content: string
  model: string
  error?: string
  /** human-readable log of executed tool actions (agent mode) */
  actions?: string[]
  /** diffs computed by dry-run document writes, for direct chat display */
  previews?: AiWritePreview[]
}

interface RawResponse {
  ok: boolean
  model: string
  message?: ChatMessage & { tool_calls?: ToolCall[] }
  error?: string
}

function logLlm(kind: string, model: string, prompt: string, response: string): void {
  try {
    getDb()
      .prepare('INSERT INTO llm_log (kind, model, prompt, response) VALUES (?, ?, ?, ?)')
      .run(kind, model, prompt, response)
  } catch {
    /* logging is best-effort */
  }
}

/**
 * OpenAI-compatible chat completions proxy.
 * Works against api.openai.com, opencode /inference, OpenRouter, LM Studio, …
 * — anything that speaks POST {baseUrl}/chat/completions.
 */
async function rawChat(messages: ChatMessage[], model: string, withTools: boolean): Promise<RawResponse> {
  const { baseUrl, apiKey } = getSettings().llm
  if (!apiKey) {
    return { ok: false, model, error: 'Chybí API klíč — nastav ho v Nastavení.' }
  }
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        ...(withTools ? { tools: TOOLS, tool_choice: 'auto' } : {})
      })
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { ok: false, model, error: `HTTP ${res.status}: ${body.slice(0, 300)}` }
    }
    const data = (await res.json()) as {
      choices?: { message?: ChatMessage & { tool_calls?: ToolCall[] } }[]
    }
    return { ok: true, model, message: data.choices?.[0]?.message }
  } catch (err) {
    return { ok: false, model, error: String(err) }
  }
}

/** Plain chat without tools. */
export async function llmChat(messages: ChatMessage[], model?: string): Promise<LlmResult> {
  const useModel = model || getSettings().llm.model
  const res = await rawChat(messages, useModel, false)
  const content = res.message?.content ?? ''
  if (res.ok) logLlm('chat', useModel, JSON.stringify(messages), content)
  return res.ok
    ? { ok: true, content, model: useModel }
    : { ok: false, content: '', model: useModel, error: res.error }
}

const MAX_LOOPS = 6

/**
 * Agent chat — the model may call tools (document edits, monster import,
 * canon/hook writes, lore search, dice). Tool calls run server-side in a
 * loop; result = final text + `actions` log lines for the UI.
 */
export async function llmAgentChat(
  messages: ChatMessage[],
  ctx: AgentCtx,
  model?: string,
  approveWrite?: AiApprovalFn
): Promise<LlmResult> {
  const useModel = model || getSettings().llm.model
  const actions: string[] = []
  const writePreviews: AiWritePreview[] = []
  const msgs: ChatMessage[] = [...messages]
  const runCtx: AgentCtx = { ...ctx, approveWrite, writePreviews }

  for (let i = 0; i < MAX_LOOPS; i++) {
    const res = await rawChat(msgs, useModel, true)
    if (!res.ok || !res.message) {
      // graceful fallback when the provider/model rejects tools entirely
      if (i === 0) {
        const plain = await rawChat(msgs, useModel, false)
        if (plain.ok) {
          const content = plain.message?.content ?? ''
          logLlm('chat', useModel, JSON.stringify(messages), content)
          return { ok: true, content, model: useModel }
        }
      }
      return {
        ok: false,
        content: '',
        model: useModel,
        error: res.error ?? 'prázdná odpověď',
        actions,
        previews: writePreviews
      }
    }
    const msg = res.message
    // echo back only protocol fields — providers may reject extra keys
    // (refusal, annotations…) the API returns alongside content/tool_calls
    msgs.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls })
    const calls = msg.tool_calls ?? []
    if (calls.length === 0) {
      const content = msg.content ?? ''
      logLlm('agent', useModel, JSON.stringify(msgs), content)
      return { ok: true, content, model: useModel, actions, previews: writePreviews }
    }
    for (const call of calls) {
      let result: string
      try {
        const args = JSON.parse(call.function.arguments || '{}')
        result = await execTool(call.function.name, args, runCtx, actions)
      } catch (err) {
        result = `Chyba nástroje: ${err}`
      }
      msgs.push({ role: 'tool', tool_call_id: call.id, content: result })
    }
  }
  const content = '⚠ Agent se zacyklil v nástrojích (max iterací).'
  logLlm('agent', useModel, JSON.stringify(msgs), content)
  return { ok: true, content, model: useModel, actions, previews: writePreviews }
}
