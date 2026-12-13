import { describe, expect, it } from 'vitest'
import type { Combatant, CombatState, MonsterStatblock, PlayerCharacter } from '../../../shared/types'
import { dexInitiativeExpr } from './combatImport'
import {
  advanceTurn,
  applyDamage,
  applyHealing,
  combatantActions,
  combatantFromPc,
  critDiceExpr,
  endCombat,
  makeAttackDamageEvent,
  makeAttackEvent,
  formatCombatLog,
  mergeCombatHpSyncTokens,
  mergePartyCombatants,
  sortCombatants,
  startCombat
} from './combat'

function combatant(overrides: Partial<Combatant> = {}): Combatant {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    kind: 'pc',
    name: 'Test',
    initiative: null,
    dexMod: 0,
    maxHp: 10,
    hp: 10,
    tempHp: 0,
    conditions: [],
    concentration: null,
    reactionUsed: false,
    defeated: false,
    sortOrder: 0,
    ...overrides
  }
}

function statblock(): MonsterStatblock {
  return {
    slug: 'goblin',
    name: 'Goblin',
    typeLine: 'small humanoid',
    ac: '15',
    hp: 7,
    hpFormula: '2d6',
    speed: '30 ft.',
    abilities: {},
    extras: [],
    sections: [{
      title: 'Actions',
      items: [{
        name: 'Scimitar',
        text: 'Melee Weapon Attack: +4 to hit. Hit: 5 slashing damage.',
        attack: {
          name: 'Scimitar',
          kind: 'Melee Weapon Attack',
          toHit: 4,
          target: 'one target',
          damage: [{ expr: '1d6+2', type: 'slashing' }],
          text: 'Melee Weapon Attack: +4 to hit. Hit: 5 slashing damage.'
        }
      }]
    }],
    description: '',
    sourceUrl: ''
  }
}

function combatState(combatants: Combatant[], overrides: Partial<CombatState> = {}): CombatState {
  const ts = '2026-01-01T00:00:00.000Z'
  return {
    id: 'combat-1',
    campaign: 'c1',
    fileRel: 'session.md',
    name: 'Test combat',
    status: 'setup',
    round: 0,
    activeId: null,
    combatants,
    createdAt: ts,
    updatedAt: ts,
    ...overrides
  }
}

function pc(overrides: Partial<PlayerCharacter> = {}): PlayerCharacter {
  return {
    id: 7,
    campaign: 'c1',
    name: 'Áša',
    player: 'Terka',
    className: 'klerik',
    level: 4,
    ac: 17,
    maxHp: 31,
    hp: 24,
    dexMod: 3,
    dataJson: '{}',
    percBonus: 2,
    insBonus: 3,
    invBonus: 1,
    languages: 'společná',
    conditions: '["otupělá"]',
    notes: '',
    ...overrides
  }
}

describe('turn action selection', () => {
  it('keeps automatic attack presets for monsters but suppresses them for PCs', () => {
    const monster = combatant({ kind: 'monster', name: 'Goblin', statblock: statblock() })
    const player = combatant({ kind: 'pc', name: 'Áša', statblock: statblock() })
    expect(combatantActions(monster).map((a) => a.attack.name)).toEqual(['Scimitar'])
    expect(combatantActions(player)).toEqual([])
    expect(combatantActions(combatant({ kind: 'npc', name: 'Strážný' }))).toEqual([])
  })
})

