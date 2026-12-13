import { describe, expect, it } from 'vitest'
import type { Combatant } from '../../../shared/types'
import type { DrToken } from '../../../shared/dr'
import { drVisibilitySkipSummary, planDrCombatVisibility } from './drCombatSync'

function combatant(id: string, name: string, kind: Combatant['kind'] = 'monster', defeated = false): Combatant {
  return {
    id,
    kind,
    name,
    initiative: 10,
    dexMod: 0,
    maxHp: 10,
    hp: defeated ? 0 : 10,
    tempHp: 0,
    conditions: [],
    concentration: null,
    reactionUsed: false,
    defeated,
    sortOrder: 0
  }
}

function token(id: string, label: string, visible = false): DrToken {
  return {
    id,
    x: 0,
    y: 0,
    radius: 1,
    rotation: 0,
    color: '#fff',
    label,
    isVisibleForPlayers: visible,
    isMovableByPlayers: false,
    isLocked: false,
    tokenImageId: null,
    referenceId: null
  }
}

describe('planDrCombatVisibility', () => {
  it('plans only unique hidden enemy token reveals and skips PCs/defeated/duplicates', () => {
    const plan = planDrCombatVisibility(
      [
        combatant('pc1', 'Ikki Peeky', 'pc'),
        combatant('g1', 'Goblin 1'),
        combatant('g2', 'Goblin 2'),
        combatant('dead', 'Worg', 'monster', true),
        combatant('g3', 'Goblin 3')
      ],
      [token('t1', 'Goblin 1'), token('t2', 'Goblin 2'), token('t3', 'Worg'), token('t4', 'Goblin 3', true)],
      { targetVisible: true }
    )
    expect(plan.items.map((item) => [item.combatantName, item.tokenLabel])).toEqual([
      ['Goblin 1', 'Goblin 1'],
      ['Goblin 2', 'Goblin 2']
    ])
    expect(plan.skipped.some((s) => s.combatantName === 'Ikki Peeky' && s.reason === 'pc')).toBe(true)
    expect(plan.skipped.some((s) => s.combatantName === 'Worg' && s.reason === 'defeated')).toBe(true)
    expect(plan.skipped.some((s) => s.combatantName === 'Goblin 3' && s.reason === 'already-correct')).toBe(true)
  })

  it('refuses ambiguous token families instead of choosing one at random', () => {
    const plan = planDrCombatVisibility(
      [combatant('g', 'Goblin')],
      [token('t1', 'Goblin 1'), token('t2', 'Goblin 2')],
      { targetVisible: true }
    )
    expect(plan.items).toEqual([])
    expect(plan.skipped[0].reason).toBe('ambiguous')
    expect(drVisibilitySkipSummary(plan)).toContain('nejednoznačné')
  })

  it('plans hiding for a defeated combatant only', () => {
    const plan = planDrCombatVisibility(
      [combatant('w', 'Worg', 'monster', true)],
      [token('tw', 'Worg', true)],
      { targetVisible: false, onlyDefeated: true }
    )
    expect(plan.items).toEqual([
      { combatantId: 'w', combatantName: 'Worg', tokenId: 'tw', tokenLabel: 'Worg', targetVisible: false }
    ])
  })
})
