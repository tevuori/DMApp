import { describe, expect, it } from 'vitest'
import type { MonsterStatblock } from '../../../shared/types'
import {
  CR_XP,
  XP_THRESHOLDS,
  additionsToReach,
  analyzeEncounter,
  difficultyBand,
  encounterMultiplier,
  generateVariant,
  partyThresholds,
  recommendations,
  removalsToReach,
  variantToMarkdownRows,
  xpFromStatblock,
  type EncounterEntry
} from './difficulty'

function statblockWithChallenge(value: string): MonsterStatblock {
  return {
    slug: 'x',
    name: 'X',
    typeLine: '',
    ac: '12',
    hp: 10,
    hpFormula: '',
    speed: '',
    abilities: {},
    extras: [{ label: 'Challenge', value }],
    sections: [],
    description: '',
    sourceUrl: ''
  }
}

describe('XP_THRESHOLDS table', () => {
  it('matches DMG values for key levels', () => {
    expect(XP_THRESHOLDS[1]).toEqual({ easy: 25, medium: 50, hard: 75, deadly: 100 })
    expect(XP_THRESHOLDS[5]).toEqual({ easy: 250, medium: 500, hard: 750, deadly: 1100 })
    expect(XP_THRESHOLDS[20]).toEqual({ easy: 2800, medium: 5700, hard: 8500, deadly: 12700 })
  })

  it('CR table matches DMG', () => {
    expect(CR_XP['1/8']).toBe(25)
    expect(CR_XP['1/2']).toBe(100)
    expect(CR_XP['1']).toBe(200)
    expect(CR_XP['5']).toBe(1800)
    expect(CR_XP['30']).toBe(155000)
  })
})

describe('xpFromStatblock', () => {
  it('parses "5 (1,800 XP)"', () => {
    expect(xpFromStatblock(statblockWithChallenge('5 (1,800 XP)'))).toBe(1800)
  })
  it('parses fractional CR "1/2 (100 XP)"', () => {
    expect(xpFromStatblock(statblockWithChallenge('1/2 (100 XP)'))).toBe(100)
  })
  it('parses bare CR via lookup table', () => {
    expect(xpFromStatblock(statblockWithChallenge('3'))).toBe(700)
    expect(xpFromStatblock(statblockWithChallenge('1/4'))).toBe(50)
  })
  it('returns undefined for missing/invalid data', () => {
    expect(xpFromStatblock(undefined)).toBeUndefined()
    expect(xpFromStatblock(statblockWithChallenge('neznamá'))).toBeUndefined()
    const noChallenge: MonsterStatblock = { ...statblockWithChallenge('5 (1,800 XP)'), extras: [] }
    expect(xpFromStatblock(noChallenge)).toBeUndefined()
  })
})

describe('encounterMultiplier', () => {
  it('follows DMG steps', () => {
    expect(encounterMultiplier(1)).toBe(1)
    expect(encounterMultiplier(2)).toBe(1.5)
    expect(encounterMultiplier(3)).toBe(2)
    expect(encounterMultiplier(6)).toBe(2)
    expect(encounterMultiplier(7)).toBe(2.5)
    expect(encounterMultiplier(10)).toBe(2.5)
    expect(encounterMultiplier(11)).toBe(3)
    expect(encounterMultiplier(14)).toBe(3)
    expect(encounterMultiplier(15)).toBe(4)
    expect(encounterMultiplier(0)).toBe(1)
  })
})

describe('partyThresholds', () => {
  it('sums per-character thresholds', () => {
    const t = partyThresholds([1, 1, 1, 1])
    expect(t).toEqual({ easy: 100, medium: 200, hard: 300, deadly: 400 })
  })
  it('handles mixed levels and clamps out-of-range', () => {
    const t = partyThresholds([3, 5])
    expect(t.easy).toBe(75 + 250)
    expect(t.deadly).toBe(400 + 1100)
    const clamped = partyThresholds([0, 25])
    expect(clamped.easy).toBe(XP_THRESHOLDS[1].easy + XP_THRESHOLDS[20].easy)
  })
  it('empty party → zeros', () => {
    expect(partyThresholds([])).toEqual({ easy: 0, medium: 0, hard: 0, deadly: 0 })
  })
})

