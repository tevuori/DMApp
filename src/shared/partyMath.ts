// Pure party math shared between main (snapshot IPC) and renderer (UI/tests)

import type { PartySnapshot } from './types'

/** passive skill score = 10 + skill bonus (D&D 5e) */
export function passiveScore(bonus: number): number {
  return 10 + bonus
}

/** max number of attuned magic items per character (D&D 5e rule) */
export const ATTUNEMENT_LIMIT = 3

export function canAttune(attunedCount: number): boolean {
  return attunedCount < ATTUNEMENT_LIMIT
}

/** parse the JSON conditions array stored on a PC row */
export function parsePcConditions(json: string): string[] {
  try {
    const arr = JSON.parse(json || '[]')
    return Array.isArray(arr) ? arr.filter((c) => typeof c === 'string' && c) : []
  } catch {
    return []
  }
}

export function clampHp(hp: number, maxHp: number): number {
  return Math.max(0, Math.min(Math.round(hp), Math.max(0, maxHp)))
}

/** DMG 2014 XP thresholds per character level: [easy, medium, hard, deadly] */
const XP_THRESHOLDS: Record<number, [number, number, number, number]> = {
  1: [25, 50, 75, 100],
  2: [50, 100, 150, 200],
  3: [75, 150, 225, 400],
  4: [125, 250, 375, 500],
  5: [250, 500, 750, 1100],
  6: [300, 600, 900, 1400],
  7: [350, 750, 1100, 1700],
  8: [450, 900, 1400, 2100],
  9: [550, 1100, 1600, 2400],
  10: [600, 1200, 1900, 2800],
  11: [800, 1600, 2400, 3600],
  12: [1000, 2000, 3000, 4500],
  13: [1100, 2200, 3400, 5100],
  14: [1250, 2500, 3800, 5700],
  15: [1400, 2800, 4300, 6400],
  16: [1600, 3200, 4800, 7200],
  17: [2000, 3900, 5900, 8800],
  18: [2100, 4200, 6300, 9500],
  19: [2400, 4900, 7300, 10900],
  20: [2800, 5700, 8500, 12700]
}

function thresholdsFor(level: number): [number, number, number, number] {
  const l = Math.max(1, Math.min(20, Math.round(level)))
  return XP_THRESHOLDS[l]
}

/** sum of per-character XP thresholds → party budget per difficulty */
export function partyXpBudget(levels: number[]): PartySnapshot['xpBudget'] {
  const budget = { easy: 0, medium: 0, hard: 0, deadly: 0 }
  for (const lvl of levels) {
    const [e, m, h, d] = thresholdsFor(lvl)
    budget.easy += e
    budget.medium += m
    budget.hard += h
    budget.deadly += d
  }
  return budget
}

/** party composition summary consumed by encounter difficulty estimation */
export function computePartySnapshot(levels: number[]): PartySnapshot {
  const valid = levels.filter((l) => Number.isFinite(l) && l > 0)
  const count = valid.length
  const averageLevel = count ? Math.round((valid.reduce((a, b) => a + b, 0) / count) * 10) / 10 : 0
  return { count, levels: valid, averageLevel, xpBudget: partyXpBudget(valid) }
}
