import { describe, expect, it } from 'vitest'
import {
  cleanSceneTitle,
  computeScenePacing,
  findNextSceneAnchor,
  normalizeCurrentScene,
  parseChecklistData,
  parseChecklistJson,
  parseSceneStartsJson,
  projectPace,
  type PacingScene
} from './sessionPacing'
import { buildSceneTableSummary, monsterMentionsForScene, summarizeSceneMarkdown } from './sceneTable'
import type { DocMonsterRef } from '../../../shared/types'

const scenes: PacingScene[] = [
  { anchor: 'a', title: '1. Vstup (cíl ~10 min)', num: 1, budgetMin: 10 },
  { anchor: 'b', title: '2. Boj (cíl ~20 min)', num: 2, budgetMin: 20 },
  { anchor: 'c', title: '3. Finale (cíl ~30 min)', num: 3, budgetMin: 30 }
]

describe('session checklist JSON compatibility', () => {
  it('parses the oldest array format as unchecked-at-zero anchors', () => {
    expect(parseChecklistJson('["a","b"]')).toEqual({ a: 0, b: 0 })
  })

  it('parses legacy object format and drops malformed/negative values', () => {
    expect(parseChecklistJson('{"a":42.8,"b":-5,"c":"x","d":null}')).toEqual({ a: 42, b: 0 })
  })

  it('accepts a forward-compatible envelope without treating metadata as scenes', () => {
    expect(parseChecklistJson('{"version":2,"currentScene":{"anchor":"b"},"checked":{"a":10,"b":20}}')).toEqual({
      a: 10,
      b: 20
    })
  })

  it('reads exact starts from both forward-compatible envelopes and the separate JSON column', () => {
    const envelope = '{"version":2,"checked":{"a":10,"b":30},"sceneStarts":{"a":2}}'
    expect(parseChecklistData(envelope)).toEqual({
      checked: { a: 10, b: 30 },
      sceneStarts: { a: 2 }
    })
    expect(parseSceneStartsJson('{"a":2,"bad":"x","negative":-4}')).toEqual({ a: 2, negative: 0 })
  })

  it('normalizes persisted current-scene fields defensively', () => {
    expect(normalizeCurrentScene(' scene ', 12.9)).toEqual({ anchor: 'scene', startedSec: 12 })
    expect(normalizeCurrentScene('', 12)).toBeNull()
    expect(normalizeCurrentScene('scene', null)).toBeNull()
  })
})

describe('scene pacing', () => {
  it('infers completed durations in actual completion order, not document order', () => {
    const timing = computeScenePacing(scenes, { b: 600, a: 900 }, null, 1000)
    expect(timing.find((s) => s.anchor === 'b')?.actualSec).toBe(600)
    expect(timing.find((s) => s.anchor === 'a')?.actualSec).toBe(300)
  })

  it('tracks explicit elapsed time and overtime of the current scene', () => {
    const timing = computeScenePacing(scenes, {}, { anchor: 'a', startedSec: 120 }, 830)
    const current = timing.find((s) => s.anchor === 'a')
    expect(current?.isCurrent).toBe(true)
    expect(current?.currentElapsedSec).toBe(710)
    expect(current?.overtime).toBe(true)
    expect(current?.overageSec).toBe(110)
  })

  it('uses a fresh explicit measurement when a completed scene is restarted', () => {
    const timing = computeScenePacing(scenes, { a: 600 }, { anchor: 'a', startedSec: 700 }, 800)
    const current = timing.find((s) => s.anchor === 'a')
    expect(current?.actualSec).toBe(600)
    expect(current?.currentElapsedSec).toBe(100)
    expect(current?.overtime).toBe(false)
  })

  it('prefers persisted explicit scene starts over completion-order inference', () => {
    const timing = computeScenePacing(
      scenes,
      { a: 900, b: 1200 },
      null,
      1300,
      { sceneStarts: { a: 600, b: 950 } }
    )
    expect(timing.find((s) => s.anchor === 'a')?.actualSec).toBe(300)
    expect(timing.find((s) => s.anchor === 'b')?.actualSec).toBe(250)
  })
})

