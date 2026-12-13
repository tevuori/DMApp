// Structured, user-confirmed action suggestions attached to assistant hints.
// The LLM may propose these in strict-JSON continuous scans, but this module is
// the trust boundary: unknown fields/types are dropped and every executable
// action still requires an explicit click + confirmation in the renderer.

export const ASSISTANT_ACTION_TYPES = [
  'add_hook',
  'damage_pc',
  'heal_pc',
  'dr_reveal_token',
  'dr_hide_token',
  'dr_activate_map',
  'send_discord'
] as const

export type AssistantActionType = (typeof ASSISTANT_ACTION_TYPES)[number]

export interface AssistantActionSuggestion {
  type: AssistantActionType
  /** short Czech CTA shown on the button */
  label: string
  /** optional explanation shown in tooltip/confirmation */
  reason?: string
  /** PC name as written in the current party (exact or unambiguous prefix) */
  pc?: string
  /** positive HP amount for damage_pc/heal_pc */
  amount?: number
  /** durable hook text for add_hook */
  hookText?: string
  /** DR token label/query for reveal/hide actions */
  token?: string
  /** DR map title/key query for activation */
  map?: string
  /** player-safe content for send_discord */
  content?: string
}

const TYPE_SET = new Set<string>(ASSISTANT_ACTION_TYPES)

function cleanText(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const compact = value.replace(/\s+/g, ' ').trim()
  if (!compact) return undefined
  return compact.slice(0, maxChars)
}

function cleanLongText(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const compact = value.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!compact) return undefined
  return compact.slice(0, maxChars)
}

function positiveAmount(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined
  const int = Math.floor(n)
  return int >= 1 && int <= 999 ? int : undefined
}

function defaultLabel(type: AssistantActionType): string {
  switch (type) {
    case 'add_hook': return 'Zapsat hook'
    case 'damage_pc': return 'Hodit damage'
    case 'heal_pc': return 'Vyléčit'
    case 'dr_reveal_token': return 'Odkrýt token'
    case 'dr_hide_token': return 'Skrýt token'
    case 'dr_activate_map': return 'Aktivovat mapu'
    case 'send_discord': return 'Poslat na Discord'
  }
}

/**
 * Validate one unknown LLM-produced suggestion. Invalid required fields reject
 * the whole action rather than silently changing its meaning — a mistyped HP or
 * token target must never become a different action after confirmation.
 */
function sanitizeOne(value: unknown): AssistantActionSuggestion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rec = value as Record<string, unknown>
  if (typeof rec.type !== 'string' || !TYPE_SET.has(rec.type)) return null
  const type = rec.type as AssistantActionType
  const base: AssistantActionSuggestion = {
    type,
    label: cleanText(rec.label, 90) ?? defaultLabel(type)
  }
  const reason = cleanText(rec.reason, 180)
  if (reason) base.reason = reason

  switch (type) {
    case 'add_hook': {
      const hookText = cleanLongText(rec.hookText ?? rec.content, 320)
      if (!hookText || hookText.length < 5) return null
      base.hookText = hookText
      const pc = cleanText(rec.pc, 80)
      if (pc) base.pc = pc
      return base
    }
    case 'damage_pc':
    case 'heal_pc': {
      const pc = cleanText(rec.pc, 80)
      const amount = positiveAmount(rec.amount)
      if (!pc || amount === undefined) return null
      base.pc = pc
      base.amount = amount
      return base
    }
    case 'dr_reveal_token':
    case 'dr_hide_token': {
      const token = cleanText(rec.token, 90)
      if (!token) return null
      base.token = token
      return base
    }
    case 'dr_activate_map': {
      const map = cleanText(rec.map ?? rec.reference ?? rec.scene, 120)
      if (!map) return null
      base.map = map
      return base
    }
    case 'send_discord': {
      const content = cleanLongText(rec.content, 1800)
      if (!content || content.length < 5) return null
      base.content = content
      return base
    }
  }
}

/** Validate a heterogeneous LLM array and cap it; order is preserved. */
export function sanitizeAssistantActionSuggestions(value: unknown, max = 2): AssistantActionSuggestion[] {
  if (!Array.isArray(value)) return []
  const out: AssistantActionSuggestion[] = []
  for (const item of value) {
    if (out.length >= max) break
    const clean = sanitizeOne(item)
    if (clean) out.push(clean)
  }
  return out
}

/** Parse the persisted suggestions_json column; malformed legacy data is empty. */
export function parseAssistantActionSuggestionsJson(json: string | null | undefined): AssistantActionSuggestion[] {
  if (!json?.trim()) return []
  try {
    return sanitizeAssistantActionSuggestions(JSON.parse(json), 4)
  } catch {
    return []
  }
}

export function serializeAssistantActionSuggestions(suggestions: unknown): string {
  return JSON.stringify(sanitizeAssistantActionSuggestions(suggestions, 4))
}
