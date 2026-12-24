import type { PlayerCharacter, PcItem } from './types'

export const PARTY_BACKUP_FORMAT = 'dmapp-party'
export const PARTY_BACKUP_VERSION = 1

export interface PartyBackupItem {
  item: string
  note: string
  attuned: boolean
}

export type PartyBackupCharacter = Omit<PlayerCharacter, 'id' | 'campaign'> & {
  items: PartyBackupItem[]
}

export interface PartyBackup {
  format: typeof PARTY_BACKUP_FORMAT
  version: typeof PARTY_BACKUP_VERSION
  exportedAt: string
  characters: PartyBackupCharacter[]
}

export interface PartyBackupResult {
  ok: boolean
  error?: string
  backup?: PartyBackup
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

const boundedInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max

function validJsonObject(value: unknown, maxLength: number): value is string {
  if (!boundedString(value, maxLength)) return false
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed)
  } catch {
    return false
  }
}

function validConditions(value: unknown): value is string {
  if (!boundedString(value, 4096)) return false
  try {
    const parsed: unknown = JSON.parse(value)
    return (
      Array.isArray(parsed) &&
      parsed.length <= 100 &&
      parsed.every((entry) => typeof entry === 'string' && entry.length <= 120)
    )
  } catch {
    return false
  }
}

export function createPartyBackup(
  characters: PlayerCharacter[],
  itemsByCharacter: Map<number, PcItem[]>,
  exportedAt = new Date().toISOString()
): PartyBackup {
  return {
    format: PARTY_BACKUP_FORMAT,
    version: PARTY_BACKUP_VERSION,
    exportedAt,
    characters: characters.map(({ id, campaign: _campaign, ...character }) => ({
      ...character,
      items: (itemsByCharacter.get(id) ?? []).map(({ item, note, attuned }) => ({
        item,
        note,
        attuned: attuned !== 0
      }))
    }))
  }
}

export function parsePartyBackup(value: unknown): PartyBackupResult {
  if (!isRecord(value) || value.format !== PARTY_BACKUP_FORMAT || value.version !== PARTY_BACKUP_VERSION) {
    return { ok: false, error: 'Soubor není podporovaná záloha družiny DMApp.' }
  }
  if (!Array.isArray(value.characters) || value.characters.length > 100) {
    return { ok: false, error: 'Záloha musí obsahovat nejvýše 100 postav.' }
  }

  const characters: PartyBackupCharacter[] = []
  const seenNames = new Set<string>()
  for (const raw of value.characters) {
    if (!isRecord(raw)) return { ok: false, error: 'Záloha obsahuje neplatný záznam postavy.' }
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const foldedName = name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
    if (!name || name.length > 120 || seenNames.has(foldedName)) {
      return { ok: false, error: 'Jména postav musí být vyplněná a jedinečná.' }
    }
    seenNames.add(foldedName)

    if (
      !boundedString(raw.player, 120) ||
      !boundedString(raw.className, 120) ||
      !boundedInt(raw.level, 1, 1000) ||
      !boundedInt(raw.ac, -100, 1000) ||
      !boundedInt(raw.maxHp, 1, 1_000_000_000) ||
      !boundedInt(raw.hp, 0, raw.maxHp) ||
      !boundedInt(raw.dexMod, -100, 1000) ||
      !validJsonObject(raw.dataJson, 5_000_000) ||
      !boundedInt(raw.percBonus, -100, 1000) ||
      !boundedInt(raw.insBonus, -100, 1000) ||
      !boundedInt(raw.invBonus, -100, 1000) ||
      !boundedString(raw.languages, 2000) ||
      !validConditions(raw.conditions) ||
      !boundedString(raw.notes, 10_000) ||
      !Array.isArray(raw.items) ||
      raw.items.length > 500
    ) {
      return { ok: false, error: `Záloha postavy „${name}“ obsahuje neplatná nebo příliš velká data.` }
    }

    const items: PartyBackupItem[] = []
    let attunedCount = 0
    for (const rawItem of raw.items) {
      if (
        !isRecord(rawItem) ||
        !boundedString(rawItem.item, 300) ||
        !rawItem.item.trim() ||
        !boundedString(rawItem.note, 2000) ||
        typeof rawItem.attuned !== 'boolean'
      ) {
        return { ok: false, error: `Záloha postavy „${name}“ obsahuje neplatný předmět.` }
      }
      if (rawItem.attuned) attunedCount++
      items.push({
        item: rawItem.item.trim(),
        note: rawItem.note,
        attuned: rawItem.attuned
      })
    }
    if (attunedCount > 3) {
      return { ok: false, error: `Postava „${name}“ má více než 3 attunované předměty.` }
    }

    characters.push({
      name,
      player: raw.player,
      className: raw.className,
      level: raw.level,
      ac: raw.ac,
      maxHp: raw.maxHp,
      hp: raw.hp,
      dexMod: raw.dexMod,
      dataJson: raw.dataJson,
      percBonus: raw.percBonus,
      insBonus: raw.insBonus,
      invBonus: raw.invBonus,
      languages: raw.languages,
      conditions: raw.conditions,
      notes: raw.notes,
      items
    })
  }

  return {
    ok: true,
    backup: {
      format: PARTY_BACKUP_FORMAT,
      version: PARTY_BACKUP_VERSION,
      exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt.slice(0, 40) : '',
      characters
    }
  }
}