describe('party combatant import', () => {
  it('creates a PC combatant with HP, AC, conditions and a stable pcId link', () => {
    const c = combatantFromPc(pc(), 3, 'pc-combatant')
    expect(c).toMatchObject({
      id: 'pc-combatant',
      pcId: 7,
      kind: 'pc',
      name: 'Áša',
      initiative: null,
      dexMod: 3,
      ac: 17,
      maxHp: 31,
      hp: 24,
      tempHp: 0,
      conditions: ['otupělá'],
      defeated: false,
      sortOrder: 3
    })
    expect(c.note).toContain('klerik 4')
    expect(c.note).toContain('Terka')
    expect(dexInitiativeExpr(c.dexMod)).toBe('1d20+3')
  })

  it('merges only missing party members and matches legacy rows by folded name', () => {
    const legacy = combatant({ id: 'legacy', kind: 'pc', name: 'asa', sortOrder: 0 })
    const otherPc = pc({ id: 8, name: 'Bruno', conditions: '[]' })
    const out = mergePartyCombatants(combatState([legacy]), [pc(), otherPc], () => 'new-id')
    expect(out.added).toHaveLength(1)
    expect(out.added[0]).toMatchObject({ id: 'new-id', pcId: 8, name: 'Bruno', sortOrder: 1 })
    expect(out.state.combatants.map((c) => c.name)).toEqual(['asa', 'Bruno'])
    expect(out.state.combatants[0].pcId).toBe(7)
    expect(out.state.partyAutoLoadedIds).toEqual([7, 8])

    const again = mergePartyCombatants(out.state, [pc(), otherPc], () => 'another-id')
    expect(again.added).toEqual([])
    expect(again.state).toBe(out.state)
  })

  it('marks a fully matching legacy party as auto-loaded without duplicating it', () => {
    const legacy = combatant({ id: 'legacy', kind: 'pc', name: 'asa', sortOrder: 0 })
    const out = mergePartyCombatants(combatState([legacy]), [pc()], () => 'unused')
    expect(out.added).toEqual([])
    expect(out.state.partyAutoLoadedIds).toEqual([7])
    expect(out.state.combatants).toHaveLength(1)
  })


  it('does not re-add deliberately removed PCs, but still auto-adds newly created party members', () => {
    const first = mergePartyCombatants(combatState([]), [pc()], () => 'asa-combatant')
    const removedState: CombatState = { ...first.state, combatants: [] }
    const bruno = pc({ id: 8, name: 'Bruno', conditions: '[]' })

    const automatic = mergePartyCombatants(removedState, [pc(), bruno], () => 'bruno-combatant')
    expect(automatic.added.map((c) => c.name)).toEqual(['Bruno'])
    expect(automatic.state.partyAutoLoadedIds).toEqual([7, 8])

    const forced = mergePartyCombatants(removedState, [pc()], () => 'asa-again', true)
    expect(forced.added.map((c) => c.name)).toEqual(['Áša'])
  })
})

describe('applyDamage', () => {
  it('consumes temporary HP before normal HP and clamps at zero', () => {
    const c = combatant({ hp: 14, maxHp: 14, tempHp: 2 })
    const out = applyDamage(c, 5)
    expect(out.tempBefore).toBe(2)
    expect(out.tempAfter).toBe(0)
    expect(out.hpBefore).toBe(14)
    expect(out.hpAfter).toBe(11)
    expect(out.tempDamage).toBe(2)
    expect(out.hpDamage).toBe(3)
    expect(out.combatant.tempHp).toBe(0)
    expect(out.combatant.hp).toBe(11)

    const lethal = applyDamage(out.combatant, 99)
    expect(lethal.combatant.hp).toBe(0)
    expect(lethal.hpDamage).toBe(11)
  })

  it('does not touch HP when temporary HP absorbs all damage', () => {
    const out = applyDamage(combatant({ hp: 8, tempHp: 4 }), 3)
    expect(out.combatant.tempHp).toBe(1)
    expect(out.combatant.hp).toBe(8)
    expect(out.hpDamage).toBe(0)
  })
})

describe('applyHealing', () => {
  it('clamps healing at max HP', () => {
    const out = applyHealing(combatant({ hp: 8, maxHp: 10 }), 7)
    expect(out.hpAfter).toBe(10)
    expect(out.healed).toBe(2)
    expect(out.combatant.hp).toBe(10)
  })
})

