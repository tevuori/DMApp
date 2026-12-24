import { describe, expect, it } from 'vitest'
import { parsePcCustomFields, withPcCustomFields } from './pcCustomFields'

describe('PC custom fields', () => {
  it('preserves imported sheet data while replacing custom fields', () => {
    const original = JSON.stringify({ abilities: { STR: 16 }, source: { id: 'pdf-1' } })
    const updated = withPcCustomFields(original, [{ name: 'Sanity', value: '12' }])

    expect(updated).not.toBeNull()
    expect(JSON.parse(updated!)).toEqual({
      abilities: { STR: 16 },
      source: { id: 'pdf-1' },
      customFields: [{ name: 'Sanity', value: '12' }]
    })
  })

  it('tolerates malformed or absent custom fields without losing safe field values', () => {
    expect(parsePcCustomFields('not json')).toEqual([])
    expect(
      parsePcCustomFields(JSON.stringify({ customFields: [{ name: '', value: 'x' }, { name: 'Honor', value: '4' }] }))
    ).toEqual([{ name: 'Honor', value: '4' }])
    expect(withPcCustomFields('not json', [])).toBeNull()
  })
})
