import { describe, expect, it } from 'vitest'
import {
  buildMentionRegex,
  extractEntityCandidates,
  findMentions,
  foldText,
  mentionNames,
  splitByMentions
} from './entities'
import type { EntityWithAliases } from '../../../shared/types'

describe('foldText', () => {
  it('strips Czech diacritics and lowercases', () => {
    expect(foldText('Kapitán Mirek')).toBe('kapitan mirek')
    expect(foldText('Příliš žluťoučký kůň')).toBe('prilis zlutoucky kun')
    expect(foldText('ŘevnicĚŠČŘŽÝÁÍÉ')).toBe('revnicescrzyaie')
  })

  it('trims whitespace', () => {
    expect(foldText('  Mirek  ')).toBe('mirek')
  })
})

describe('mentionNames', () => {
  const entities: EntityWithAliases[] = [
    {
      id: 1,
      campaign: 'c1',
      type: 'npc',
      name: 'Kapitán Mirek',
      role: '',
      status: '',
      notes: '',
      custom_type: '',
      aliases: ['Mirek', 'kapitán']
    },
    {
      id: 2,
      campaign: 'c1',
      type: 'place',
      name: 'Bělosedlo',
      role: '',
      status: '',
      notes: '',
      custom_type: '',
      aliases: []
    }
  ]

  it('flattens name + aliases per entity', () => {
    const names = mentionNames(entities)
    expect(names).toHaveLength(4)
    expect(names.filter((n) => n.entityId === 1).map((n) => n.text)).toEqual([
      'Kapitán Mirek',
      'Mirek',
      'kapitán'
    ])
  })

  it('dedupes alias identical to canonical name', () => {
    const dup: EntityWithAliases[] = [{ ...entities[1], aliases: ['bělosedlo', 'Bělosedlo'] }]
    // 'bělosedlo' folds the same as 'Bělosedlo' → skipped
    expect(mentionNames(dup)).toHaveLength(1)
  })
})

describe('buildMentionRegex + findMentions', () => {
  it('matches aliases on word boundaries, case-insensitive', () => {
    const re = buildMentionRegex(['Mirek', 'Kapitán Mirek', 'kapitán'])!
    const hits = findMentions('Kapitán Mirek přišel. Kapitán se usmál.', re)
    expect(hits.map((h) => h.text)).toEqual(['Kapitán Mirek', 'Kapitán'])
  })

  it('prefers the longest alias at the same position', () => {
    const re = buildMentionRegex(['Mirek', 'Kapitán Mirek'])!
    const hits = findMentions('Kapitán Mirek odplul', re)
    expect(hits).toHaveLength(1)
    expect(hits[0].text).toBe('Kapitán Mirek')
  })

  it('does not match inside words', () => {
    const re = buildMentionRegex(['Mirek'])!
    expect(findMentions('Mirekšmírek je tady', re)).toHaveLength(0)
    expect(findMentions('Mirkovi nedovolí', re)).toHaveLength(0)
    expect(findMentions('Mirek je tady', re)).toHaveLength(1)
  })

  it('returns null for empty/too-short input', () => {
    expect(buildMentionRegex([])).toBeNull()
    expect(buildMentionRegex(['a', 'b'])).toBeNull()
  })
})

describe('splitByMentions', () => {
  it('covers the whole input without gaps', () => {
    const re = buildMentionRegex(['Mirek'])!
    const text = 'Šel Mirek do lesa a Mirek zpíval.'
    const parts = splitByMentions(text, re)
    expect(parts.map((p) => p.text).join('')).toBe(text)
    expect(parts.filter((p) => p.mention)).toHaveLength(2)
  })

  it('no mentions → single plain segment', () => {
    const re = buildMentionRegex(['Mirek'])!
    expect(splitByMentions('nic tu není', re)).toEqual([{ text: 'nic tu není', mention: false }])
  })
})

describe('extractEntityCandidates', () => {
  it('extracts wiki-style links', () => {
    const md = 'Text o [[Bělosedlo|Bělosedle]] a [[Černá ruka]].'
    expect(extractEntityCandidates(md)).toEqual(['Bělosedlo', 'Černá ruka'])
  })

  it('skips fenced code blocks', () => {
    const md = '```\n[[NeniEntita]]\n```\n[[Skutecna]]'
    expect(extractEntityCandidates(md)).toEqual(['Skutecna'])
  })
})
