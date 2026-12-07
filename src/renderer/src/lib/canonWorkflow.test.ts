import { describe, expect, it } from 'vitest'
import {
  buildContradictionUserPrompt,
  canonEventLabel,
  factSimilarity,
  findSimilarFacts,
  mergeFactTexts,
  normalizeFactText,
  parseContradictionResponse,
  parseSourceRef
} from '../../../shared/canonWorkflow'

describe('normalizeFactText', () => {
  it('strips diacritics, case and punctuation', () => {
    expect(normalizeFactText('Žán ví o slabostech party!')).toBe('zan vi o slabostech party')
  })
  it('strips leading bullet markers', () => {
    expect(normalizeFactText('- Strahd je nemrtvý')).toBe('strahd je nemrtvy')
    expect(normalizeFactText('2. Strahd je nemrtvý')).toBe('strahd je nemrtvy')
  })
})

describe('factSimilarity', () => {
  it('identical normalized text scores 1', () => {
    expect(factSimilarity('X ví o party', 'x ví o party.')).toBe(1)
  })
  it('unrelated facts score low', () => {
    expect(factSimilarity('Strahd je nemrtvý', 'Party koupila mapu v krčmě')).toBeLessThan(0.3)
  })
  it('containment of shorter fact in longer scores high', () => {
    const s = factSimilarity('X ví o slabostech party', 'X ví o slabostech party a chce je zničit')
    expect(s).toBeGreaterThan(0.6)
  })
  it('empty text scores 0', () => {
    expect(factSimilarity('', 'něco')).toBe(0)
  })
})

describe('findSimilarFacts', () => {
  const existing = [
    { id: 1, fact: 'Strahd je nemrtvý', status: 'confirmed' },
    { id: 2, fact: 'Mapa ukazuje skrytý průchod', status: 'proposed' },
    { id: 3, fact: 'Kaple je zasvěcená bohu rána', status: 'confirmed' }
  ]
  it('flags exact duplicates regardless of case/diacritics', () => {
    const hits = findSimilarFacts('strahd je nemrtvy', existing)
    expect(hits[0]).toMatchObject({ id: 1, kind: 'exact', score: 1 })
  })
  it('flags near duplicates above threshold', () => {
    const hits = findSimilarFacts('Mapa ukazuje skrytý průchod do hradu', existing)
    expect(hits[0]).toMatchObject({ id: 2, kind: 'near' })
  })
  it('returns nothing for unrelated facts', () => {
    expect(findSimilarFacts('Drak spálil vesnici', existing)).toEqual([])
  })
})

describe('mergeFactTexts', () => {
  it('containment keeps the longer text', () => {
    expect(mergeFactTexts('X ví o party', 'X ví o party a chce je zabít')).toBe(
      'X ví o party a chce je zabít'
    )
  })
  it('concatenates distinct statements with lowercase join', () => {
    expect(mergeFactTexts('Strahd je nemrtvý.', 'Kaple je zničená')).toBe(
      'Strahd je nemrtvý; kaple je zničená'
    )
  })
  it('identical facts collapse to one', () => {
    expect(mergeFactTexts('A je tu.', 'a je tu')).toBe('A je tu.')
  })
})

describe('contradiction prompt + parsing', () => {
  it('prompt contains numbered facts and the new fact', () => {
    const p = buildContradictionUserPrompt('Strahd je mrtev', ['Strahd je nemrtvý', 'X y'])
    expect(p).toContain('1. Strahd je nemrtvý')
    expect(p).toContain('NOVÝ FAKT:\nStrahd je mrtev')
  })
  it('parses KONFLIKT lines with reasons', () => {
    const hits = parseContradictionResponse('KONFLIKT: 2 — přímý rozpor\nOK', 3)
    expect(hits).toEqual([{ index: 1, reason: 'přímý rozpor' }])
  })
  it('plain OK means no conflicts', () => {
    expect(parseContradictionResponse('OK', 2)).toEqual([])
  })
  it('ignores out-of-range indices and duplicates', () => {
    expect(parseContradictionResponse('KONFLIKT: 5\nKONFLIKT: 1\nkonflikt: 1 — znovu', 2)).toEqual([
      { index: 0, reason: '' }
    ])
  })
})

describe('parseSourceRef', () => {
  it('parses file#line, file#anchor and plain file', () => {
    expect(parseSourceRef('c2/session3.md:42')).toEqual({ file: 'c2/session3.md', line: 42, anchor: undefined })
    expect(parseSourceRef('c2/session3.md#scena-1')).toEqual({ file: 'c2/session3.md', anchor: 'scena-1', line: undefined })
    expect(parseSourceRef('c2/session3.md')).toEqual({ file: 'c2/session3.md', line: undefined, anchor: undefined })
  })
})

describe('canonEventLabel', () => {
  it('covers every kind with a Czech label', () => {
    for (const kind of ['proposed', 'confirmed', 'reopened', 'edited', 'merged-in', 'merged-away'] as const) {
      expect(canonEventLabel(kind).length).toBeGreaterThan(2)
    }
    expect(canonEventLabel('confirmed')).toBe('Potvrzeno')
  })
})
