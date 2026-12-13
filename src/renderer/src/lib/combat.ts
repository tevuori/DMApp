import type {
  Combatant,
  CombatCommit,
  CombatEvent,
  CombatState,
  MonsterStatblock,
  PlayerCharacter
} from '../../../shared/types'
import { parsePcConditions } from '../../../shared/partyMath'
import { parsePcSheetData } from '../../../shared/pcSheet'

export type CombatMutation = CombatCommit

export interface DamageOutcome {
  combatant: Combatant
  hpBefore: number
  hpAfter: number
  tempBefore: number
  tempAfter: number
  hpDamage: number
  tempDamage: number
}

export interface HealOutcome {
  combatant: Combatant
  hpBefore: number
  hpAfter: number
  healed: number
}

export interface FlatMonsterAction {
  /** optional stable identity for action rows that do not come from a monster statblock */
  key?: string
  sectionTitle: string
  itemName: string
  text: string
  attack: NonNullable<MonsterStatblock['sections'][number]['items'][number]['attack']>
}

function isoNow(): string {
  return new Date().toISOString()
}

export function sortCombatants(combatants: Combatant[]): Combatant[] {
  return [...combatants].sort((a, b) => {
    const ai = a.initiative
    const bi = b.initiative
    if (ai !== null && bi !== null && ai !== bi) return bi - ai
    if (ai !== null && bi === null) return -1
    if (ai === null && bi !== null) return 1
    if (a.dexMod !== b.dexMod) return b.dexMod - a.dexMod
    return a.sortOrder - b.sortOrder
  })
}

/** Extract the numeric armor class from text such as `15 (natural armor)`. */
export function parseAc(acText?: string): number | undefined {
  const n = acText?.match(/\d+/)?.[0]
  return n ? Number(n) : undefined
}

export function applyDamage(c: Combatant, amount: number): DamageOutcome {
  const incoming = Math.max(0, Math.floor(amount))
  const tempBefore = c.tempHp
  const hpBefore = c.hp
  const tempDamage = Math.min(tempBefore, incoming)
  const hpDamage = Math.min(hpBefore, incoming - tempDamage)
  const tempAfter = tempBefore - tempDamage
  const hpAfter = hpBefore - hpDamage
  return {
    combatant: { ...c, tempHp: tempAfter, hp: hpAfter },
    hpBefore,
    hpAfter,
    tempBefore,
    tempAfter,
    hpDamage,
    tempDamage
  }
}

export function applyHealing(c: Combatant, amount: number): HealOutcome {
  const hpBefore = c.hp
  const hpAfter = Math.min(c.maxHp, hpBefore + Math.max(0, Math.floor(amount)))
  return {
    combatant: { ...c, hp: hpAfter },
    hpBefore,
    hpAfter,
    healed: hpAfter - hpBefore
  }
}

export function replaceCombatant(state: CombatState, next: Combatant): CombatState {
  return {
    ...state,
    combatants: state.combatants.map((c) => (c.id === next.id ? next : c)),
    updatedAt: isoNow()
  }
}

/**
 * Carry DB-minted HP truth-sync tokens into a newer optimistic renderer state.
 * Tokens are copied only when the optimistic HP already matches the canonical
 * HP. Copying a truth token onto a divergent HP value would falsely certify a
 * stale value as combat-originated truth on the next commit.
 */
export function mergeCombatHpSyncTokens(current: CombatState, canonical: CombatState): CombatState {
  if (current.id !== canonical.id) return current
  const canonicalById = new Map(canonical.combatants.map((c) => [c.id, c]))
  let changed = false
  const combatants = current.combatants.map((c) => {
    const committed = canonicalById.get(c.id)
    if (
      committed?.hpSyncRev === undefined ||
      c.hpSyncRev === committed.hpSyncRev ||
      c.hp !== committed.hp
    ) {
      return c
    }
    changed = true
    return { ...c, hpSyncRev: committed.hpSyncRev }
  })
  return changed ? { ...current, combatants } : current
}

function foldCombatantName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
}

/** Convert a full Družina PC row into a combat tracker combatant. */
export function combatantFromPc(
  pc: PlayerCharacter,
  sortOrder: number,
  id: string = crypto.randomUUID()
): Combatant {
  const maxHp = Math.max(1, Math.floor(pc.maxHp))
  const hp = Math.max(0, Math.min(maxHp, Math.floor(pc.hp)))
  const dexMod = Number.isFinite(pc.dexMod) ? Math.trunc(pc.dexMod) : 0
  const details = [
    pc.className ? `${pc.className} ${pc.level}` : `level ${pc.level}`,
    pc.player || ''
  ].filter(Boolean)
  return {
    id,
    pcId: pc.id,
    kind: 'pc',
    name: pc.name,
    initiative: null,
    dexMod,
    ac: pc.ac,
    maxHp,
    hp,
    tempHp: 0,
    conditions: parsePcConditions(pc.conditions),
    concentration: null,
    reactionUsed: false,
    defeated: hp === 0,
    note: details.join(' · '),
    sortOrder
  }
}