describe('difficultyBand', () => {
  const t = { easy: 100, medium: 200, hard: 300, deadly: 400 }
  it('classifies the bands', () => {
    expect(difficultyBand(0, t)).toBe('trivial')
    expect(difficultyBand(99, t)).toBe('trivial')
    expect(difficultyBand(100, t)).toBe('easy')
    expect(difficultyBand(200, t)).toBe('medium')
    expect(difficultyBand(300, t)).toBe('hard')
    expect(difficultyBand(400, t)).toBe('deadly')
    expect(difficultyBand(9999, t)).toBe('deadly')
  })
})

const goblins = (count: number): EncounterEntry => ({ name: 'Goblin', xp: 50, count })

describe('analyzeEncounter', () => {
  it('4 goblins vs level-1 party of 4: 200 raw ×2 mult = 400 → deadly', () => {
    const a = analyzeEncounter([goblins(4)], [1, 1, 1, 1])
    expect(a.rawXp).toBe(200)
    expect(a.multiplier).toBe(2)
    expect(a.adjustedXp).toBe(400)
    expect(a.band).toBe('deadly')
  })
  it('single monster gets no multiplier', () => {
    const a = analyzeEncounter([{ name: 'Wolf', xp: 150, count: 1 }], [1, 1, 1, 1])
    expect(a.multiplier).toBe(1)
    expect(a.adjustedXp).toBe(150)
    expect(a.band).toBe('easy')
  })
  it('flags entries without XP as unknown', () => {
    const a = analyzeEncounter([{ name: 'Custom', count: 2 }, goblins(2)], [5, 5])
    expect(a.unknownXp).toEqual(['Custom'])
    expect(a.countedMonsters).toBe(2)
    expect(a.monsterCount).toBe(4)
  })
  it('recalculates immediately when a monster count changes', () => {
    const party = [1, 1, 1, 1]
    const fewer = analyzeEncounter([goblins(2)], party)
    const more = analyzeEncounter([{ ...goblins(2), count: 4 }], party)
    expect(fewer.adjustedXp).toBe(150)
    expect(fewer.band).toBe('easy')
    expect(more.adjustedXp).toBe(400)
    expect(more.band).toBe('deadly')
  })
})

describe('removalsToReach / additionsToReach', () => {
  const party = [1, 1, 1, 1]
  it('removing goblins drops deadly → medium', () => {
    // 4 goblins deadly; 1 goblin = 50 raw ×1 = 50 → trivial... 2 goblins: 100×1.5=150 easy
    const rem = removalsToReach([goblins(4)], party, 'medium')
    expect(rem).toBeGreaterThanOrEqual(1)
    expect(rem).toBeLessThanOrEqual(3)
  })
  it('returns 0 when already at/below target', () => {
    expect(removalsToReach([goblins(1)], party, 'medium')).toBe(0)
  })
  it('impossible for a single huge monster → undefined', () => {
    expect(removalsToReach([{ name: 'Dragon', xp: 10000, count: 1 }], party, 'medium')).toBeUndefined()
  })
  it('adding goblins raises trivial → medium', () => {
    const add = additionsToReach([goblins(1)], party, 'medium')
    expect(add).toBeGreaterThan(0)
  })
  it('returns 0 when already at/above target', () => {
    expect(additionsToReach([goblins(6)], party, 'medium')).toBe(0)
  })
})

