import { parseDice } from './dice'

export function animationDice(expression: string, detail: string): Array<{ sides: number; value: number }> {
  const parsed = parseDice(expression)
  if (!parsed?.sides) return []
  return Array.from(detail.matchAll(/\[([\d,\s]+)\]/g))
    .flatMap((match) => match[1].split(',').map(Number))
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= parsed.sides)
    .map((value) => ({ sides: parsed.sides, value }))
}
