import { describe, expect, it } from 'vitest'
import {
  filterTranscriptSegments,
  findQueryRanges,
  hasTranscriptBookmark,
  highlightTextParts,
  transcriptBookmarkData,
  transcriptBookmarkText,
  transcriptSearchMatchIds
} from './assistantTranscript'
import type { TranscriptLike } from './assistantTranscript'

function seg(id: number, text: string, source: 'mic' | 'sys' = 'sys'): TranscriptLike {
  return { id, source, t0: id * 10, t1: id * 10 + 5, text, wall: '2026-12-10T19:42:11Z' }
}

describe('findQueryRanges', () => {
  it('finds ranges case- and diacritics-insensitively in original coordinates', () => {
    const ranges = findQueryRanges('Kapitán Železný přišel pozdě', 'zelezny')
    expect(ranges).toEqual([{ start: 8, end: 15 }])
  })

  it('finds repeated non-overlapping hits', () => {
    const ranges = findQueryRanges('goblin a goblin', 'goblin')
    expect(ranges).toEqual([
      { start: 0, end: 6 },
      { start: 9, end: 15 }
    ])
  })

  it('returns empty for blank/whitespace query or no hit', () => {
    expect(findQueryRanges('text', '')).toEqual([])
    expect(findQueryRanges('text', '   ')).toEqual([])
    expect(findQueryRanges('text', 'xyz')).toEqual([])
  })
})

describe('highlightTextParts', () => {
  it('splits text into match/non-match parts covering the whole string', () => {
    const parts = highlightTextParts('Ukaž mapu a pak další mapu', 'mapu')
    expect(parts).toEqual([
      { text: 'Ukaž ', match: false },
      { text: 'mapu', match: true },
      { text: ' a pak další ', match: false },
      { text: 'mapu', match: true }
    ])
    expect(parts.map((p) => p.text).join('')).toBe('Ukaž mapu a pak další mapu')
  })

  it('returns a single non-match part when there is no hit', () => {
    expect(highlightTextParts('nic tu není', 'goblin')).toEqual([{ text: 'nic tu není', match: false }])
  })
})

describe('transcriptSearchMatchIds + filterTranscriptSegments', () => {
  const segments = [
    seg(1, 'Kapitán nabídl karavanu', 'mic'),
    seg(2, 'Co je za dveřmi?', 'sys'),
    seg(3, 'Někde tady musí být kapitán stráží', 'sys')
  ]

  it('collects ids of matching segments only', () => {
    expect(transcriptSearchMatchIds(segments, 'kapitan')).toEqual([1, 3])
    expect(transcriptSearchMatchIds(segments, '')).toEqual([])
    expect(transcriptSearchMatchIds(segments, 'xyz')).toEqual([])
  })

  it('filters by source channel', () => {
    expect(filterTranscriptSegments(segments, 'all').map((s) => s.id)).toEqual([1, 2, 3])
    expect(filterTranscriptSegments(segments, 'mic').map((s) => s.id)).toEqual([1])
    expect(filterTranscriptSegments(segments, 'sys').map((s) => s.id)).toEqual([2, 3])
  })
})

describe('transcript bookmark serialization', () => {
  it('builds a compact Czech note with clipped text', () => {
    const text = transcriptBookmarkText(seg(5, 'Krátký úsek'), '19:42')
    expect(text).toBe('🔖 Transkript 19:42 (hráči): „Krátký úsek“')
    const longText = transcriptBookmarkText(seg(6, 'x'.repeat(300), 'mic'), '19:43')
    expect(longText.length).toBeLessThan(230)
    expect(longText).toContain('…')
    expect(longText).toContain('(DM)')
  })

  it('serializes data detectable by hasTranscriptBookmark', () => {
    const s = seg(11, 'nějaká řeč')
    const data = transcriptBookmarkData(s)
    expect(data.origin).toBe('assistant-transcript')
    expect(data.segmentId).toBe(11)
    const events = [
      JSON.stringify(data),
      '{"origin":"other","segmentId":11}',
      'not json at all'
    ].map((eventData, i) => ({
      id: i,
      session_id: 1,
      campaign: 'c1',
      kind: 'note' as const,
      text: '',
      data: eventData,
      ts: ''
    }))
    expect(hasTranscriptBookmark(events, 11)).toBe(true)
    expect(hasTranscriptBookmark(events, 12)).toBe(false)
    expect(hasTranscriptBookmark([], 11)).toBe(false)
  })
})
