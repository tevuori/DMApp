// Pure markdown ↔ Dungeon Revealer map matching. Kept dependency-free so it can
// be unit-tested and reused by renderer, main-process tools, or future agents.

export interface DrMapCandidate {
  id: string
  title: string
}

export interface DrMapReference {
  /** normalized workspace-style path as written in markdown, e.g. maps/c4-02-....png */
  path: string
  fileName: string
  /** canonical campaign/index key, e.g. c4:2 for c4-02 */
  key: string | null
  line: number
  heading: string | null
  anchor: string | null
  sceneNumber: number | null
  sceneTitle: string | null
  context: 'scene' | 'section' | 'document'
}

export type DrMapMatchStrategy =
  | 'key'
  | 'key-similarity'
  | 'title-exact'
  | 'title-similarity'
  | 'none'

export interface DrMapMatchCandidate extends DrMapCandidate {
  score: number
}

export interface DrMapMatch {
  reference: DrMapReference
  mapId: string | null
  mapTitle: string | null
  confidence: number
  strategy: DrMapMatchStrategy
  ambiguous: boolean
  candidates: DrMapMatchCandidate[]
}

/** Diacritics/case/punctuation-insensitive normalization for Czech titles and filenames. */
export function normalizeDrMatchText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[*_"']/g, '')
    .replace(/[^a-z0-9á-ž]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

function headingText(raw: string): string {
  return raw
    .replace(/[*_`~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+#+\s*$/, '')
    .trim()
}

/** Extract `c4:2` from `c4-02-....png` or `C4 — 02 ...` after normalization. */
export function drMapKey(input: string): string | null {
  const normalized = normalizeDrMatchText(input)
  const match = normalized.match(/^c(\d+)\s+(\d{1,3})(?:\s|$)/)
  if (!match) return null
  return `c${Number(match[1])}:${Number(match[2])}`
}

function stripKeyPrefix(input: string): string {
  return normalizeDrMatchText(input).replace(/^c\d+\s+\d{1,3}(?:\s+|$)/, '').trim()
}

function cleanupMapPath(raw: string): string {
  let path = raw.trim()
  try {
    path = decodeURIComponent(path)
  } catch {
    // keep the original path when markdown contains invalid percent-encoding
  }
  return path
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+/g, '/')
    .replace(/[?#].*$/, '')
}

const MAP_PATH_RE = /((?:[\p{L}\p{N}_.-]+\/)*maps\/[^\s)\]"'<>`?#]+?\.(?:png|jpe?g|webp))/giu

/**
 * Find map asset references in markdown and associate them with the enclosing
 * numbered `## N.` scene where possible. Handles normal image links, inline
 * code and plain text references; fenced code blocks are ignored.
 */
export function extractDrMapReferences(markdown: string): DrMapReference[] {
  const out: DrMapReference[] = []
  const seen = new Set<string>()
  let inFence = false
  let heading: string | null = null
  let anchor: string | null = null
  let sceneNumber: number | null = null
  let sceneTitle: string | null = null

  const lines = markdown.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const h = line.match(/^(#{1,3})\s+(.*)$/)
    if (h) {
      heading = headingText(h[2])
      anchor = slugify(heading)
      const scene = h[1].length === 2 ? heading.match(/^(\d+)\.\s*(.+)$/) : null
      if (scene) {
        sceneNumber = Number(scene[1])
        sceneTitle = scene[2].trim()
      } else if (h[1].length <= 2) {
        sceneNumber = null
        sceneTitle = null
      }
    }

    for (const match of line.matchAll(MAP_PATH_RE)) {
      const path = cleanupMapPath(match[1])
      if (!path.startsWith('maps/') && !path.includes('/maps/')) continue
      const fileName = path.split('/').pop() ?? path
      const dedupeKey = `${path}\0${heading ?? ''}\0${index + 1}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      out.push({
        path,
        fileName,
        key: drMapKey(fileName),
        line: index + 1,
        heading,
        anchor,
        sceneNumber,
        sceneTitle,
        context: sceneNumber !== null ? 'scene' : heading ? 'section' : 'document'
      })
    }
  }
  return out
}

function tokens(input: string): string[] {
  const normalized = normalizeDrMatchText(input)
  return normalized ? normalized.split(' ') : []
}

function tokenScore(filename: string, title: string): number {
  const a = [...new Set(tokens(filename))]
  const b = [...new Set(tokens(title))]
  if (!a.length || !b.length) return 0
  const bSet = new Set(b)
  const overlap = a.filter((token) => bSet.has(token)).length
  if (!overlap) return 0
  const dice = (2 * overlap) / (a.length + b.length)
  const containment = overlap / Math.min(a.length, b.length)
  // Containment is useful for `jeskyne.png` ↔ `Jeskyně — dungeon`, but must not
  // beat a true full-token match. The 0.86 factor keeps it below exact matches.
  return Math.max(dice, containment * 0.86)
}

function withoutExtension(fileName: string): string {
  return fileName.replace(/\.(png|jpe?g|webp)$/i, '')
}

function similarityBasis(referenceFile: string, mapTitle: string): { file: string; title: string } {
  const rawFile = withoutExtension(referenceFile)
  const strippedFile = stripKeyPrefix(rawFile)
  const strippedTitle = stripKeyPrefix(mapTitle)
  return {
    file: strippedFile || normalizeDrMatchText(rawFile),
    title: strippedTitle || normalizeDrMatchText(mapTitle)
  }
}

function scoreReferenceAgainstTitle(reference: DrMapReference, title: string): number {
  const fileNorm = normalizeDrMatchText(withoutExtension(reference.fileName))
  const titleNorm = normalizeDrMatchText(title)
  if (fileNorm && fileNorm === titleNorm) return 1
  const basis = similarityBasis(reference.fileName, title)
  if (basis.file && basis.file === basis.title) return 0.97
  return tokenScore(basis.file, basis.title)
}

function rankedCandidates(reference: DrMapReference, maps: DrMapCandidate[]): DrMapMatchCandidate[] {
  return maps
    .map((map) => ({ ...map, score: scoreReferenceAgainstTitle(reference, map.title) }))
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'cs'))
}

function finishMatch(
  reference: DrMapReference,
  candidates: DrMapMatchCandidate[],
  best: DrMapMatchCandidate | null,
  confidence: number,
  strategy: DrMapMatchStrategy,
  ambiguous = false
): DrMapMatch {
  return {
    reference,
    mapId: best?.id ?? null,
    mapTitle: best?.title ?? null,
    confidence: best ? confidence : 0,
    strategy: best ? strategy : 'none',
    ambiguous,
    candidates: candidates.slice(0, 4)
  }
}

/**
 * Match one markdown map reference to DR map titles. Campaign/index keys
 * (`c4-02` ↔ `C4 — 02`) are intentionally authoritative: campaign filenames
 * and hand-written DR titles often differ in wording/diacritics even when they
 * are the same scene. Filename/title token similarity is the fallback for
 * older unkeyed maps.
 */
export function matchDrMapReference(reference: DrMapReference, maps: DrMapCandidate[]): DrMapMatch {
  const candidates = rankedCandidates(reference, maps)
  if (!maps.length) return finishMatch(reference, candidates, null, 0, 'none')

  if (reference.key) {
    const keyed = maps.filter((map) => drMapKey(map.title) === reference.key)
    if (keyed.length === 1) {
      const best = candidates.find((candidate) => candidate.id === keyed[0].id) ?? { ...keyed[0], score: 0 }
      return finishMatch(reference, candidates, best, 0.98, 'key')
    }
    if (keyed.length > 1) {
      const keyedIds = new Set(keyed.map((map) => map.id))
      const keyedCandidates = candidates.filter((candidate) => keyedIds.has(candidate.id))
      const first = keyedCandidates[0]
      const second = keyedCandidates[1]
      if (first && (!second || first.score - second.score >= 0.07)) {
        return finishMatch(reference, candidates, first, 0.9, 'key-similarity', false)
      }
      return finishMatch(reference, candidates, null, 0, 'key-similarity', true)
    }
  }

  const exact = candidates.filter((candidate) => candidate.score >= 0.97)
  if (exact.length === 1) return finishMatch(reference, candidates, exact[0], 0.94, 'title-exact')
  if (exact.length > 1) return finishMatch(reference, candidates, null, 0, 'title-exact', true)

  const first = candidates[0]
  const second = candidates[1]
  if (first && first.score >= 0.58 && (!second || first.score - second.score >= 0.07)) {
    return finishMatch(reference, candidates, first, Math.min(0.88, first.score), 'title-similarity')
  }
  return finishMatch(reference, candidates, null, 0, 'none', !!first && !!second && first.score - second.score < 0.07)
}

export function matchDrMapReferences(references: DrMapReference[], maps: DrMapCandidate[]): DrMapMatch[] {
  return references.map((reference) => matchDrMapReference(reference, maps))
}

export function matchMarkdownToDrMaps(markdown: string, maps: DrMapCandidate[]): DrMapMatch[] {
  return matchDrMapReferences(extractDrMapReferences(markdown), maps)
}

/**
 * Collapse repeated references to the same asset (asset table + scene body) to
 * the most actionable match. Scene references outrank static asset tables.
 */
export function bestDrMapMatchesByPath(matches: DrMapMatch[]): DrMapMatch[] {
  const rank = (match: DrMapMatch): number =>
    (match.reference.context === 'scene' ? 200 : match.reference.context === 'section' ? 100 : 0) +
    match.confidence * 100 +
    (match.mapId ? 20 : 0)
  const best = new Map<string, DrMapMatch>()
  for (const match of matches) {
    const prev = best.get(match.reference.path)
    if (!prev || rank(match) > rank(prev)) best.set(match.reference.path, match)
  }
  return [...best.values()].sort((a, b) => {
    const sceneA = a.reference.sceneNumber ?? 999
    const sceneB = b.reference.sceneNumber ?? 999
    return sceneA - sceneB || a.reference.path.localeCompare(b.reference.path, 'cs')
  })
}
