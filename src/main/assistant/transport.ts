import type { ChatMessage } from '../../shared/types'
import { sanitizeMessagesForLlm } from '../../shared/discordWebhook'

export interface StreamOptions {
  baseUrl: string
  apiKey: string
  model: string
  signal?: AbortSignal
  maxTokens?: number
  stop?: string[]
  temperature?: number
  frequencyPenalty?: number
  presencePenalty?: number
  chatTemplateKwargs?: Record<string, unknown>
  firstTokenTimeoutMs?: number
  timeoutMs?: number
  onToken: (text: string) => void
}
export interface StreamResult {
  content: string
  promptTokens: number
  completionTokens: number
  estimatedUsage: boolean
  firstTokenMs: number | null
}
export async function streamCompletion(messages: ChatMessage[], options: StreamOptions): Promise<StreamResult> {
  const controller = new AbortController()
  const abort = (): void => controller.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) abort()
  const started = performance.now()
  let firstTokenMs: number | null = null
  let firstTimer: ReturnType<typeof setTimeout> | undefined
  const totalTimer = setTimeout(() => controller.abort(new Error('Vypršel čas odpovědi modelu.')), options.timeoutMs ?? 45000)
  firstTimer = setTimeout(() => controller.abort(new Error('Model neposlal první text včas.')), options.firstTokenTimeoutMs ?? 15000)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal: controller.signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}) },
      body: JSON.stringify({ model: options.model, messages: sanitizeMessagesForLlm(messages), stream: true,
        stream_options: { include_usage: true }, max_tokens: options.maxTokens ?? 250, temperature: options.temperature ?? 0.2, frequency_penalty: options.frequencyPenalty ?? 0, presence_penalty: options.presencePenalty ?? 0, ...(options.stop?.length ? { stop: options.stop } : {}),
        ...(options.chatTemplateKwargs ? { chat_template_kwargs: options.chatTemplateKwargs } : {}) })
    })
    if (!response.ok) throw new Error(`Model HTTP ${response.status}`)
    if (!response.body) throw new Error('Model nevrátil stream.')
    reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let doneEvent = false
    let promptTokens = 0
    let completionTokens = 0
    let estimatedUsage = true
    let finish = false
    const line = (raw: string): void => {
      if (!raw.startsWith('data:')) return
      const data = raw.slice(5).trim()
      if (data === '[DONE]') { doneEvent = true; return }
      if (!data) return
      const event = JSON.parse(data)
      if (event.error) throw new Error('Model oznámil chybu během streamu.')
      if (event.usage && typeof event.usage.prompt_tokens === 'number') {
        promptTokens = event.usage.prompt_tokens
        completionTokens = event.usage.completion_tokens ?? 0
        estimatedUsage = false
      }
      const choice = event.choices?.[0]
      if (choice?.finish_reason) finish = true
      const token = choice?.delta?.content
      if (typeof token === 'string' && token) {
        if (firstTokenMs === null) { firstTokenMs = performance.now() - started; clearTimeout(firstTimer) }
        content += token
        if (content.length > 16000) throw new Error('Odpověď přesáhla bezpečný limit délky.')
        options.onToken(token)
      }
    }
    while (!doneEvent) {
      const part = await reader.read()
      if (part.done) break
      buffer += decoder.decode(part.value, { stream: true })
      if (buffer.length > 1000000) throw new Error('Neplatný stream modelu.')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const item of lines) line(item)
    }
    buffer += decoder.decode()
    if (buffer.trim()) line(buffer)
    if (!doneEvent && !finish) throw new Error('Spojení s modelem skončilo před dokončením odpovědi.')
    if (estimatedUsage) {
      promptTokens = Math.ceil(JSON.stringify(messages).length / 2)
      completionTokens = Math.ceil(content.length / 2)
    }
    return { content, promptTokens, completionTokens, estimatedUsage, firstTokenMs }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Generování zrušeno.')
    throw error
  } finally {
    clearTimeout(firstTimer)
    clearTimeout(totalTimer)
    options.signal?.removeEventListener('abort', abort)
    await reader?.cancel().catch(() => {})
  }
}

export async function fitMessages(messages: ChatMessage[], baseUrl: string, contextTokens: number, outputTokens: number, signal: AbortSignal, apiKey = ''): Promise<ChatMessage[]> {
  const fitted = messages.map(m => ({ ...m }))
  const limit = Math.max(512, contextTokens - outputTokens - 128)
  for (let attempt = 0; attempt < 5; attempt++) {
    const prompt = fitted.map(m => `${m.role}: ${m.content ?? ''}`).join('\n')
    let tokens = Math.ceil(prompt.length / 1.8)
    try {
      const response = await fetch(`${baseUrl.replace(/\/v1\/?$/, '')}/tokenize`, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(700)]), redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) }, body: JSON.stringify({ content: prompt, add_special: true })
      })
      if (response.ok) {
        const value = await response.json() as { tokens?: unknown[] }
        if (Array.isArray(value.tokens)) tokens = value.tokens.length + 64
      }
    } catch { if (signal.aborted) throw signal.reason }
    if (tokens <= limit) return fitted
    const user = fitted[fitted.length - 1]
    const text = String(user.content ?? '')
    const target = Math.floor(text.length * Math.max(0.3, limit / tokens * 0.85))
    const tail = Math.min(1600, Math.max(500, Math.floor(target * 0.35)), target)
    const head = Math.max(0, target - tail)
    user.content = `${text.slice(0, head)}\n\n…[zkrácená starší část podkladů]…\n\n${text.slice(-tail)}`
  }
  throw new Error('Kontext je příliš dlouhý pro nastavený model.')
}