describe('mergeCombatHpSyncTokens', () => {
  it('injects canonical sync tokens only when optimistic HP already matches canonical truth', () => {
    const canonical = combatState([
      combatant({ id: 'matching', hp: 12, hpSyncRev: 42, sortOrder: 0 }),
      combatant({ id: 'divergent', hp: 12, hpSyncRev: 42, sortOrder: 1 })
    ])
    const optimistic = combatState([
      combatant({ id: 'matching', hp: 12, hpSyncRev: undefined, sortOrder: 0 }),
      combatant({ id: 'divergent', hp: 6, hpSyncRev: undefined, sortOrder: 1 })
    ])
    const merged = mergeCombatHpSyncTokens(optimistic, canonical)
    expect(merged.combatants[0]).toMatchObject({ hp: 12, hpSyncRev: 42 })
    expect(merged.combatants[1]).toMatchObject({ hp: 6, hpSyncRev: undefined })
    expect(mergeCombatHpSyncTokens(combatState([], { id: 'other' }), canonical).id).toBe('other')
  })
})

describe('sortCombatants', () => {
  it('sorts initiative descending, then dex modifier, then insertion order, with null initiatives last', () => {
    const late = combatant({ id: 'late', name: 'late', initiative: null, dexMod: 9, sortOrder: 0 })
    const lowDex = combatant({ id: 'lowDex', initiative: 15, dexMod: 1, sortOrder: 1 })
    const highDex = combatant({ id: 'highDex', initiative: 15, dexMod: 3, sortOrder: 2 })
    const best = combatant({ id: 'best', initiative: 20, dexMod: 0, sortOrder: 3 })
    expect(sortCombatants([late, lowDex, highDex, best]).map((c) => c.id)).toEqual([
      'best',
      'highDex',
      'lowDex',
      'late'
    ])
  })
})

describe('turn state machine', () => {
  it('starts combat at round 1 with the first sorted combatant and start events', () => {
    const a = combatant({ id: 'a', name: 'A', initiative: 10, sortOrder: 0 })
    const b = combatant({ id: 'b', name: 'B', initiative: 18, sortOrder: 1 })
    const out = startCombat(combatState([a, b]))
    expect(out.state.status).toBe('active')
    expect(out.state.round).toBe(1)
    expect(out.state.activeId).toBe('b')
    expect(out.state.combatants.map((c) => c.id)).toEqual(['b', 'a'])
    expect(out.events.map((e) => e.kind)).toEqual(['combat-start', 'round-start', 'turn-start'])
    expect(out.events[0].text).toContain('B, A')
  })

  it('start/end transitions are idempotent at the mutation-state-machine level', () => {
    const started = startCombat(combatState([combatant({ initiative: 10 })], { status: 'active', round: 1 }))
    expect(started.events).toEqual([])
    const finished = endCombat(combatState([], { status: 'finished' }))
    expect(finished.events).toEqual([])
    expect(finished.state.status).toBe('finished')
  })

  it('increments round only when initiative wraps', () => {
    const a = combatant({ id: 'a', name: 'A', initiative: 20, sortOrder: 0 })
    const b = combatant({ id: 'b', name: 'B', initiative: 10, sortOrder: 1 })
    const started = startCombat(combatState([a, b])).state
    const second = advanceTurn(started)
    expect(second.state.activeId).toBe('b')
    expect(second.state.round).toBe(1)
    expect(second.events.some((e) => e.kind === 'round-start')).toBe(false)

    const wrapped = advanceTurn(second.state)
    expect(wrapped.state.activeId).toBe('a')
    expect(wrapped.state.round).toBe(2)
    expect(wrapped.events.some((e) => e.kind === 'round-start' && e.text === 'Kolo 2 začalo')).toBe(true)
  })

  it('selects the first combatant when activeId is missing', () => {
    const a = combatant({ id: 'a', initiative: 20, sortOrder: 0 })
    const b = combatant({ id: 'b', initiative: 10, sortOrder: 1 })
    const out = advanceTurn(combatState([a, b], { status: 'active', round: 3, activeId: null }))
    expect(out.state.activeId).toBe('a')
    expect(out.state.round).toBe(3)
  })

  it('resets reaction at the beginning of that combatant’s turn', () => {
    const a = combatant({ id: 'a', name: 'A', initiative: 20, reactionUsed: true, sortOrder: 0 })
    const b = combatant({ id: 'b', name: 'B', initiative: 10, sortOrder: 1 })
    const started = startCombat(combatState([a, b])).state
    const toB = advanceTurn(started)
    expect(toB.state.combatants.find((c) => c.id === 'a')?.reactionUsed).toBe(true)
    const backToA = advanceTurn(toB.state)
    expect(backToA.state.activeId).toBe('a')
    expect(backToA.state.combatants.find((c) => c.id === 'a')?.reactionUsed).toBe(false)
    expect(backToA.events.some((e) => e.kind === 'reaction')).toBe(true)
  })
})


