import type { MonsterStatblock } from '../../../shared/types'

/**
 * D&D 5e encounter difficulty math (DMG 2014 "Creating a Combat Encounter").
 * Pure logic — no IPC, no React. Czech recommendation strings live here too
 * so unit tests can pin them down.
 */

export type DifficultyBand = 'trivial' | 'easy' | 'medium' | 'hard' | 'deadly'

export interface XpThresholds {
  easy: number
  medium: number
  hard: number
  deadly: number
}

/** per-character XP thresholds, levels 1–20 (easy/medium/hard/deadly) */
export const XP_THRESHOLDS: Record<number, XpThresholds> = {
  1: { easy: 25, medium: 50, hard: 75, deadly: 100 },
  2: { easy: 50, medium: 100, hard: 150, deadly: 200 },
  3: { easy: 75, medium: 150, hard: 225, deadly: 400 },
  4: { easy: 125, medium: 250, hard: 375, deadly: 500 },
  5: { easy: 250, medium: 500, hard: 750, deadly: 1100 },
  6: { easy: 300, medium: 600, hard: 900, deadly: 1400 },
  7: { easy: 350, medium: 750, hard: 1100, deadly: 1700 },
  8: { easy: 450, medium: 900, hard: 1400, deadly: 2100 },
  9: { easy: 550, medium: 1100, hard: 1600, deadly: 2400 },
  10: { easy: 600, medium: 1200, hard: 1900, deadly: 2800 },
  11: { easy: 800, medium: 1600, hard: 2400, deadly: 3600 },
  12: { easy: 1000, medium: 2000, hard: 3000, deadly: 4500 },
  13: { easy: 1100, medium: 2200, hard: 3400, deadly: 5100 },
  14: { easy: 1250, medium: 2500, hard: 3800, deadly: 5700 },
  15: { easy: 1400, medium: 2800, hard: 4300, deadly: 6400 },
  16: { easy: 1600, medium: 3200, hard: 4800, deadly: 7200 },
  17: { easy: 2000, medium: 3900, hard: 5900, deadly: 8800 },
  18: { easy: 2100, medium: 4200, hard: 6300, deadly: 9500 },
  19: { easy: 2400, medium: 4900, hard: 7300, deadly: 10900 },
  20: { easy: 2800, medium: 5700, hard: 8500, deadly: 12700 }
}

/** XP value per CR (string keys — fractions like "1/2" don't survive numeric keys) */
export const CR_XP: Record<string, number> = {
  '0': 10,
  '1/8': 25,
  '1/4': 50,
  '1/2': 100,
  '1': 200,
  '2': 450,
  '3': 700,
  '4': 1100,
  '5': 1800,
  '6': 2300,
  '7': 2900,
  '8': 3900,
  '9': 5000,
  '10': 5900,
  '11': 7200,
  '12': 8400,
  '13': 10000,
  '14': 11500,
  '15': 13000,
  '16': 15000,
  '17': 18000,
  '18': 20000,
  '19': 22000,
  '20': 25000,
  '21': 33000,
  '22': 41000,
  '23': 50000,
  '24': 62000,
  '25': 75000,
  '26': 90000,
  '27': 105000,
  '28': 120000,
  '29': 135000,
  '30': 155000
}

/**
 * Parse XP out of an AIDEDD statblock's `Challenge` extra.
 * Handles "5 (1,800 XP)", "1/2 (100 XP)", plain "5 (1800)" and bare CRs.
 * Returns undefined when nothing parseable is there.
 */
export function xpFromStatblock(statblock: MonsterStatblock | null | undefined): number | undefined {
  if (!statblock) return undefined
  const extra = statblock.extras.find((e) => /^challenge/i.test(e.label.trim()))
  if (!extra) return undefined
  const value = extra.value
  const xpM = value.match(/\(([\d\s,.]+)\s*XP\)/i)
  if (xpM) {
    const n = Number(xpM[1].replace(/[\s,.]/g, ''))
    if (Number.isFinite(n) && n >= 0) return n
  }
  const crM = value.trim().match(/^(\d+(?:\/\d+)?)/)
  if (crM) {
    const cr = crM[1]
    if (cr.includes('/') && CR_XP[cr] !== undefined) return CR_XP[cr]
    const asNum = String(parseInt(cr, 10))
    if (CR_XP[cr] !== undefined) return CR_XP[cr]
    if (CR_XP[asNum] !== undefined) return CR_XP[asNum]
  }
  return undefined
}

