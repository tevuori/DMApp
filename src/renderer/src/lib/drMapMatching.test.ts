import { describe, expect, it } from 'vitest'
import {
  bestDrMapMatchesByPath,
  drMapKey,
  extractDrMapReferences,
  matchDrMapReference,
  matchMarkdownToDrMaps,
  normalizeDrMatchText
} from '../../../shared/drMapMatching'

const C4_MAPS = [
  { id: 'bcbec620-4823-42cc-816d-1e8adb215f4b', title: 'C4 — 00 Rozcestí po výstupu z podsvětí' },
  { id: '2781d57c-f5ba-4d96-bf76-5bc2180fb711', title: 'C4 — 01 Herenova říše: region' },
  { id: 'eada0808-9535-4254-8e51-e7884207c43f', title: 'C4 — 02 Předzdí Herenovy říše' },
  { id: 'ef6299b5-1a20-4bcd-882f-674e6d8d4a33', title: 'C4 — 03 Tajný průchod pod zdí' },
  { id: 'bd92f48f-cb5e-4ee1-b5e9-d2ec001134ca', title: 'C4 — 04 Herenost: trhové město' },
  { id: 'aaf71b79-f7e2-4126-b264-df93161c6c10', title: 'C4 — 05 Královská síň Herenostu' },
  { id: '768fbf12-81a9-4596-bfc1-7a3f25135e55', title: 'C4 — 06 Podhradí: přehled úrovní' },
  { id: 'b87b38d0-6af2-45e0-96fe-079469fdeb48', title: 'C4 — 07 Komnata Stromu života' }
]

describe('DR scene-map matching', () => {
  it('normalizes Czech diacritics, case, dashes and punctuation', () => {
    expect(normalizeDrMatchText('C4 — 02 Předzdí Herenovy říše')).toBe('c4 02 predzdi herenovy rise')
    expect(normalizeDrMatchText('c4-02_predzdi–herenovy-rise.png')).toBe('c4 02 predzdi herenovy rise png')
    expect(drMapKey('c4-02-predzdi-herenovy-rise.png')).toBe('c4:2')
    expect(drMapKey('C4 — 02 Předzdí Herenovy říše')).toBe('c4:2')
  })

  it('extracts map links inside numbered scenes and skips fences', () => {
    const md = [
      '## 2. Předzdí Herenovy říše — šedá hlídka (cíl ~50 min)',
      '',
      'Mapa: `maps/c4-02-predzdi-herenovy-rise.png`.',
      '',
      '```',
      'maps/c4-03-tajny-pruchod-pod-zdi.png',
      '```',
      '',
      '## 3. Tajný průchod',
      '![Tajný průchod](maps/c4-03-tajny-pruchod-pod-zdi.png)'
    ].join('\n')
    const refs = extractDrMapReferences(md)
    expect(refs).toHaveLength(2)
    expect(refs[0].path).toBe('maps/c4-02-predzdi-herenovy-rise.png')
    expect(refs[0].sceneNumber).toBe(2)
    expect(refs[0].context).toBe('scene')
    expect(refs[0].key).toBe('c4:2')
    expect(refs[1].sceneNumber).toBe(3)
  })

  it('matches all real c4 filenames to the real DR titles by campaign/index key', () => {
    const files = [
      'c4-00-rozcesti-po-vystupu-z-podsveti.png',
      'c4-01-heren-realm-region.png',
      'c4-02-predzdi-herenovy-rise.png',
      'c4-03-tajny-pruchod-pod-zdi.png',
      'c4-04-herenost-trhove-mesto.png',
      'c4-05-kralovska-sin.png',
      'c4-06-podhradi-prehled-urovni.png',
      'c4-07-komnata-stromu-zivota.png'
    ]
    for (const [index, file] of files.entries()) {
      const match = matchDrMapReference(
        {
          path: `maps/${file}`,
          fileName: file,
          key: drMapKey(file),
          line: 1,
          heading: null,
          anchor: null,
          sceneNumber: null,
          sceneTitle: null,
          context: 'document'
        },
        C4_MAPS
      )
      expect(match.mapId, `${file} → ${match.mapTitle ?? 'none'}`).toBe(C4_MAPS[index].id)
      expect(match.strategy).toBe('key')
      expect(match.confidence).toBeGreaterThanOrEqual(0.98)
    }
  })

  it('uses filename/title similarity as a fallback for unkeyed legacy maps', () => {
    const ref = extractDrMapReferences('Mapa: `maps/jeskyne.png`')[0]
    const match = matchDrMapReference(ref, [
      { id: 'j', title: 'Jeskyně — dungeon' },
      { id: 'v', title: 'Vesnice pod horou' }
    ])
    expect(match.mapId).toBe('j')
    expect(match.strategy).toBe('title-similarity')
  })

  it('prefers the scene reference over a static asset-table reference', () => {
    const md = [
      '## Mapy a assety',
      '`maps/c4-02-predzdi-herenovy-rise.png`',
      '',
      '## 2. Předzdí Herenovy říše',
      'Mapa: `maps/c4-02-predzdi-herenovy-rise.png`'
    ].join('\n')
    const best = bestDrMapMatchesByPath(matchMarkdownToDrMaps(md, C4_MAPS))
    expect(best).toHaveLength(1)
    expect(best[0].reference.sceneNumber).toBe(2)
    expect(best[0].mapId).toBe(C4_MAPS[2].id)
  })

  it('does not force a match when similarity is weak', () => {
    const ref = extractDrMapReferences('Mapa: `maps/zeleznohaklovycarodejov.png`')[0]
    const match = matchDrMapReference(ref, C4_MAPS)
    expect(match.mapId).toBeNull()
    expect(match.confidence).toBe(0)
  })
})
