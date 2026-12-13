// Tolerant character-sheet JSON parsing shared by combat and party UI.
// The stored pc.data_json payload is user/imported data, so every accessor here
// fails soft: malformed fragments are omitted rather than breaking combat.

import type {
  DamagePart,
  PcAbilityKey,
  PcSheetAttack,
  PcSheetData,
  PcSheetSpellcasting
} from './types'

const ABILITY_KEYS: PcAbilityKey[] = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA']

export function emptyPcSheetData(): PcSheetData {
  return {
    abilities: {},
    savingThrows: {},
    passive: {},
    speed: {},
    attacks: [],
    features: [],
    senses: [],
    defenses: [],
    spellcasting: null,
    currency: {}
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return undefined
}

/** Parse integer-ish signed modifiers: 4, '+4' and '-1' are all valid. */
export function parseSignedNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value !== 'string') return undefined
  const match = value.trim().match(/^([+-]?\d+)$/)
  return match ? Number(match[1]) : undefined
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => cleanString(item))
    .filter((item): item is string => !!item)
}

function numberRecord(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value)) {
    const n = finiteNumber(raw)
    if (n !== undefined) out[key] = n
  }
  return out
}

function abilityRecord(value: unknown): Partial<Record<PcAbilityKey, number>> {
  if (!isRecord(value)) return {}
  const out: Partial<Record<PcAbilityKey, number>> = {}
  for (const key of ABILITY_KEYS) {
    const raw = value[key] ?? value[key.toLowerCase()]
    const n = finiteNumber(raw)
    if (n !== undefined) out[key] = n
  }
  return out
}

function normalizeDamageExpr(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '')
  if (/^(?:\d*)d\d+(?:[+-]\d+)?$/i.test(compact)) {
    return compact.replace(/^d/i, '1d')
  }
  if (/^[+-]?\d+$/.test(compact)) return String(Number(compact))
  return null
}