describe('attack and damage events', () => {
  it('records round, actor, target and hit verdict for attack rolls', () => {
    const state = combatState([], { status: 'active', round: 2 })
    const ev = makeAttackEvent(state, 'Goblin 1', 'Arwen', {
      attackName: 'Scimitar',
      expression: '1d20+4',
      total: 18,
      detail: '[14] +4',
      ac: 15,
      hit: true
    })
    expect(ev.round).toBe(2)
    expect(ev.actor).toBe('Goblin 1')
    expect(ev.target).toBe('Arwen')
    expect(ev.text).toBe('Goblin 1 útočí Scimitar na Arwen: 18 vs AC 15 — zásah')
    expect(JSON.parse(ev.dataJson ?? '{}')).toMatchObject({ attackName: 'Scimitar', total: 18, hit: true })
  })

  it('records damage type, roll details and exact HP transition', () => {
    const target = combatant({ name: 'Arwen', hp: 14, maxHp: 14, tempHp: 2 })
    const out = applyDamage(target, 7)
    const state = combatState([target], { status: 'active', round: 2 })
    const ev = makeAttackDamageEvent(
      state,
      'Goblin 1',
      'Arwen',
      'Scimitar',
      7,
      'slashing',
      ['7 slashing (1d6+2 [5] +2)'],
      out
    )
    expect(ev.round).toBe(2)
    expect(ev.actor).toBe('Goblin 1')
    expect(ev.target).toBe('Arwen')
    expect(ev.text).toContain('7 slashing')
    expect(ev.text).toContain('temp 2→0')
    expect(ev.text).toContain('HP 14→9')
    expect(JSON.parse(ev.dataJson ?? '{}')).toMatchObject({ hpBefore: 14, hpAfter: 9, tempBefore: 2, tempAfter: 0 })
  })
})


describe('formatCombatLog', () => {
  it('groups setup events separately and combat events by round', () => {
    const state = combatState([], { status: 'active', round: 1 })
    const md = formatCombatLog([
      { combatId: state.id, campaign: state.campaign, fileRel: state.fileRel, round: 0, kind: 'system', text: 'setup' },
      { combatId: state.id, campaign: state.campaign, fileRel: state.fileRel, round: 1, kind: 'round-start', text: 'Kolo 1 začalo' }
    ], 'Encounter')
    expect(md).toContain('### Příprava')
    expect(md).toContain('### Kolo 1')
    expect(md.indexOf('### Příprava')).toBeLessThan(md.indexOf('### Kolo 1'))
  })
})

describe('critDiceExpr', () => {
  it('doubles dice counts while preserving modifiers and additional terms', () => {
    expect(critDiceExpr('1d6+2')).toBe('2d6+2')
    expect(critDiceExpr('2d8+3d6+1')).toBe('4d8+6d6+1')
  })
})
