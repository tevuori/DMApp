import { describe, expect, it } from 'vitest'
import { parseDocMeta } from './markdown'
import { groupEncounterMonsters } from './combatImport'

describe('parseDocMeta monster references', () => {
  it('keeps encounter-table counts separate from statblock anchors', () => {
    const md = `# Test session

## 1. Test encounter (cíl ~20 min)

|Encounter|poznámka|
|---|---|
|2× Skeleton|test|

## Skeleton — AideDD 2014

AC 13, HP 13 (2d8+4), rychlost 30 ft.
`
    const meta = parseDocMeta(md)
    const scene = meta.headings.find((h) => h.text.startsWith('1. Test encounter'))
    const statblock = meta.headings.find((h) => h.text === 'Skeleton — AideDD 2014')
    const ref = meta.monsters.find((m) => m.name === 'Skeleton')
    expect(scene).toBeDefined()
    expect(statblock).toBeDefined()
    expect(ref).toBeDefined()
    expect(ref?.slug).toBe('skeleton')
    expect(ref?.count).toBe(2)
    expect(ref?.encounters).toEqual([{ count: 2, sectionAnchor: scene?.anchor }])
    expect(ref?.statblockAnchor).toBe(statblock?.anchor)
    expect(ref?.statblockAnchor).not.toBe(scene?.anchor)
  })

  it('tracks separate encounter mentions in separate scenes', () => {
    const md = `# Test session

## 1. First

|Encounter|
|---|
|2× Skeleton|

## 2. Second

|Encounter|
|---|
|1× Skeleton|
`
    const meta = parseDocMeta(md)
    const first = meta.headings.find((h) => h.text === '1. First')?.anchor
    const second = meta.headings.find((h) => h.text === '2. Second')?.anchor
    const ref = meta.monsters.find((m) => m.name === 'Skeleton')
    expect(ref?.encounters).toEqual([
      { count: 2, sectionAnchor: first },
      { count: 1, sectionAnchor: second }
    ])
  })

  it('sums repeated identical monster rows within one encounter scene', () => {
    const md = `# Test session

## 1. First

|Encounter|
|---|
|2× Skeleton|
|2× Skeleton|
`
    const meta = parseDocMeta(md)
    const scene = meta.headings.find((h) => h.text === '1. First')?.anchor
    const ref = meta.monsters.find((m) => m.name === 'Skeleton')
    expect(ref?.encounters).toEqual([
      { count: 2, sectionAnchor: scene },
      { count: 2, sectionAnchor: scene }
    ])
    expect(ref?.count).toBe(4)
    const groups = groupEncounterMonsters(meta)
    expect(groups).toHaveLength(1)
    expect(groups[0].entries.find((e) => e.ref.name === 'Skeleton')?.count).toBe(4)
  })
})