function parseDamageSegment(segment: string): DamagePart | null {
  const match = segment
    .trim()
    .match(/^((?:\d*)d\d+(?:\s*[+-]\s*\d+)?|[+-]?\d+)(?:\s+([\p{L}][\p{L}’' -]*))?$/u)
  if (!match) return null
  const expr = normalizeDamageExpr(match[1])
  if (!expr) return null
  const type = (match[2] ?? 'damage').trim().replace(/\s+damage$/i, '') || 'damage'
  return { expr, type }
}

/**
 * Parse D&D Beyond-style damage text. Handles dice expressions with modifiers
 * (`1d8+2 Slashing`) and deterministic flat damage (`3 Bludgeoning`). Multiple
 * clauses separated by comma/semicolon/"plus" become separate damage parts.
 */
export function parsePcDamageParts(text: string): DamagePart[] {
  const clean = text.trim()
  if (!clean) return []
  const pieces = clean.split(/\s*(?:,|;|\.\s+|\s+plus\s+|\s+and\s+)\s*/iu)
  return pieces
    .map((piece) => parseDamageSegment(piece))
    .filter((part): part is DamagePart => !!part)
}

function damageFromUnknown(value: unknown): { parts: DamagePart[]; text: string } {
  if (typeof value === 'string') {
    return { parts: parsePcDamageParts(value), text: value.trim() }
  }
  if (!Array.isArray(value)) return { parts: [], text: '' }
  const parts: DamagePart[] = []
  const labels: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(...parsePcDamageParts(item))
      if (item.trim()) labels.push(item.trim())
      continue
    }
    if (!isRecord(item)) continue
    const rawExpr = cleanString(item.expr) ?? cleanString(item.expression)
    const expr = rawExpr ? normalizeDamageExpr(rawExpr) : null
    if (!expr) continue
    const type = cleanString(item.type) ?? 'damage'
    parts.push({ expr, type })
    labels.push(`${expr} ${type}`)
  }
  return { parts, text: labels.join(' plus ') }
}

function attackFromUnknown(value: unknown, index: number): PcSheetAttack | null {
  if (typeof value === 'string') {
    const name = cleanString(value)
    return name ? { name, damage: [], damageText: '', notes: '' } : null
  }
  if (!isRecord(value)) return null
  const name =
    cleanString(value.name) ??
    cleanString(value.attack) ??
    cleanString(value.weapon) ??
    cleanString(value.title) ??
    `Útok ${index + 1}`
  const hitRaw = value.hit ?? value.toHit ?? value.attackBonus
  const hitText =
    typeof hitRaw === 'string' || typeof hitRaw === 'number' ? String(hitRaw).trim() : undefined
  const damageValue = value.damage ?? value.damageText ?? value.dmg
  const damage = damageFromUnknown(damageValue)
  const notes =
    cleanString(value.notes) ??
    cleanString(value.properties) ??
    cleanString(value.text) ??
    cleanString(value.description) ??
    ''
  return {
    name,
    toHit: parseSignedNumber(hitRaw),
    hitText: hitText || undefined,
    damage: damage.parts,
    damageText: damage.text,
    notes
  }
}

function spellcastingFromUnknown(value: unknown): PcSheetSpellcasting | null {
  if (!isRecord(value)) return null
  const commonListKeys = new Set(['cantrips', 'level1', 'alwaysPrepared', 'listedSpells', 'sources'])
  const otherLists: Record<string, string[]> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!Array.isArray(raw) || commonListKeys.has(key)) continue
    const list = stringList(raw)
    if (list.length) otherLists[key] = list
  }
  return {
    ability: cleanString(value.ability)?.toUpperCase(),
    saveDC: finiteNumber(value.saveDC),
    attackBonus: parseSignedNumber(value.attackBonus),
    source: cleanString(value.source),
    slots: numberRecord(value.slots),
    cantrips: stringList(value.cantrips),
    level1: stringList(value.level1),
    alwaysPrepared: stringList(value.alwaysPrepared),
    listedSpells: stringList(value.listedSpells),
    sources: stringList(value.sources),
    otherLists,
    spellListNote: cleanString(value.spellListNote)
  }
}

/** Safely parse pc.data_json; invalid JSON yields the empty normalized shape. */
export function parsePcSheetData(json: string | null | undefined): PcSheetData {
  if (!json?.trim()) return emptyPcSheetData()
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return emptyPcSheetData()
  }
  if (!isRecord(parsed)) return emptyPcSheetData()

  const attacks = Array.isArray(parsed.attacks)
    ? parsed.attacks
        .map((attack, index) => attackFromUnknown(attack, index))
        .filter((attack): attack is PcSheetAttack => !!attack)
    : []

  return {
    source: isRecord(parsed.source) ? parsed.source : undefined,
    species: cleanString(parsed.species),
    lineage: cleanString(parsed.lineage),
    background: cleanString(parsed.background),
    subclass: cleanString(parsed.subclass),
    abilities: abilityRecord(parsed.abilities),
    savingThrows: abilityRecord(parsed.savingThrows),
    passive: numberRecord(parsed.passive),
    speed: numberRecord(parsed.speed),
    proficiencyBonus: finiteNumber(parsed.proficiencyBonus),
    initiative: parseSignedNumber(parsed.initiative) ?? finiteNumber(parsed.initiative),
    hitDice: cleanString(parsed.hitDice),
    attacks,
    // The production PDF importer stores feature rows as keyFeatures; accept
    // both names and dedupe if a hybrid payload contains each of them.
    features: [...new Set([...stringList(parsed.features), ...stringList(parsed.keyFeatures)])],
    senses: stringList(parsed.senses),
    defenses: stringList(parsed.defenses),
    spellcasting: spellcastingFromUnknown(parsed.spellcasting),
    currency: numberRecord(parsed.currency),
    inventoryNote: cleanString(parsed.inventoryNote),
    unarmedStrikeNote: cleanString(parsed.unarmedStrikeNote)
  }
}