/** DMG encounter multiplier for N monsters */
export function encounterMultiplier(count: number): number {
  if (count <= 1) return 1
  if (count === 2) return 1.5
  if (count <= 6) return 2
  if (count <= 10) return 2.5
  if (count <= 14) return 3
  return 4
}

/** summed party thresholds — the DMG simply adds per-character values */
export function partyThresholds(levels: number[]): XpThresholds {
  const zero: XpThresholds = { easy: 0, medium: 0, hard: 0, deadly: 0 }
  for (const lvl of levels) {
    const row = XP_THRESHOLDS[Math.min(20, Math.max(1, Math.round(lvl)))]
    if (!row) continue
    zero.easy += row.easy
    zero.medium += row.medium
    zero.hard += row.hard
    zero.deadly += row.deadly
  }
  return zero
}

export function difficultyBand(adjustedXp: number, thresholds: XpThresholds): DifficultyBand {
  if (adjustedXp >= thresholds.deadly && thresholds.deadly > 0) return 'deadly'
  if (adjustedXp >= thresholds.hard && thresholds.hard > 0) return 'hard'
  if (adjustedXp >= thresholds.medium && thresholds.medium > 0) return 'medium'
  if (adjustedXp >= thresholds.easy && thresholds.easy > 0) return 'easy'
  return 'trivial'
}

export const BAND_LABEL_CS: Record<DifficultyBand, string> = {
  trivial: 'triviální',
  easy: 'lehká',
  medium: 'standardní',
  hard: 'těžká',
  deadly: 'deadly'
}

/** one encounter-table row: monster with per-unit XP and count */
export interface EncounterEntry {
  name: string
  /** XP per single monster, undefined when the statblock has no CR/XP data */
  xp?: number
  count: number
}

export interface EncounterAnalysis {
  rawXp: number
  adjustedXp: number
  monsterCount: number
  /** count of monsters with known XP (drives the multiplier) */
  countedMonsters: number
  multiplier: number
  band: DifficultyBand
  thresholds: XpThresholds
  /** names of entries whose XP could not be determined — estimate is a lower bound */
  unknownXp: string[]
}

/** total monster count with known XP — unknown entries can't feed the math */
export function countedTotal(entries: EncounterEntry[]): number {
  return entries.reduce((sum, e) => sum + (e.xp !== undefined ? Math.max(0, e.count) : 0), 0)
}

export function rawXpOf(entries: EncounterEntry[]): number {
  return entries.reduce((sum, e) => sum + (e.xp ?? 0) * Math.max(0, e.count), 0)
}

export function analyzeEncounter(entries: EncounterEntry[], levels: number[]): EncounterAnalysis {
  const thresholds = partyThresholds(levels)
  const rawXp = rawXpOf(entries)
  const counted = countedTotal(entries)
  const multiplier = encounterMultiplier(counted)
  const adjustedXp = Math.round(rawXp * multiplier)
  return {
    rawXp,
    adjustedXp,
    monsterCount: entries.reduce((s, e) => s + Math.max(0, e.count), 0),
    countedMonsters: counted,
    multiplier,
    band: difficultyBand(adjustedXp, thresholds),
    thresholds,
    unknownXp: entries.filter((e) => e.xp === undefined && e.count > 0).map((e) => e.name)
  }
}

/**
 * Simulate removing monsters one at a time (cheapest XP first — the natural
 * "uber miniony" move) until the band drops to `target` or better.
 * Returns how many were removed; 0 = already fine; undefined = impossible
 * (single expensive monster etc.).
 */
