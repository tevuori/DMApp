import { describe, expect, it } from 'vitest'
import {
  buildDiscordWebhookPayload,
  formatSessionStartMessage,
  isDiscordWebhookUrl,
  redactDiscordWebhookUrls,
  sanitizeMessagesForLlm
} from '../../../shared/discordWebhook'

const webhook = 'https://discord.com/api/webhooks/123456789012345678/super-secret-token'

describe('Discord webhook payload helpers', () => {
  it('validates Discord webhook URLs without accepting lookalikes', () => {
    expect(isDiscordWebhookUrl(webhook)).toBe(true)
    expect(isDiscordWebhookUrl('https://canary.discord.com/api/webhooks/123/token')).toBe(true)
    expect(isDiscordWebhookUrl('https://evil.example/api/webhooks/123/token')).toBe(false)
    expect(isDiscordWebhookUrl('http://discord.com/api/webhooks/123/token')).toBe(false)
    expect(isDiscordWebhookUrl('https://discord.com/api/webhooks/123')).toBe(false)
  })

  it('redacts webhook URLs wherever text is reused', () => {
    const out = redactDiscordWebhookUrls(`uloženo: ${webhook}?x=1 a znovu ${webhook}`)
    expect(out).not.toContain('super-secret-token')
    expect(out.match(/redigovaný Discord webhook/g)).toHaveLength(2)
  })

  it('sanitizes all LLM message roles without mutating the original objects', () => {
    const messages = [
      { role: 'system' as const, content: `document ${webhook}` },
      { role: 'user' as const, content: null }
    ]
    const clean = sanitizeMessagesForLlm(messages)
    expect(clean[0].content).not.toContain('super-secret-token')
    expect(messages[0].content).toContain('super-secret-token')
    expect(clean[1].content).toBeNull()
  })

  it('builds a mention-safe capped payload', () => {
    const payload = buildDiscordWebhookPayload(`**Recap**\n${webhook}\n@everyone`)
    expect(payload.allowed_mentions.parse).toEqual([])
    expect(payload.username).toBe('DMApp')
    expect(payload.content).toContain('@everyone')
    expect(payload.content).not.toContain('super-secret-token')
    expect(payload.content.length).toBeLessThanOrEqual(2000)
  })

  it('caps very long messages with a visible truncation marker', () => {
    const payload = buildDiscordWebhookPayload('x'.repeat(2500))
    expect(payload.content.length).toBeLessThanOrEqual(2000)
    expect(payload.content).toContain('_(zkráceno)_')
  })

  it('formats a compact Czech session-start message', () => {
    const msg = formatSessionStartMessage('C1 — Test')
    expect(msg).toContain('Session začíná — C1 — Test')
    expect(msg).toContain('online session')
  })
})
