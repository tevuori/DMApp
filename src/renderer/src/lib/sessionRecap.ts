import type { SessionEvent } from '../../../shared/types'

export interface RecapDraft {
  recap: string
  canon: string[]
  hooks: string[]
}

function normHeading(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function sectionItems(body: string[]): string[] {
  const bullets = body
    .map((line) => line.trim().match(/^(?:[-*•]|\d+[.)])\s+(.+)$/)?.[1]?.trim())
    .filter((x): x is string => !!x)
  if (bullets.length) return bullets
  return body.map((line) => line.trim()).filter((line) => line && !/^---+$/.test(line))
}

/** Parse the stable three-section recap format requested from the LLM. */
export function parseRecapDraft(markdown: string): RecapDraft {
  const parts: Record<'recap' | 'canon' | 'hooks', string[]> = { recap: [], canon: [], hooks: [] }
  let current: keyof typeof parts | null = null
  for (const line of markdown.split('\n')) {
    const h = line.trim().match(/^##\s+(.+?)\s*$/)
    if (h) {
      const n = normHeading(h[1])
      if (n.startsWith('recap')) current = 'recap'
      else if (n.includes('canon')) current = 'canon'
      else if (n.includes('hook')) current = 'hooks'
      else current = null
      continue
    }
    if (current) parts[current].push(line)
  }
  const recap = parts.recap.join('\n').trim()
  return {
    recap: recap || markdown.trim(),
    canon: sectionItems(parts.canon),
    hooks: sectionItems(parts.hooks)
  }
}

/** SQLite datetime('now') values are UTC but lack an explicit timezone suffix. */
export function sqliteUtcDate(ts: string): Date {
  const compact = ts.trim().replace(' ', 'T')
  const zoned = /(?:Z|[+-]\d\d:?\d\d)$/.test(compact) ? compact : `${compact}Z`
  return new Date(zoned)
}

export function formatLocalTime(ts: string): string {
  const d = sqliteUtcDate(ts)
  if (Number.isNaN(d.getTime())) return '--:--'
  return d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })
}

export function relativeSeconds(ts: string, startedAt: string): number {
  const end = sqliteUtcDate(ts).getTime()
  const start = sqliteUtcDate(startedAt).getTime()
  if (Number.isNaN(end) || Number.isNaN(start)) return 0
  return Math.max(0, Math.floor((end - start) / 1000))
}

/** Relative timestamp as +MM:SS; minutes intentionally grow past 59. */
export function formatRelativeTime(totalSeconds: number): string {
  const min = Math.floor(totalSeconds / 60)
  const sec = totalSeconds % 60
  return `+${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

function compactData(data: string): string {
  try {
    const parsed = JSON.parse(data) as unknown
    const compact = JSON.stringify(parsed)
    return compact === '{}' ? '' : compact
  } catch {
    return ''
  }
}

function combatPromptLabel(kind: SessionEvent['kind']): string {
  if (kind === 'combat_start') return 'boj začal'
  if (kind === 'combat_end') return 'boj skončil'
  return 'boj'
}

/**
 * Combat mirror rows carry structured metadata for idempotency and linking.
 * That metadata is useful to the app but noisy in an LLM recap prompt, so the
 * serializer keeps only human-relevant context and the Czech event text.
 */
function formatCombatEventForPrompt(event: SessionEvent, rel: string): string {
  let combatName = ''
  let round: number | null = null
  try {
    const data = JSON.parse(event.data) as Record<string, unknown>
    if (typeof data.combatName === 'string') combatName = data.combatName
    if (typeof data.round === 'number' && Number.isFinite(data.round) && data.round > 0) {
      round = data.round
    }
  } catch {
    // malformed optional metadata must not break recap generation
  }
  const context = [combatName, round !== null ? `kolo ${round}` : ''].filter(Boolean).join(' · ')
  return `[${rel}] ${combatPromptLabel(event.kind)}: ${event.text}${context ? ` (${context})` : ''}`
}

export function formatEventForPrompt(event: SessionEvent, startedAt: string): string {
  const rel = formatRelativeTime(relativeSeconds(event.ts, startedAt))
  if (event.kind === 'combat_start' || event.kind === 'combat_end' || event.kind === 'combat_event') {
    return formatCombatEventForPrompt(event, rel)
  }
  const data = compactData(event.data)
  return `[${rel}] ${event.kind}: ${event.text}${data ? ` ${data}` : ''}`
}

/** Chronological prompt serialization, keeping recent events when truncation is needed. */
export function serializeSessionEvents(
  events: SessionEvent[],
  startedAt: string,
  maxChars = 12000
): string {
  const lines = events.map((event) => formatEventForPrompt(event, startedAt))
  const full = lines.join('\n')
  if (full.length <= maxChars) return full

  const kept: string[] = []
  let used = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = lines[i].length + (kept.length ? 1 : 0)
    if (used + cost > maxChars - 120) break
    kept.unshift(lines[i])
    used += cost
  }
  const omitted = lines.length - kept.length
  const marker = `[…zkráceno: vynecháno ${omitted} nejstarších událostí…]`
  if (!kept.length) {
    const last = lines[lines.length - 1] ?? ''
    return `${marker}\n${last.slice(0, Math.max(0, maxChars - marker.length - 20))} …zkráceno…`
  }
  return `${marker}\n${kept.join('\n')}`
}
