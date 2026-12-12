// Shared pure helpers for Discord webhook payloads and secret redaction.
// The webhook URL itself is a secret: it must never be copied into LLM
// prompts, llm_log rows, session notes or outgoing recap text.

export const DISCORD_MESSAGE_LIMIT = 2000

const WEBHOOK_URL_RE =
  /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s<>"')\\]+/gi

/** Redact Discord webhook URLs anywhere user/document text is reused. */
export function redactDiscordWebhookUrls(text: string): string {
  return text.replace(WEBHOOK_URL_RE, '[redigovaný Discord webhook]')
}

/** Redact secrets from chat messages before they are sent to or logged by an LLM. */
export function sanitizeMessagesForLlm<T extends { content: string | null }>(messages: T[]): T[] {
  return messages.map((message) =>
    typeof message.content === 'string'
      ? { ...message, content: redactDiscordWebhookUrls(message.content) }
      : message
  )
}

/** True for HTTPS Discord webhook endpoints; deliberately does not validate the token itself. */
export function isDiscordWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    const discordHost =
      host === 'discord.com' ||
      host === 'discordapp.com' ||
      host === 'canary.discord.com' ||
      host === 'ptb.discord.com'
    if (!discordHost) return false
    const parts = url.pathname.split('/').filter(Boolean)
    return parts.length >= 3 && parts[0] === 'api' && parts[1] === 'webhooks' && !!parts[2] && !!parts[3]
  } catch {
    return false
  }
}

function collapseExcessBlankLines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim()
}

/** Discord-safe plain message text: redacted, non-empty and capped at the platform limit. */
export function sanitizeDiscordMessageText(text: string, limit = DISCORD_MESSAGE_LIMIT): string {
  const max = Math.max(200, Math.min(limit, DISCORD_MESSAGE_LIMIT))
  const clean = collapseExcessBlankLines(redactDiscordWebhookUrls(text))
  if (!clean) throw new Error('Discord zpráva je prázdná.')
  if (clean.length <= max) return clean
  const suffix = '\n… _(zkráceno)_'
  return `${clean.slice(0, max - suffix.length).replace(/[\s([{-]+$/, '')}${suffix}`
}

export interface DiscordWebhookPayload {
  content: string
  username: string
  /** never expand @everyone/@here/user mentions from generated recaps */
  allowed_mentions: { parse: [] }
}

export interface DiscordWebhookResult {
  ok: boolean
  error?: string
  /** retry delay requested by Discord when a rate-limit answer could not be retried locally */
  retryAfterMs?: number
}

/** Build the exact JSON body posted to a Discord webhook. */
export function buildDiscordWebhookPayload(
  text: string,
  options: { username?: string; limit?: number } = {}
): DiscordWebhookPayload {
  const username = (options.username ?? 'DMApp').trim().slice(0, 80)
  return {
    content: sanitizeDiscordMessageText(text, options.limit),
    username: username || 'DMApp',
    allowed_mentions: { parse: [] }
  }
}

/** Short manually-triggered online session announcement. */
export function formatSessionStartMessage(sessionTitle: string): string {
  const title = sessionTitle.trim() || 'D&D session'
  return `**Session začíná — ${title}**\nDM právě otevřel online session. 🎲`
}
