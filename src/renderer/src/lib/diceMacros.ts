import { parseDice } from './dice'

export interface DiceMacroDraft {
  name: string
  expression: string
  targetName?: string
}

/** Normalize a macro dice expression to the canonical form used by rollDice. */
export function normalizeDiceExpression(expression: string): string | null {
  const parsed = parseDice(expression)
  if (!parsed) return null
  if (parsed.count === 0 && parsed.sides === 0) return `${parsed.modifier}`
  const mod = parsed.modifier
    ? parsed.modifier > 0
      ? `+${parsed.modifier}`
      : `${parsed.modifier}`
    : ''
  return `${parsed.count}d${parsed.sides}${mod}`
}

/** Returns a Czech validation error, or null when the draft is valid. */
export function validateDiceMacroDraft(draft: DiceMacroDraft): string | null {
  if (!draft.name.trim()) return 'Makro musí mít název.'
  if (draft.name.trim().length > 60) return 'Název makra je moc dlouhý (max 60 znaků).'
  if ((draft.targetName ?? '').trim().length > 80) return 'Název cíle je moc dlouhý (max 80 znaků).'
  if (!normalizeDiceExpression(draft.expression)) {
    return 'Neplatný kostkový výraz — použij např. 1d20+6 nebo 2d6.'
  }
  return null
}

/** Label shown on a clickable macro button. */
export function diceMacroLabel(name: string, targetName?: string): string {
  const target = targetName?.trim()
  return target ? `${target.trim()}: ${name.trim()}` : name.trim()
}