describe('pace projection', () => {
  it('projects a behind-schedule total from measured completed scenes', () => {
    const pacing = computeScenePacing(
      scenes,
      { a: 1200, b: 3600 },
      { anchor: 'c', startedSec: 3600 },
      3700
    )
    const projection = projectPace(scenes, pacing, 3700)
    expect(projection.basisCount).toBe(2)
    expect(projection.observedRatio).toBeCloseTo(2)
    expect(projection.projectedTotalSec).toBe(7200)
    expect(projection.projectedSlipSec).toBe(3600)
    expect(projection.state).toBe('behind')
  })

  it('projects ahead when measured scenes run at half budget', () => {
    const pacing = computeScenePacing(scenes, { a: 300, b: 900 }, null, 1000)
    const projection = projectPace(scenes, pacing, 1000)
    expect(projection.observedRatio).toBeCloseTo(0.5)
    expect(projection.projectedTotalSec).toBe(1900)
    expect(projection.state).toBe('ahead')
  })

  it('stays unknown before any budgeted scene is completed', () => {
    const pacing = computeScenePacing(scenes, {}, null, 1000)
    expect(projectPace(scenes, pacing, 1000).state).toBe('unknown')
  })

  it('does not treat legacy zero-timestamp checks as instantaneous measurements', () => {
    const pacing = computeScenePacing(scenes, { a: 0 }, null, 1000)
    const projection = projectPace(scenes, pacing, 1000)
    expect(projection.basisCount).toBe(0)
    expect(projection.state).toBe('unknown')
  })
})

describe('scene suggestion and display titles', () => {
  it('suggests the next incomplete scene without mutating current state', () => {
    expect(findNextSceneAnchor(scenes, { a: 100 }, 'a')).toBe('b')
    expect(findNextSceneAnchor(scenes, { a: 100, b: 200 }, 'b')).toBe('c')
    expect(findNextSceneAnchor(scenes, { a: 100, b: 200, c: 300 }, 'c')).toBeNull()
  })

  it('removes numbering, budget and optional annotations from display titles', () => {
    expect(cleanSceneTitle('2. Zátah na skladiště (cíl ~25 min) (volitelné)')).toBe('Zátah na skladiště')
  })
})

describe('current scene table aggregation', () => {
  const monsters: DocMonsterRef[] = [
    {
      name: 'Goblin',
      count: 3,
      sectionAnchor: 'a',
      encounters: [
        { count: 2, sectionAnchor: 'a' },
        { count: 1, sectionAnchor: 'b' }
      ]
    },
    { name: 'Ogre', count: 1, sectionAnchor: 'a' }
  ]

  it('uses precise encounter mentions across multiple scenes', () => {
    expect(monsterMentionsForScene(monsters, 'a')).toEqual(['Goblin×2', 'Ogre×1'])
    expect(monsterMentionsForScene(monsters, 'b')).toEqual(['Goblin×1'])
  })

  it('extracts maps/references, subsections and read-aloud blocks', () => {
    const summary = summarizeSceneMarkdown([
      '## 1. Test',
      '### Read-aloud',
      '> *Les šumí.*',
      '> Druhý řádek.',
      '',
      '![Mapa dungeonu](maps/dungeon.png)',
      '[Poznámky](poznamky.md)',
      '### Taktika',
      'Text'
    ].join('\n'))
    expect(summary.references).toEqual([
      { label: 'Mapa dungeonu', target: 'maps/dungeon.png', kind: 'image' },
      { label: 'Poznámky', target: 'poznamky.md', kind: 'link' }
    ])
    expect(summary.subsections).toEqual(['Read-aloud', 'Taktika'])
    expect(summary.readAloudCount).toBe(1)
    expect(summary.readAloudPreview).toBe('Les šumí.')
  })

  it('combines monster mentions with local markdown extraction', () => {
    const summary = buildSceneTableSummary('![Mapa](map.png)\n> Čti nahlas.', monsters, 'a')
    expect(summary.monsters).toContain('Goblin×2')
    expect(summary.references[0]?.kind).toBe('image')
    expect(summary.readAloudCount).toBe(1)
  })
})
