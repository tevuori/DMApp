// Pure transcript search/highlight/bookmark helpers for the assistant panel.
// Kept React-free so diacritics and serialization edge cases are unit-testable.

import type { SessionEvent, TranscriptSource } from '../../../shared/types'

export type TranscriptSourceFilter = 'all' | TranscriptSource

export interface TranscriptLike {
  id: number
  source: TranscriptSource
  t0: number
  t1: number
  text: string
  wall: string
}

export interface TextRange {
  start: number
  end: number
}

export interface HighlightPart {
  text: string
  match: boolean
}

function foldPlain(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** Fold text for diacritic-insensitive search while retaining a UTF-16 index
 * map back to the original string. Czech vowels decompose cleanly in NFD; rare
 * ligatures may highlight their whole original glyph, which is preferable to
 * producing invalid string offsets. */
function foldWithIndexMap(text: string): { folded: string; map: TextRange[] } {
  let folded = ''
  const map: TextRange[] = []
  let originalIndex = 0
  for (const ch of text) {
    const foldedChar = foldPlain(ch)
    for (let i = 0; i < foldedChar.length; i++) {
      map.push({ start: originalIndex, end: originalIndex + ch.length })
    }
    folded += foldedChar
    originalIndex += ch.length
  }
  return { folded, map }
}

/** all non-overlapping query ranges in original text coordinates */
export function findQueryRanges(text: string, query: string): TextRange[] {
  const needle = foldPlain(query.trim())
  if (!needle) return []
  const { folded, map } = foldWithIndexMap(text)
  const ranges: TextRange[] = []
  let pos = 0
  for (;;) {
    const hit = folded.indexOf(needle, pos)
    if (hit < 0) break
    const first = map[hit]
    const last = map[hit + needle.length - 1]
    if (first && last) {
      const start = first.start
      const end = last.end
      const prev = ranges[ranges.length - 1]
      // Multi-code-unit ligatures can make adjacent hits overlap after mapping;
      // merge them rather than emitting invalid nested highlights.
      if (prev && start <= prev.end) prev.end = Math.max(prev.end, end)
      else ranges.push({ start, end })
    }
    pos = hit + needle.length
  }
  return ranges
}

export function transcriptMatchesQuery(text: string, query: string): boolean {
  return findQueryRanges(text, query).length > 0
}

export function transcriptSearchMatchIds<T extends TranscriptLike>(segments: T[], query: string): number[] {
  if (!query.trim()) return []
  return segments.filter((s) => transcriptMatchesQuery(s.text, query)).map((s) => s.id)
}

export function filterTranscriptSegments<T extends TranscriptLike>(
  segments: T[],
  source: TranscriptSourceFilter
): T[] {
  return source === 'all' ? segments : segments.filter((s) => s.source === source)
}

/** split original text into highlightable parts using original-coordinate ranges */
export function highlightTextParts(text: string, query: string): HighlightPart[] {
  const ranges = findQueryRanges(text, query)
  if (!ranges.length) return [{ text, match: false }]
  const parts: HighlightPart[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) parts.push({ text: text.slice(cursor, range.start), match: false })
    if (range.end > range.start) parts.push({ text: text.slice(range.start, range.end), match: true })
    cursor = Math.max(cursor, range.end)
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false })
  return parts
}

export function transcriptBookmarkText(segment: TranscriptLike, timeLabel: string): string {
  const compact = segment.text.replace(/\s+/g, ' ').trim()
  const clipped = compact.length > 180 ? `${compact.slice(0, 179)}…` : compact
  const who = segment.source === 'mic' ? 'DM' : 'hráči'
  return `🔖 Transkript ${timeLabel} (${who}): „${clipped}“`
}

export function transcriptBookmarkData(segment: TranscriptLike): Record<string, unknown> {
  return {
    origin: 'assistant-transcript',
    segmentId: segment.id,
    transcriptSource: segment.source,
    t0: segment.t0,
    t1: segment.t1,
    wall: segment.wall
  }
}

/** idempotence helper — prevents duplicate bookmark notes after renderer reloads
 * or impatient double-clicks without requiring a new DB column/schema. */
export function hasTranscriptBookmark(events: SessionEvent[], segmentId: number): boolean {
  return events.some((event) => {
    try {
      const data = JSON.parse(event.data) as Record<string, unknown>
      return data.origin === 'assistant-transcript' && data.segmentId === segmentId
    } catch {
      return false
    }
  })
}
