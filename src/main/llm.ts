import type { AiWritePreview, ChatMessage, ToolCall } from '../shared/types'
import { getSettings } from './settings'
import { getDb } from './db'
import { execTool, TOOLS, type AgentCtx } from './llmTools'
import type { AiApprovalFn } from './aiSafety'
import { redactDiscordWebhookUrls, sanitizeMessagesForLlm } from '../shared/discordWebhook'

export interface TokenUsage {
  prompt: number
  completion: number
}

export interface LlmResult {
  ok: boolean
  content: string
  model: string
  error?: string
  /** human-readable log of executed tool actions (agent mode) */
  actions?: string[]
  /** diffs computed by dry-run document writes, for direct chat display */
  previews?: AiWritePreview[]
  /** summed token usage across all roundtrips of this call (when the API reports it) */
  usage?: TokenUsage
}

export interface LlmEndpoint {
  baseUrl: string
  /** may be empty for local servers — then no Authorization header is sent */
  apiKey: string
}

interface RawResponse {
  ok: boolean
  model: string
  message?: ChatMessage & { tool_calls?: ToolCall[] }
  error?: string
  usage?: TokenUsage
}

function parseUsage(data: unknown): TokenUsage | undefined {
  const u = (data as { usage?: { prompt_tokens?: number; completion_tokens?: number } })?.usage
  if (!u || typeof u.prompt_tokens !== 'number') return undefined
  return { prompt: u.prompt_tokens, completion: u.completion_tokens ?? 0 }
}

function logLlm(kind: string, model: string, prompt: string, response: string): void {
  try {
    getDb()
      .prepare('INSERT INTO llm_log (kind, model, prompt, response) VALUES (?, ?, ?, ?)')
      .run(kind, model, redactDiscordWebhookUrls(prompt), redactDiscordWebhookUrls(response))
  } catch {
    /* logging is best-effort */
  }
}

/**
 * OpenAI-compatible chat completions proxy.
 * Works against api.openai.com, opencode /inference, OpenRouter, LM Studio, …
 * — anything that speaks POST {baseUrl}/chat/completions.
 */
async function rawChat(
  messages: ChatMessage[],
  model: string,
  withTools: boolean,
  endpoint?: LlmEndpoint
): Promise<RawResponse> {
  const fallback = getSettings().llm
  const baseUrl = endpoint?.baseUrl || fallback.baseUrl
  const apiKey = endpoint ? endpoint.apiKey : fallback.apiKey
  if (!endpoint && !apiKey) {
    return { ok: false, model, error: 'Chybí API klíč — nastav ho v Nastavení.' }
  }
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        model,
        messages: sanitizeMessagesForLlm(messages),
        ...(model === 'gpt-6-luna' ? { reasoning_effort: 'none' } : {}),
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
    return { ok: true, model, message: data.choices?.[0]?.message, usage: parseUsage(data) }
  } catch (err) {
    return { ok: false, model, error: String(err) }
  }
}


/** Streaming OpenAI-compatible chat call. Emits content deltas as they arrive;
 * tool-call deltas are accumulated locally so agent loops still work. */
async function rawChatStream(
  messages: ChatMessage[],
  model: string,
  withTools: boolean,
  onToken: (token: string) => void
): Promise<RawResponse> {
  const { baseUrl, apiKey } = getSettings().llm
  if (!apiKey) return { ok: false, model, error: 'Chybí API klíč — nastav ho v Nastavení.' }
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: sanitizeMessagesForLlm(messages), stream: true, ...(model === 'gpt-6-luna' ? { reasoning_effort: 'none' } : {}), ...(withTools ? { tools: TOOLS, tool_choice: 'auto' } : {}) })
    })
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '')
      return { ok: false, model, error: `HTTP ${res.status}: ${body.slice(0, 300)}` }
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    const toolParts = new Map<number, { id: string; name: string; arguments: string }>()
    const flushLine = (line: string): void => {
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') return
      try {
        const chunk = JSON.parse(payload) as {
          choices?: { delta?: { content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[]
        }
        const delta = chunk.choices?.[0]?.delta
        if (!delta) return
        if (delta.content) {
          content += delta.content
          onToken(delta.content)
        }
        for (const part of delta.tool_calls ?? []) {
          const idx = part.index ?? 0
          const cur = toolParts.get(idx) ?? { id: '', name: '', arguments: '' }
          if (part.id) cur.id = part.id
          if (part.function?.name) cur.name += part.function.name
          if (part.function?.arguments) cur.arguments += part.function.arguments
          toolParts.set(idx, cur)
        }
      } catch { /* partial SSE chunks are handled by buffering complete lines */ }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) flushLine(line)
    }
    buffer += decoder.decode()
    for (const line of buffer.split(/\r?\n/)) flushLine(line)
    const toolCalls = [...toolParts.entries()].sort((a,b)=>a[0]-b[0]).map(([idx,p])=>({
      id: p.id || `call_${idx}`, type: 'function' as const, function: { name: p.name, arguments: p.arguments }
    })).filter((c)=>c.function.name)
    return { ok: true, model, message: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }
  } catch (err) {
    return { ok: false, model, error: String(err) }
  }
}

/** Plain chat without tools. */
export async function llmChat(messages: ChatMessage[], model?: string, endpoint?: LlmEndpoint): Promise<LlmResult> {
  const useModel = model || getSettings().llm.model
  const res = await rawChat(messages, useModel, false, endpoint)
  const content = res.message?.content ?? ''
  if (res.ok) logLlm('chat', useModel, JSON.stringify(messages), content)
  return res.ok
    ? { ok: true, content, model: useModel, usage: res.usage }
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
  approveWrite?: AiApprovalFn,
  onToken?: (token: string) => void
): Promise<LlmResult> {
  const useModel = model || getSettings().llm.model
  const actions: string[] = []
  const writePreviews: AiWritePreview[] = []
  const msgs: ChatMessage[] = [...messages]
  const runCtx: AgentCtx = { ...ctx, approveWrite, writePreviews }

  const totalUsage: TokenUsage = { prompt: 0, completion: 0 }
  const addUsage = (u?: TokenUsage): void => {
    if (!u) return
    totalUsage.prompt += u.prompt
    totalUsage.completion += u.completion
  }

  for (let i = 0; i < MAX_LOOPS; i++) {
    let res = onToken ? await rawChatStream(msgs, useModel, true, onToken) : await rawChat(msgs, useModel, true)
    addUsage(res.usage)
    if (!res.ok && onToken) {
      // Some OpenAI-compatible providers do not implement SSE streaming; keep
      // full tool support rather than degrading the agent to plain chat.
      res = await rawChat(msgs, useModel, true)
    }
    if (!res.ok || !res.message) {
      // graceful fallback when the provider/model rejects tools entirely
      if (i === 0) {
        const plain = await rawChat(msgs, useModel, false)
        if (plain.ok) {
          const content = plain.message?.content ?? ''
          logLlm('chat', useModel, JSON.stringify(messages), content)
          return { ok: true, content, model: useModel, usage: totalUsage }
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
      return { ok: true, content, model: useModel, actions, previews: writePreviews, usage: totalUsage }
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