export interface PartyMergeResult {
  state: CombatState
  added: Combatant[]
}

/**
 * Add missing Družina PCs to a combat. Existing combatants win even when they
 * predate the pcId link — matching by folded PC name prevents duplicates.
 */
export function mergePartyCombatants(
  state: CombatState,
  pcs: PlayerCharacter[],
  makeId: () => string = () => crypto.randomUUID(),
  includePreviouslyLoaded = false
): PartyMergeResult {
  const pcsByName = new Map(pcs.map((pc) => [foldCombatantName(pc.name), pc]))
  const existingIds = new Set(
    state.combatants.map((c) => c.pcId).filter((id): id is number => id !== undefined)
  )
  const loadedIds = new Set(state.partyAutoLoadedIds ?? [])
  let changed = false

  // Backfill pcId on legacy PC combatants. Once linked, a deliberate removal can
  // be remembered without blocking later additions of genuinely new party members.
  const combatants = state.combatants.map((c) => {
    if (c.kind !== 'pc') return c
    const pc = c.pcId !== undefined
      ? pcs.find((x) => x.id === c.pcId)
      : pcsByName.get(foldCombatantName(c.name))
    if (!pc) return c
    loadedIds.add(pc.id)
    if (c.pcId !== undefined || existingIds.has(pc.id)) return c
    existingIds.add(pc.id)
    changed = true
    return { ...c, pcId: pc.id }
  })

  const existingNames = new Set(
    combatants.filter((c) => c.kind === 'pc').map((c) => foldCombatantName(c.name))
  )
  const missing = pcs.filter((pc) =>
    !existingIds.has(pc.id) &&
    !existingNames.has(foldCombatantName(pc.name)) &&
    (includePreviouslyLoaded || !loadedIds.has(pc.id))
  )

  let sortOrder = Math.max(-1, ...combatants.map((c) => c.sortOrder)) + 1
  const added = missing.map((pc) => {
    loadedIds.add(pc.id)
    return combatantFromPc(pc, sortOrder++, makeId())
  })
  const autoLoadedIds = [...loadedIds].sort((a, b) => a - b)
  const previousAutoLoadedIds = [...(state.partyAutoLoadedIds ?? [])].sort((a, b) => a - b)
  const autoLoadedChanged = autoLoadedIds.length !== previousAutoLoadedIds.length ||
    autoLoadedIds.some((id, i) => id !== previousAutoLoadedIds[i])

  if (!changed && !added.length && !autoLoadedChanged) return { state, added: [] }
  return {
    state: {
      ...state,
      partyAutoLoadedIds: autoLoadedIds,
      combatants: [...combatants, ...added],
      updatedAt: isoNow()
    },
    added
  }
}

export function makeEvent(
  state: CombatState,
  kind: CombatEvent['kind'],
  text: string,
  extra: Partial<Pick<CombatEvent, 'actor' | 'target' | 'round' | 'dataJson'>> = {}
): Omit<CombatEvent, 'id' | 'ts'> {
  return {
    clientId: crypto.randomUUID(),
    combatId: state.id,
    campaign: state.campaign,
    fileRel: state.fileRel,
    round: extra.round ?? state.round,
    kind,
    actor: extra.actor ?? '',
    target: extra.target ?? '',
    text,
    dataJson: extra.dataJson ?? '{}'
  }
}


export interface AttackRollInfo {
  attackName: string
  expression?: string
  detail?: string
  total?: number
  ac?: number
  hit: boolean | null
  noAttackRoll?: boolean
}

export function makeAttackEvent(
  state: CombatState,
  actor: string,
  target: string,
  info: AttackRollInfo
): Omit<CombatEvent, 'id' | 'ts'> {
  const text = info.noAttackRoll
    ? `${actor} používá ${info.attackName} na ${target} (bez hodu na zásah)`
    : `${actor} útočí ${info.attackName} na ${target}: ${info.total}${info.ac !== undefined ? ` vs AC ${info.ac}` : ''} — ${
        info.hit === null ? 'bez AC cíle' : info.hit ? 'zásah' : 'minul'
      }`
  return makeEvent(state, 'attack', text, {
    actor,
    target,
    dataJson: JSON.stringify(info)
  })
}

export function makeAttackDamageEvent(
  state: CombatState,
  actor: string,
  target: string,
  attackName: string,
  total: number,
  types: string,
  details: string[],
  out: DamageOutcome,
  crit = false
): Omit<CombatEvent, 'id' | 'ts'> {
  return makeEvent(
    state,
    'damage',
    `${target} dostává ${total} ${types}${crit ? ' (krit)' : ''} — ${details.join('; ')} (temp ${out.tempBefore}→${out.tempAfter}, HP ${out.hpBefore}→${out.hpAfter})`,
    {
      actor,
      target,
      dataJson: JSON.stringify({
        attackName,
        crit,
        total,
        details,
        hpBefore: out.hpBefore,
        hpAfter: out.hpAfter,
        tempBefore: out.tempBefore,
        tempAfter: out.tempAfter
      })
    }
  )
}

