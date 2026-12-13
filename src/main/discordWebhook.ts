import {
  buildDiscordWebhookPayload,
  isDiscordWebhookUrl,
  redactDiscordWebhookUrls,
  type DiscordWebhookPayload,
  type DiscordWebhookResult
} from '../shared/discordWebhook'
import { getSettings } from './settings'

const MIN_POST_INTERVAL_MS = 1100
const FETCH_TIMEOUT_MS = 10000
const MAX_LOCAL_RETRY_MS = 5000

let lastPostStartedAt = 0
let sendQueue: Promise<unknown> = Promise.resolve()

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function safeBodyFragment(body: string): string {
  const clean = redactDiscordWebhookUrls(body).replace(/\s+/g, ' ').trim()
  return clean.slice(0, 180)
}

async function responseError(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '')
  let detail = safeBodyFragment(raw)
  try {
    const parsed = JSON.parse(raw) as { message?: unknown }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      detail = safeBodyFragment(parsed.message)
    }
  } catch {
    /* non-JSON Discord errors are already covered by the raw fragment */
  }
  if (res.status === 401 || res.status === 403) return 'Discord webhook odmítl přístup — URL je pravděpodobně neplatná nebo zrušená.'
  if (res.status === 404) return 'Discord webhook neexistuje — zkontroluj zkopírovanou URL v Nastavení.'
  if (res.status === 400) return `Discord zprávu odmítl jako nevalidní${detail ? `: ${detail}` : '.'}`
  return `Discord HTTP ${res.status}${detail ? `: ${detail}` : ''}`
}

function retryAfterMs(res: Response, rawBody: string): number {
  const header = Number(res.headers.get('retry-after'))
  if (Number.isFinite(header) && header > 0) return Math.ceil(header * 1000)
  try {
    const parsed = JSON.parse(rawBody) as { retry_after?: unknown }
    if (typeof parsed.retry_after === 'number' && parsed.retry_after > 0) {
      return Math.ceil(parsed.retry_after * 1000)
    }
  } catch {
    /* fall through to the default */
  }
  return 1000
}

async function fetchWebhook(url: string, payload: DiscordWebhookPayload): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
  } finally {
    clearTimeout(timeout)
  }
}

async function postPayload(url: string, payload: DiscordWebhookPayload): Promise<DiscordWebhookResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWebhook(url, payload)
      if (res.ok) return { ok: true }
      if (res.status === 429) {
        const raw = await res.text().catch(() => '')
        const waitMs = retryAfterMs(res, raw)
        if (attempt === 0 && waitMs <= MAX_LOCAL_RETRY_MS) {
          await sleep(waitMs)
          continue
        }
        return {
          ok: false,
          error: `Discord rate-limit — zkus to znovu přibližně za ${Math.max(1, Math.ceil(waitMs / 1000))} s.`,
          retryAfterMs: waitMs
        }
      }
      return { ok: false, error: await responseError(res) }
    } catch (err) {
      const text = redactDiscordWebhookUrls(err instanceof Error ? err.message : String(err))
      const timeout = err instanceof Error && err.name === 'AbortError'
      return {
        ok: false,
        error: timeout
          ? 'Discord webhook neodpověděl do 10 s — zkontroluj síť nebo server.'
          : `Discord webhook se nepodařilo kontaktovat: ${text}`
      }
    }
  }
  return { ok: false, error: 'Discord webhook se nepodařilo kontaktovat.' }
}

async function enqueuePost(payload: DiscordWebhookPayload, url: string): Promise<DiscordWebhookResult> {
  const task = sendQueue.then(async () => {
    const wait = Math.max(0, MIN_POST_INTERVAL_MS - (Date.now() - lastPostStartedAt))
    if (wait > 0) await sleep(wait)
    lastPostStartedAt = Date.now()
    return postPayload(url, payload)
  })
  sendQueue = task.then(
    () => undefined,
    () => undefined
  )
  return task
}

/**
 * Send one explicit user-triggered message through the configured Discord webhook.
 * The URL is read only in main and is never included in errors/logs. Calls are
 * serialized and lightly throttled; a short Discord 429 retry is handled locally.
 */
export async function sendDiscordWebhookMessage(
  content: string,
  options: { webhookUrl?: string; username?: string } = {}
): Promise<DiscordWebhookResult> {
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, error: 'Discord zpráva je prázdná.' }
  }
  const webhookUrl = (options.webhookUrl ?? getSettings().discord.webhookUrl).trim()
  if (!webhookUrl) {
    return { ok: false, error: 'Discord webhook není nastavený — doplň ho v Nastavení.' }
  }
  if (!isDiscordWebhookUrl(webhookUrl)) {
    return { ok: false, error: 'Webhook URL nemá tvar Discord webhooku (https://discord.com/api/webhooks/…).' }
  }
  let payload: DiscordWebhookPayload
  try {
    payload = buildDiscordWebhookPayload(content, { username: options.username })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  return enqueuePost(payload, webhookUrl)
}

/** Non-sensitive connectivity probe used by Settings. */
export async function sendDiscordTestMessage(webhookUrl?: string): Promise<DiscordWebhookResult> {
  return sendDiscordWebhookMessage(
    '**DMApp test**\nDiscord webhook je propojený. Tuhle zprávu poslal DM z testu v nastavení.',
    { webhookUrl }
  )
}
