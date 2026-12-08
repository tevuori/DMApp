import { describe, expect, it } from 'vitest'
import { combatantsFromMonster, parseGeneratedStatblock } from './combatImport'
import { xpFromStatblock } from './difficulty'

const GENERATED = `## Skeleton — AideDD 2014

AC 13, HP 13 (2d8+4), rychlost 30 ft. STR 10 (+0), DEX 14 (+2), CON 15 (+2), INT 6 (-2), WIS 8 (-1), CHA 5 (-3).
**Challenge:** 1/4 (50 XP)

<ChatMacro message="Skeleton — iniciativa [1d20+2]">Iniciativa Skeleton</ChatMacro>

### Actions

**Shortsword.** Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 5 (1d6+2) piercing damage.

<ChatMacro message="Skeleton — Shortsword, hod na zásah [1d20+4]. Porovnej s AC cíle.">Shortsword — zásah +4</ChatMacro>
<ChatMacro message="Skeleton — Shortsword, poškození [1d6+2] piercing.">Shortsword — poškození 1d6+2</ChatMacro>
<ChatMacro message="Skeleton — Shortsword, KRITICKÉ poškození [2d6+2] piercing.">Shortsword — kritické 2d6+2</ChatMacro>

Zdroj: https://example.invalid/skeleton
`

describe('parseGeneratedStatblock', () => {
  it('parses generated AideDD markdown AC, HP, DEX and typed attack macros', () => {
    const parsed = parseGeneratedStatblock(GENERATED)
    expect(parsed).not.toBeNull()
    expect(parsed?.name).toBe('Skeleton')
    expect(parsed?.ac).toBe('13')
    expect(parsed?.hp).toBe(13)
    expect(parsed?.hpFormula).toBe('2d8+4')
    expect(parsed?.abilities.dex?.mod).toBe(2)
    expect(parsed?.extras).toContainEqual({ label: 'Challenge', value: '1/4 (50 XP)' })
    expect(xpFromStatblock(parsed)).toBe(50)

    const actions = parsed?.sections.find((s) => s.title === 'Actions')
    const shortsword = actions?.items.find((i) => i.name === 'Shortsword')
    expect(shortsword?.attack?.toHit).toBe(4)
    expect(shortsword?.attack?.damage).toEqual([{ expr: '1d6+2', type: 'piercing' }])
    expect(shortsword?.attack?.kind).toMatch(/Melee Weapon Attack/i)
  })
})

describe('combatantsFromMonster', () => {
  it('creates stable independent numbered instances for multi-monster imports', () => {
    const statblock = parseGeneratedStatblock(GENERATED)
    expect(statblock).not.toBeNull()
    if (!statblock) return
    let next = 0
    const combatants = combatantsFromMonster(statblock, 3, 'scene-anchor', () => `id-${++next}`)
    expect(combatants).toHaveLength(3)
    expect(combatants.map((c) => c.id)).toEqual(['id-1', 'id-2', 'id-3'])
    expect(combatants.map((c) => c.name)).toEqual(['Skeleton 1', 'Skeleton 2', 'Skeleton 3'])
    expect(combatants[0].ac).toBe(13)
    expect(combatants[0].hp).toBe(13)
    expect(combatants[0].maxHp).toBe(13)
    expect(combatants[0].dexMod).toBe(2)
    expect(combatants[0].sourceAnchor).toBe('scene-anchor')

    combatants[0].hp = 2
    expect(combatants[1].hp).toBe(13)
    expect(combatants[2].hp).toBe(13)
  })
})
