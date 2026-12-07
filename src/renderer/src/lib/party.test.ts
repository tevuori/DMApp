import { describe, expect, it } from 'vitest'
import {
  ATTUNEMENT_LIMIT,
  canAttune,
  clampHp,
  computePartySnapshot,
  parsePcConditions,
  partyXpBudget,
  passiveScore
} from '../../../shared/partyMath'

describe('passiveScore', () => {
  it('is 10 + skill bonus', () => {
    expect(passiveScore(0)).toBe(10)
    expect(passiveScore(4)).toBe(14)
    expect(passiveScore(-1)).toBe(9)
  })
})

describe('canAttune', () => {
  it('allows attunement below the 3-item limit', () => {
    expect(ATTUNEMENT_LIMIT).toBe(3)
    expect(canAttune(0)).toBe(true)
    expect(canAttune(2)).toBe(true)
  })

  it('blocks the fourth attuned item', () => {
    expect(canAttune(3)).toBe(false)
    expect(canAttune(5)).toBe(false)
  })
})

describe('parsePcConditions', () => {
  it('parses valid JSON arrays of strings', () => {
    expect(parsePcConditions('["otrávená","vyčerpání"]')).toEqual(['otrávená', 'vyčerpání'])
  })

  it('falls back to empty array on garbage', () => {
    expect(parsePcConditions('')).toEqual([])
    expect(parsePcConditions('not json')).toEqual([])
    expect(parsePcConditions('{"a":1}')).toEqual([])
    expect(parsePcConditions('[1,2,null]')).toEqual([])
  })
})

describe('clampHp', () => {
  it('clamps into 0..maxHp and rounds', () => {
    expect(clampHp(5, 10)).toBe(5)
    expect(clampHp(-3, 10)).toBe(0)
    expect(clampHp(99, 10)).toBe(10)
    expect(clampHp(7.6, 10)).toBe(8)
  })
})

describe('partyXpBudget', () => {
  it('sums per-level DMG thresholds (level 1: 25/50/75/100)', () => {
    expect(partyXpBudget([1])).toEqual({ easy: 25, medium: 50, hard: 75, deadly: 100 })
  })

  it('sums multiple characters (4× level 5: 250/500/750/1100 each)', () => {
    expect(partyXpBudget([5, 5, 5, 5])).toEqual({
      easy: 1000,
      medium: 2000,
      hard: 3000,
      deadly: 4400
    })
  })

  it('mixed levels add up correctly', () => {
    const b = partyXpBudget([1, 2])
    expect(b).toEqual({ easy: 75, medium: 150, hard: 225, deadly: 300 })
  })
})

describe('computePartySnapshot', () => {
  it('reports count, levels and average level', () => {
    const snap = computePartySnapshot([3, 4, 5, 4])
    expect(snap.count).toBe(4)
    expect(snap.levels).toEqual([3, 4, 5, 4])
    expect(snap.averageLevel).toBe(4)
    expect(snap.xpBudget.medium).toBe(150 + 250 + 500 + 250)
  })

  it('handles empty and invalid input gracefully', () => {
    const empty = computePartySnapshot([])
    expect(empty.count).toBe(0)
    expect(empty.averageLevel).toBe(0)
    expect(empty.xpBudget).toEqual({ easy: 0, medium: 0, hard: 0, deadly: 0 })

    expect(computePartySnapshot([NaN, -2, 0]).count).toBe(0)
  })

  it('clamps out-of-range levels into the 1–20 table', () => {
    const snap = computePartySnapshot([25, 0.5])
    expect(snap.count).toBe(2)
    // level 25 clamped to 20 → medium 5700; level 0.5 rounds to 1 → medium 50
    expect(snap.xpBudget.medium).toBe(5700 + 50)
  })
})
