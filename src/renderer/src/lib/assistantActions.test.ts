import { describe, expect, it } from 'vitest'
import type { PlayerCharacter } from '../../../shared/types'
import type { DrMapSummary, DrToken } from '../../../shared/dr'
import {
  sanitizeAssistantActionSuggestions,
  parseAssistantActionSuggestionsJson
} from '../../../shared/assistantActions'
import { resolveDrMapByTitle, resolveDrTokenByLabel, resolvePcByName } from './assistantActions'

function pc(id: number, name: string): PlayerCharacter {
  return {
    id,
    campaign: 'c4',
    name,
    player: '',
    className: '',
    level: 3,
    ac: 10,
    maxHp: 20,
    hp: 20,
    dexMod: 0,
    dataJson: '{}',
    percBonus: 0,
    insBonus: 0,
    invBonus: 0,
    languages: '',
    conditions: '[]',
    notes: ''
  }
}

function map(id: string, title: string, isActive = false): DrMapSummary {
  return {
    id,
    title,
    isActive,
    tokenCount: 0,
    grid: null,
    showGrid: false,
    showGridToPlayers: false,
    hasFogProgress: false,
    hasFogLive: false
  }
}

function token(id: string, label: string): DrToken {
  return {
    id,
    x: 0,
    y: 0,
    radius: 1,
    rotation: 0,
    color: '#ff0000',
    label,
    isVisibleForPlayers: false,
    isMovableByPlayers: false,
    isLocked: false,
    tokenImageId: null,
    referenceId: null
  }
}

describe('assistant structured action validation', () => {
  it('keeps only executable suggestions with required target fields', () => {
    expect(sanitizeAssistantActionSuggestions([
      { type: 'damage_pc', pc: 'Ikki Peeky', amount: '5', label: 'Zraň Ikki' },
      { type: 'damage_pc', pc: 'Ikki Peeky', amount: 0 },
      { type: 'heal_pc', amount: 4 },
      { type: 'add_hook', hookText: 'Strážce slíbil pomoc v přístavu', pc: 'Ikki' },
      { type: 'dr_reveal_token', token: 'Kobold 2' },
      { type: 'dr_activate_map', map: 'C4-02', label: 'Promítnout C4-02' },
      { type: 'send_discord', content: 'Hráčům čti: brána se pomalu otevírá.' },
      { type: 'unknown', pc: 'Ikki' }
    ], 6)).toEqual([
      { type: 'damage_pc', pc: 'Ikki Peeky', amount: 5, label: 'Zraň Ikki' },
      { type: 'add_hook', hookText: 'Strážce slíbil pomoc v přístavu', pc: 'Ikki', label: 'Zapsat hook' },
      { type: 'dr_reveal_token', token: 'Kobold 2', label: 'Odkrýt token' },
      { type: 'dr_activate_map', map: 'C4-02', label: 'Promítnout C4-02' },
      { type: 'send_discord', content: 'Hráčům čti: brána se pomalu otevírá.', label: 'Poslat na Discord' }
    ])
  })

  it('parses malformed persisted suggestion json as empty', () => {
    expect(parseAssistantActionSuggestionsJson('{bad')).toEqual([])
    expect(parseAssistantActionSuggestionsJson('[]')).toEqual([])
  })
})

describe('assistant action target resolution', () => {
  it('resolves exact and unambiguous partial PC names without mixing party members', () => {
    const pcs = [pc(1, 'Ikki Peeky'), pc(2, 'Elquius Fohrland'), pc(3, 'Kade')]
    expect(resolvePcByName(pcs, 'Ikki Peeky').item?.id).toBe(1)
    expect(resolvePcByName(pcs, 'ikki').item?.id).toBe(1)
    expect(resolvePcByName(pcs, 'Elquius').item?.id).toBe(2)
    expect(resolvePcByName(pcs, 'neexistuje').status).toBe('none')
  })

  it('resolves unique DR tokens but refuses ambiguous duplicate labels', () => {
    const tokens = [token('a', 'Kobold 1'), token('b', 'Kobold 2'), token('c', 'Elquius')]
    expect(resolveDrTokenByLabel(tokens, 'Kobold 2').item?.id).toBe('b')
    expect(resolveDrTokenByLabel(tokens, 'kobold').status).toBe('ambiguous')
    expect(resolveDrTokenByLabel(tokens, 'Elquius').item?.id).toBe('c')
  })

  it('does not prefix-match conflicting numbered enemy families', () => {
    const tokens = [token('ten', 'Goblin 10'), token('two', 'Goblin 2')]
    expect(resolveDrTokenByLabel(tokens, 'Goblin 1').status).toBe('none')
    expect(resolveDrTokenByLabel(tokens, 'Goblin 2').item?.id).toBe('two')
  })

  it('resolves DR maps by canonical c4-02 key before fuzzy titles', () => {
    const maps = [
      map('m1', 'C4 — 01 Brod přes řeku'),
      map('m2', 'C4 — 02 Sklípková chodba'),
      map('m3', 'Sklípková chodba — bonus')
    ]
    expect(resolveDrMapByTitle(maps, 'c4-02').item?.id).toBe('m2')
    expect(resolveDrMapByTitle(maps, 'C4 — 02 Sklípková chodba').item?.id).toBe('m2')
    // the shorter exact phrase sensibly prefers the closest title; exact duplicates stay ambiguous
    expect(resolveDrMapByTitle(maps, 'sklípková chodba').item?.id).toBe('m3')
    expect(resolveDrMapByTitle([map('d1', 'C4 — 02'), map('d2', 'C4 — 02')], 'c4-02').status).toBe('ambiguous')
  })
})
