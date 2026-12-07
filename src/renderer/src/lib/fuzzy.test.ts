import { describe, expect, it } from 'vitest'
import { fuzzyFilter, fuzzyScore } from './fuzzy'

describe('fuzzy search', () => {
  it('matches subsequences and ignores Czech diacritics', () => {
    expect(fuzzyScore('kst', 'Kostel svatého Tondy')).not.toBeNull()
    expect(fuzzyScore('zizkov', 'Žižkovský tunel')).not.toBeNull()
    expect(fuzzyScore('xyz', 'Kostel')).toBeNull()
  })

  it('ranks close/prefix matches before scattered matches', () => {
    const ranked = fuzzyFilter(
      ['Kostka osudu', 'Kobky pod starým Kostelem', 'Kostel'],
      'kost',
      (x) => [x]
    ).map((r) => r.item)
    expect(ranked[0]).toBe('Kostel')
    expect(ranked).toContain('Kobky pod starým Kostelem')
  })
})