export function startCombat(input: CombatState): CombatMutation {
  if (input.status === 'active' || input.status === 'finished') return { state: input, events: [] }
  const combatants = sortCombatants(input.combatants).map((c) => ({ ...c }))
  const first = combatants[0]
  const state: CombatState = {
    ...input,
    combatants,
    status: 'active',
    round: 1,
    activeId: first?.id ?? null,
    updatedAt: isoNow()
  }
  const names = combatants.map((c) => c.name).join(', ')
  const events = [
    makeEvent(state, 'combat-start', `Kolo 1 — boj začal: ${names}`, { round: 1 }),
    makeEvent(state, 'round-start', 'Kolo 1 začalo', { round: 1 })
  ]
  if (first) {
    events.push(makeEvent(state, 'turn-start', `${first.name} je na tahu`, { actor: first.name, round: 1 }))
  }
  return { state, events }
}

export function advanceTurn(input: CombatState): CombatMutation {
  const ordered = sortCombatants(input.combatants)
  if (ordered.length === 0 || input.status !== 'active') return { state: input, events: [] }
  const foundIdx = ordered.findIndex((c) => c.id === input.activeId)
  const idx = foundIdx >= 0 ? foundIdx : -1
  const wrapped = idx >= ordered.length - 1
  const next = ordered[wrapped ? 0 : idx + 1]
  const round = input.round + (wrapped ? 1 : 0)
  const wasReactionUsed = next.reactionUsed
  const combatants = input.combatants.map((c) =>
    c.id === next.id && c.reactionUsed ? { ...c, reactionUsed: false } : c
  )
  const state: CombatState = {
    ...input,
    combatants,
    round,
    activeId: next.id,
    updatedAt: isoNow()
  }
  const events: CombatMutation['events'] = []
  if (wrapped) events.push(makeEvent(state, 'round-start', `Kolo ${round} začalo`, { round }))
  if (wasReactionUsed) {
    events.push(
      makeEvent(state, 'reaction', `${next.name} má znovu reakci`, { actor: next.name, round })
    )
  }
  events.push(makeEvent(state, 'turn-start', `${next.name} je na tahu`, { actor: next.name, round }))
  return { state, events }
}

export function endCombat(input: CombatState): CombatMutation {
  if (input.status === 'finished') return { state: input, events: [] }
  const state: CombatState = { ...input, status: 'finished', updatedAt: isoNow() }
  return {
    state,
    events: [makeEvent(state, 'combat-end', `Boj skončil po ${input.round} kolech`)]
  }
}

export function flattenMonsterActions(statblock: MonsterStatblock): FlatMonsterAction[] {
  const out: FlatMonsterAction[] = []
  for (const section of statblock.sections) {
    for (const item of section.items) {
      if (item.attack) {
        out.push({
          sectionTitle: section.title,
          itemName: item.name,
          text: item.text,
          attack: item.attack
        })
      }
    }
  }
  return out
}

/** Quick actions belong only to NPC/monster turns. Players roll their own dice;
 * a PC turn should stay in manual-result mode even if stale data ever supplied a statblock. */
export function combatantActions(actor: Combatant | null | undefined): FlatMonsterAction[] {
  if (!actor || actor.kind === 'pc' || !actor.statblock) return []
  return flattenMonsterActions(actor.statblock)
}

/** Adapt normalized attacks from pc.data_json to the same quick-action UI model as monster attacks. */
export function pcAttacksAsActions(pc: PlayerCharacter | null | undefined): FlatMonsterAction[] {
  if (!pc) return []
  return parsePcSheetData(pc.dataJson).attacks.map((attack, index) => {
    const text = [attack.damageText, attack.notes].filter(Boolean).join(' — ')
    return {
      key: `pc:${pc.id}:${index}:${attack.name}`,
      sectionTitle: 'Útoky postavy',
      itemName: attack.name,
      text: text || 'útok z character sheetu',
      attack: {
        name: attack.name,
        kind: 'útok postavy',
        toHit: attack.toHit,
        target: 'one target',
        damage: attack.damage,
        text: text || attack.name
      }
    }
  })
}

/** "2d6+3" with doubled dice count for crit → "4d6+3". */
export function critDiceExpr(expr: string): string {
  return expr.replace(/(\d+)d(\d+)/g, (_m, n, s) => `${parseInt(n, 10) * 2}d${s}`)
}

export function formatCombatLog(events: CombatEvent[], combatName: string): string {
  const byRound = new Map<number, CombatEvent[]>()
  for (const ev of events) {
    const arr = byRound.get(ev.round) ?? []
    arr.push(ev)
    byRound.set(ev.round, arr)
  }
  const lines = [`## Combat log — ${combatName}`, '']
  for (const round of [...byRound.keys()].sort((a, b) => a - b)) {
    lines.push(round > 0 ? `### Kolo ${round}` : '### Příprava')
    for (const ev of byRound.get(round) ?? []) lines.push(`- ${ev.text}`)
    lines.push('')
  }
  return lines.join('\n').trimEnd() + '\n'
}