export function removalsToReach(
  entries: EncounterEntry[],
  levels: number[],
  target: DifficultyBand = 'medium'
): number | undefined {
  const bandRank: Record<DifficultyBand, number> = { trivial: 0, easy: 1, medium: 2, hard: 3, deadly: 4 }
  const sim = entries.map((e) => ({ ...e }))
  if (bandRank[analyzeEncounter(sim, levels).band] <= bandRank[target]) return 0
  let removed = 0
  for (let i = 0; i < 200; i++) {
    const totalKnown = sim.reduce((s, e) => s + (e.xp !== undefined ? e.count : 0), 0)
    // never remove the very last monster — "no encounter" is not useful advice
    if (totalKnown <= 1) return undefined
    // cheapest removable entry with count > 0
    const cand = sim
      .filter((e) => e.xp !== undefined && e.count > 0)
      .sort((a, b) => (a.xp ?? 0) - (b.xp ?? 0))[0]
    if (!cand) return undefined
    cand.count -= 1
    removed += 1
    if (bandRank[analyzeEncounter(sim, levels).band] <= bandRank[target]) return removed
  }
  return undefined
}

/**
 * Simulate adding monsters of the cheapest kind until the band reaches
 * `target`. Returns how many to add; 0 = already there; undefined = can't
 * (no XP data at all).
 */
export function additionsToReach(
  entries: EncounterEntry[],
  levels: number[],
  target: DifficultyBand = 'medium'
): number | undefined {
  const bandRank: Record<DifficultyBand, number> = { trivial: 0, easy: 1, medium: 2, hard: 3, deadly: 4 }
  const sim = entries.map((e) => ({ ...e }))
  if (bandRank[analyzeEncounter(sim, levels).band] >= bandRank[target]) return 0
  const cheapest = sim
    .filter((e) => e.xp !== undefined)
    .sort((a, b) => (a.xp ?? 0) - (b.xp ?? 0))[0]
  if (!cheapest) return undefined
  let added = 0
  for (let i = 0; i < 200; i++) {
    cheapest.count += 1
    added += 1
    if (bandRank[analyzeEncounter(sim, levels).band] >= bandRank[target]) return added
  }
  return undefined
}

function cheapestName(entries: EncounterEntry[]): string | undefined {
  return entries
    .filter((e) => e.xp !== undefined && e.count > 0)
    .sort((a, b) => (a.xp ?? 0) - (b.xp ?? 0))[0]?.name
}

/**
 * Concrete Czech recommendations for the DM, e.g.
 * "Deadly — zvaž předělat; pro standard uber 2 enemy (Skeleton)."
 */
export function recommendations(analysis: EncounterAnalysis, entries: EncounterEntry[], levels: number[]): string[] {
  const out: string[] = []
  if (levels.length === 0) {
    out.push('Není nastavená party — obtížnost nejde odhadnout.')
    return out
  }
  if (entries.length === 0 || analysis.countedMonsters === 0) {
    out.push('Žádná monstra s XP daty — importuj AideDD statblocky pro odhad obtížnosti.')
    return out
  }
  const cheap = cheapestName(entries)
  switch (analysis.band) {
    case 'trivial': {
      const add = additionsToReach(entries, levels, 'medium')
      out.push(
        add !== undefined && add > 0
          ? `Moc slabé — pro standard přidej ${add}× ${cheap ?? 'miniony'}, nebo encounter slouč s jiným.`
          : 'Moc slabé — zvaž přidat miniony nebo encounter sloučit s jiným.'
      )
      break
    }
    case 'easy': {
      const add = additionsToReach(entries, levels, 'medium')
      out.push(
        add !== undefined && add > 0
          ? `Lehké — pro standard přidej ${add}× ${cheap ?? 'miniony'}.`
          : 'Lehké — pro standardní obtížnost přidej miniony.'
      )
      break
    }
    case 'medium':
      out.push('Sedí na standard — žádná úprava není potřeba.')
      break
    case 'hard': {
      const rem = removalsToReach(entries, levels, 'medium')
      out.push(
        rem !== undefined && rem > 0
          ? `Těžké — pro standard uber ${rem} enemy (${cheap ?? 'nejslabší'}).`
          : 'Těžké — zvaž ubrat enemy nebo oslabit statblocky.'
      )
      break
    }
    case 'deadly': {
      const rem = removalsToReach(entries, levels, 'medium')
      out.push(
        rem !== undefined && rem > 0
          ? `Deadly — zvaž předělat; pro standard uber ${rem} enemy (${cheap ?? 'nejslabší'}).`
          : 'Deadly — zvaž předělat (jediné silné monstrum: zvaž slabší reskin nebo víc akcí pro party).'
      )
      break
    }
  }
  if (analysis.unknownXp.length > 0) {
    out.push(`Bez XP dat: ${analysis.unknownXp.join(', ')} — odhad je podhodnocený.`)
  }
  return out
}