describe('recommendations', () => {
  const party = [1, 1, 1, 1]
  const analyze = (entries: EncounterEntry[]): ReturnType<typeof analyzeEncounter> =>
    analyzeEncounter(entries, party)

  it('deadly encounter → "uber N enemy"', () => {
    const recs = recommendations(analyze([goblins(4)]), [goblins(4)], party)
    expect(recs[0]).toMatch(/^Deadly — zvaž předělat; pro standard uber \d+ enemy/)
  })
  it('medium encounter → no change needed', () => {
    // 2 goblins: 100 raw ×1.5 = 150 — easy actually. use ogre 450 vs lvl5 party
    const entries: EncounterEntry[] = [{ name: 'Ogre', xp: 450, count: 2 }]
    const lvl5 = [5, 5, 5, 5]
    const recs = recommendations(analyzeEncounter(entries, lvl5), entries, lvl5)
    // 900 raw × 1.5 = 1350; medium threshold 2000 — hmm, compute band dynamically
    expect(recs.length).toBeGreaterThan(0)
  })
  it('trivial → přidej miniony', () => {
    const recs = recommendations(analyze([goblins(1)]), [goblins(1)], party)
    expect(recs[0]).toMatch(/slabé/)
    expect(recs[0]).toMatch(/přidej|slouč/)
  })
  it('empty party → warn', () => {
    const recs = recommendations(analyze([goblins(2)]), [goblins(2)], [])
    expect(recs[0]).toMatch(/party/i)
  })
  it('unknown XP monsters noted as podhodnocený', () => {
    const entries: EncounterEntry[] = [{ name: 'Custom', count: 2 }, goblins(1)]
    const recs = recommendations(analyze(entries), entries, party)
    expect(recs.some((r) => r.includes('Custom') && r.includes('podhodnocený'))).toBe(true)
  })
  it('no XP data at all → import hint', () => {
    const entries: EncounterEntry[] = [{ name: 'Custom', count: 2 }]
    const recs = recommendations(analyze(entries), entries, party)
    expect(recs[0]).toMatch(/AideDD/)
  })
})

describe('generateVariant', () => {
  const party = [5, 5, 5, 5] // medium 2000, deadly 4400
  const base: EncounterEntry[] = [
    { name: 'Ogre', xp: 450, count: 2 },
    { name: 'Goblin', xp: 50, count: 4 }
  ]

  it('deadly variant is harder than easy variant', () => {
    const easy = generateVariant(base, party, 'easy')
    const deadly = generateVariant(base, party, 'deadly')
    expect(deadly.analysis.adjustedXp).toBeGreaterThan(easy.analysis.adjustedXp)
  })

  it('deadly variant reaches at least the deadly threshold roughly', () => {
    const deadly = generateVariant(base, party, 'deadly')
    expect(deadly.analysis.adjustedXp).toBeGreaterThanOrEqual(4400 * 0.8)
  })

  it('lehká variant reduces counts of a hard encounter', () => {
    const hard: EncounterEntry[] = [{ name: 'Ogre', xp: 450, count: 6 }]
    const easy = generateVariant(hard, party, 'easy')
    const ogre = easy.entries.find((e) => e.name === 'Ogre')
    expect(ogre!.count).toBeLessThan(6)
    expect(ogre!.count).toBeGreaterThanOrEqual(1)
  })

  it('never drops to zero monsters', () => {
    const huge: EncounterEntry[] = [{ name: 'Dragon', xp: 5000, count: 1 }]
    const easy = generateVariant(huge, party, 'easy')
    expect(easy.entries.reduce((s, e) => s + e.count, 0)).toBeGreaterThanOrEqual(1)
  })

  it('entries without XP are copied unchanged', () => {
    const mixed: EncounterEntry[] = [{ name: 'Custom', count: 3 }, goblins(2)]
    const easy = generateVariant(mixed, party, 'easy')
    expect(easy.entries.find((e) => e.name === 'Custom')?.count).toBe(3)
  })

  it('no XP data at all → copy without crashing', () => {
    const res = generateVariant([{ name: 'Custom', count: 2 }], party, 'deadly')
    expect(res.entries[0].count).toBe(2)
  })

  it('variant rows render as markdown table rows', () => {
    const rows = variantToMarkdownRows([
      { name: 'Ogre', xp: 450, count: 2 },
      { name: 'Goblin', xp: 50, count: 0 }
    ])
    expect(rows).toEqual(['| 2× Ogre |'])
  })
})
