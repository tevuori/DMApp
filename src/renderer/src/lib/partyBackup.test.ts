import { describe, expect, it } from 'vitest'
import { parsePartyBackup } from '../../../shared/partyBackup'

const character = {
  name: 'Arin',
  player: 'Pavel',
  className: 'Klerik',
  level: 4,
  ac: 16,
  maxHp: 28,
  hp: 24,
  dexMod: 1,
  dataJson: JSON.stringify({ customFields: [{ name: 'Sanity', value: '12' }] }),
  percBonus: 4,
  insBonus: 3,
  invBonus: 2,
  languages: 'Common',
  conditions: '[]',
  notes: '',
  items: [{ item: 'Holy symbol', note: '', attuned: true }]
}

describe('party backup', () => {
  it('accepts a versioned party bundle and keeps only supported character data', () => {
    const result = parsePartyBackup({
      format: 'dmapp-party',
      version: 1,
      exportedAt: '2026-12-24T12:00:00.000Z',
      characters: [{ ...character, id: 100, campaign: '../other-campaign' }]
    })

    expect(result.ok).toBe(true)
    expect(result.backup?.characters[0]).toEqual(character)
  })

  it('rejects duplicate names and attunement overflow before import', () => {
    const duplicate = parsePartyBackup({
      format: 'dmapp-party',
      version: 1,
      characters: [character, { ...character, name: 'Árin' }]
    })
    expect(duplicate.ok).toBe(false)

    const tooManyAttuned = parsePartyBackup({
      format: 'dmapp-party',
      version: 1,
      characters: [
        {
          ...character,
          items: [
            { item: 'A', note: '', attuned: true },
            { item: 'B', note: '', attuned: true },
            { item: 'C', note: '', attuned: true },
            { item: 'D', note: '', attuned: true }
          ]
        }
      ]
    })
    expect(tooManyAttuned.ok).toBe(false)
  })

  it('rejects malformed or oversized imported records', () => {
    expect(parsePartyBackup({ format: 'dmapp-party', version: 9, characters: [] }).ok).toBe(false)
    expect(
      parsePartyBackup({
        format: 'dmapp-party',
        version: 1,
        characters: [{ ...character, hp: 999 }]
      }).ok
    ).toBe(false)
  })
})