export type VariantKind = 'easy' | 'medium' | 'deadly'

export const VARIANT_LABEL_CS: Record<VariantKind, string> = {
  easy: 'lehká',
  medium: 'standard',
  deadly: 'deadly'
}

function variantTargetXp(thresholds: XpThresholds, kind: VariantKind): number {
  switch (kind) {
    case 'easy':
      return (thresholds.easy + thresholds.medium) / 2
    case 'medium':
      return (thresholds.medium + thresholds.hard) / 2
    case 'deadly':
      return thresholds.deadly
  }
}

/**
 * Generate a difficulty variant of an encounter by adjusting monster counts.
 * Entries without XP data are copied unchanged (can't scale what we can't
 * measure). Unknown-entry counts never drop to zero.
 *
 * Algorithm: proportional scaling toward the target adjusted XP, then greedy
 * fine-tuning — add cheapest / remove cheapest until within ±15 % of target
 * (or no progress is possible). Always keeps at least one monster overall.
 */
export function generateVariant(
  entries: EncounterEntry[],
  levels: number[],
  kind: VariantKind
): { entries: EncounterEntry[]; analysis: EncounterAnalysis } {
  const thresholds = partyThresholds(levels)
  const target = variantTargetXp(thresholds, kind)
  const known = entries.filter((e) => e.xp !== undefined && e.xp > 0)
  // no XP data → nothing to scale, copy as-is
  if (known.length === 0) {
    const copy = entries.map((e) => ({ ...e }))
    return { entries: copy, analysis: analyzeEncounter(copy, levels) }
  }

  const rawNow = rawXpOf(entries)
  const multNow = encounterMultiplier(countedTotal(entries))
  const adjNow = rawNow * multNow

  const variant: EncounterEntry[] = entries.map((e) => ({ ...e }))
  if (adjNow > 0) {
    const ratio = target / adjNow
    for (const e of variant) {
      if (e.xp === undefined || e.xp <= 0) continue
      e.count = Math.max(0, Math.round(e.count * ratio))
    }
  }
  // guarantee at least one monster overall — keep the biggestXP kind alive
  const totalKnown = (): number => variant.reduce((s, e) => s + (e.xp !== undefined ? e.count : 0), 0)
  if (totalKnown() === 0) {
    const biggest = variant
      .filter((e) => e.xp !== undefined && e.xp > 0)
      .sort((a, b) => (b.xp ?? 0) - (a.xp ?? 0))[0]
    if (biggest) biggest.count = Math.max(1, biggest.count)
  }

  const adjOf = (): number => rawXpOf(variant) * encounterMultiplier(totalKnown())

  // greedy fine-tune toward ±15 % band of target
  for (let i = 0; i < 300; i++) {
    const adj = adjOf()
    if (adj >= target * 0.85 && adj <= target * 1.15) break
    if (adj < target * 0.85) {
      // add one of the cheapest known kind
      const cheapest = variant
        .filter((e) => e.xp !== undefined && e.xp > 0)
        .sort((a, b) => (a.xp ?? 0) - (b.xp ?? 0))[0]
      if (!cheapest) break
      // don't overshoot absurdly — if a single cheapest unit blows way past target and we're close, stop
      if (adj > target * 0.7 && (cheapest.xp ?? 0) > (target - adj) * 2) break
      cheapest.count += 1
    } else {
      // remove one of the cheapest kind that still has count > 0 (never the last monster)
      const removable = variant
        .filter((e) => e.xp !== undefined && e.count > 0)
        .sort((a, b) => (a.xp ?? 0) - (b.xp ?? 0))[0]
      if (!removable || totalKnown() <= 1) break
      removable.count -= 1
    }
  }
  return { entries: variant, analysis: analyzeEncounter(variant, levels) }
}

/** compact variant description for copying into a document, e.g. `4× Skeleton` */
export function variantToMarkdownRows(entries: EncounterEntry[]): string[] {
  return entries.filter((e) => e.count > 0).map((e) => `| ${e.count}× ${e.name} |`)
}
