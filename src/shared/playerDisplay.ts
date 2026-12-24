import type { PlayerCharacter } from './types'

export interface PlayerDisplayRequest {
  campaignId: string
  title: string
  imageRel?: string
  showParty: boolean
}

export interface PlayerDisplayCharacter {
  name: string
  hp: number
  maxHp: number
}

export interface PlayerDisplaySnapshot {
  visible: boolean
  title: string
  imagePath: string | null
  characters: PlayerDisplayCharacter[]
}

export function projectPartyForPlayers(
  characters: readonly PlayerCharacter[]
): PlayerDisplayCharacter[] {
  return characters.map(({ name, hp, maxHp }) => {
    const boundedMaxHp = Number.isFinite(maxHp) ? Math.max(1, Math.trunc(maxHp)) : 1
    const boundedHp = Number.isFinite(hp) ? Math.max(0, Math.min(Math.trunc(hp), boundedMaxHp)) : 0
    return { name: name.slice(0, 120), hp: boundedHp, maxHp: boundedMaxHp }
  })
}

export type PlayerDisplayRequestResult =
  | { ok: true; request: PlayerDisplayRequest }
  | { ok: false; error: string }

export function parsePlayerDisplayRequest(value: unknown): PlayerDisplayRequestResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Neplatný požadavek na hráčskou obrazovku.' }
  }

  const record = value as Record<string, unknown>
  const campaignId =
    typeof record.campaignId === 'string' ? record.campaignId.trim() : ''
  const rawTitle = typeof record.title === 'string' ? record.title : ''
  const title = rawTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)
  const imageRel = typeof record.imageRel === 'string' ? record.imageRel.trim() : undefined

  if (!campaignId || campaignId.length > 200 || /[\u0000-\u001f\u007f]/.test(campaignId)) {
    return { ok: false, error: 'Vyber platnou kampaň.' }
  }
  if (!title) return { ok: false, error: 'Název zobrazení nesmí být prázdný.' }
  if (record.showParty !== undefined && typeof record.showParty !== 'boolean') {
    return { ok: false, error: 'Neplatné nastavení zobrazení družiny.' }
  }
  if (
    imageRel !== undefined &&
    (!imageRel ||
      imageRel.length > 512 ||
      imageRel.startsWith('/') ||
      imageRel.includes('\\') ||
      imageRel.split('/').some((part) => part === '..' || part === '.') ||
      /[\u0000-\u001f\u007f]/.test(imageRel))
  ) {
    return { ok: false, error: 'Cesta k obrázku není platná.' }
  }

  return {
    ok: true,
    request: {
      campaignId,
      title,
      ...(imageRel ? { imageRel } : {}),
      showParty: record.showParty === true
    }
  }
}

