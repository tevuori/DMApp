import { describe, expect, it } from 'vitest'
import type { PlayerCharacter } from '../../../shared/types'
import { parsePcDamageParts, parsePcSheetData } from '../../../shared/pcSheet'
import { pcAttacksAsActions } from './combat'
import { rollDice } from './dice'

describe('character-sheet data_json parser', () => {
  it('normalizes abilities, passive senses, spellcasting and attacks tolerantly', () => {
    const sheet = parsePcSheetData(JSON.stringify({
      abilities: { STR: 15, DEX: '19', INT: 'neplatné' },
      passive: { perception: 11, insight: '9', bad: 'x' },
      attacks: [
        { name: 'Battleaxe', hit: '+4', damage: '1d8+2 Slashing', notes: 'Martial, Versatile' },
        { name: 'Unarmed Strike', hit: '+4', damage: '3 Bludgeoning' },
        { name: 'Broken', hit: 'nečíslo', damage: 'nečíslo' },
        'Dagger'
      ],
      spellcasting: {
        ability: 'cha',
        saveDC: '13',
        attackBonus: '+5',
        slots: { 1: 4, bad: 'x' },
        cantrips: ['Fire Bolt', 42],
        level2: ['Misty Step'],
        spellListNote: 'poznámka'
      },
      features: ['Second Wind', 0]
    }))

    expect(sheet.abilities).toEqual({ STR: 15, DEX: 19 })
    expect(sheet.passive).toEqual({ perception: 11, insight: 9 })
    expect(sheet.attacks).toHaveLength(4)
    expect(sheet.attacks[0]).toMatchObject({
      name: 'Battleaxe',
      toHit: 4,
      hitText: '+4',
      damageText: '1d8+2 Slashing',
      notes: 'Martial, Versatile'
    })
    expect(sheet.attacks[0].damage).toEqual([{ expr: '1d8+2', type: 'Slashing' }])
    expect(sheet.attacks[1].damage).toEqual([{ expr: '3', type: 'Bludgeoning' }])
    expect(sheet.attacks[2].toHit).toBeUndefined()
    expect(sheet.attacks[2].damage).toEqual([])
    expect(sheet.attacks[3]).toMatchObject({ name: 'Dagger', damage: [] })
    expect(sheet.spellcasting).toMatchObject({
      ability: 'CHA',
      saveDC: 13,
      attackBonus: 5,
      slots: { 1: 4 },
      cantrips: ['Fire Bolt'],
      otherLists: { level2: ['Misty Step'] },
      spellListNote: 'poznámka'
    })
    expect(sheet.features).toEqual(['Second Wind'])
  })


  it('accepts the production PDF importer shape with keyFeatures and real attack rows', () => {
    const sheet = parsePcSheetData(JSON.stringify({
      abilities: { STR: 12, DEX: 15, CON: 14, INT: 10, WIS: 16, CHA: 8 },
      proficiencyBonus: 2,
      initiative: 2,
      speed: { walking: 45 },
      passive: { perception: 15, insight: 13, investigation: 10 },
      attacks: [
        { name: 'Crossbow, Heavy', hit: '+2', damage: '1d10+2 Piercing', notes: 'Martial, Ammunition' },
        { name: 'Poison Spray', hit: '+5', damage: '1d12 Poison', notes: 'V/S' }
      ],
      keyFeatures: ['Martial Arts', 'Unarmored Defense', 'Deflect Attacks'],
      spellcasting: { ability: 'WIS', saveDC: 13, attackBonus: '+5', cantrips: ['Light'], level1: ['Magic Missile'] }
    }))

    expect(sheet.features).toEqual(['Martial Arts', 'Unarmored Defense', 'Deflect Attacks'])
    expect(sheet.attacks.map((attack) => attack.name)).toEqual(['Crossbow, Heavy', 'Poison Spray'])
    expect(sheet.attacks[0].damage).toEqual([{ expr: '1d10+2', type: 'Piercing' }])
    expect(sheet.attacks[1].damage).toEqual([{ expr: '1d12', type: 'Poison' }])
    expect(sheet.spellcasting).toMatchObject({ ability: 'WIS', saveDC: 13, attackBonus: 5 })
  })

  it('parses multi-part damage and survives malformed JSON', () => {
    expect(parsePcDamageParts('1d8+2 Slashing plus 1d6 Fire')).toEqual([
      { expr: '1d8+2', type: 'Slashing' },
      { expr: '1d6', type: 'Fire' }
    ])
    expect(parsePcDamageParts('1d6-1 Bludgeoning')).toEqual([{ expr: '1d6-1', type: 'Bludgeoning' }])
    expect(parsePcDamageParts('0 Bludgeoning')).toEqual([{ expr: '0', type: 'Bludgeoning' }])
    expect(parsePcSheetData('{invalid json')).toMatchObject({ attacks: [], spellcasting: null })
    expect(parsePcSheetData('null')).toMatchObject({ attacks: [], spellcasting: null })
  })

  it('adapts PC attacks for combat and flat deterministic damage uses the roll pipeline', () => {
    const pc: PlayerCharacter = {
      id: 7,
      campaign: 'c1',
      name: 'Fenlathas',
      player: 'Vilém',
      className: 'Fighter',
      level: 3,
      ac: 18,
      maxHp: 22,
      hp: 22,
      dexMod: 4,
      dataJson: JSON.stringify({
        attacks: [
          { name: 'Battleaxe', hit: '+4', damage: '1d8+2 Slashing' },
          { name: 'Unarmed Strike', hit: '+4', damage: '3 Bludgeoning' }
        ]
      }),
      percBonus: 1,
      insBonus: -1,
      invBonus: 0,
      languages: '',
      conditions: '[]',
      notes: ''
    }

    const actions = pcAttacksAsActions(pc)
    expect(actions).toHaveLength(2)
    expect(actions[0].sectionTitle).toBe('Útoky postavy')
    expect(actions[0].attack.toHit).toBe(4)
    expect(actions[0].attack.damage).toEqual([{ expr: '1d8+2', type: 'Slashing' }])
    expect(actions[1].attack.damage).toEqual([{ expr: '3', type: 'Bludgeoning' }])

    const flatRoll = rollDice(actions[1].attack.damage[0].expr)
    expect(flatRoll).toMatchObject({ expression: '3', total: 3, detail: '3', rolls: [] })
  })
})
