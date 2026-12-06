export interface RollResult {
  expression: string
  count: number
  sides: number
  modifier: number
  rolls: number[]
  total: number
  detail: string
}

const DICE_RE = /^(\d*)d(\d+)\s*([+-]\s*\d+)?$/i

export function parseDice(expr: string): { count: number; sides: number; modifier: number } | null {
  const m = expr.trim().match(DICE_RE)
  if (!m) return null
  const count = m[1] ? parseInt(m[1], 10) : 1
  const sides = parseInt(m[2], 10)
  const modifier = m[3] ? parseInt(m[3].replace(/\s+/g, ''), 10) : 0
  if (count < 1 || count > 100 || sides < 2 || sides > 1000) return null
  return { count, sides, modifier }
}

export function rollDice(expr: string): RollResult | null {
  const p = parseDice(expr)
  if (!p) return null
  const rolls = Array.from({ length: p.count }, () => 1 + Math.floor(Math.random() * p.sides))
  const total = rolls.reduce((a, b) => a + b, 0) + p.modifier
  const modStr = p.modifier ? (p.modifier > 0 ? `+${p.modifier}` : `${p.modifier}`) : ''
  return {
    expression: `${p.count}d${p.sides}${modStr}`,
    ...p,
    rolls,
    total,
    detail: `[${rolls.join(', ')}]${modStr ? ' ' + modStr : ''}`
  }
}

/** Extract the first dice expression inside [...] brackets, e.g. ChatMacro message */
export function extractDiceFromMessage(message: string): string | null {
  const m = message.match(/\[([^\]]*?\d+\s*d\s*\d+[^\]]*?)\]/i)
  if (!m) return null
  const expr = m[1].replace(/\s+/g, '')
  return parseDice(expr) ? expr : null
}
