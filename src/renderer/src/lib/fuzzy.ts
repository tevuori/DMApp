/** Small diacritic-insensitive fuzzy matcher for the Ctrl+K palette. */

export function foldSearchText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

/**
 * Subsequence match score. Lower is better; null means the query is not a
 * subsequence of the candidate. Word-start and contiguous matches are boosted.
 */
export function fuzzyScore(query: string, candidate: string): number | null {
  const q = foldSearchText(query.trim())
  const c = foldSearchText(candidate)
  if (!q) return 0
  if (!c) return null

  let qi = 0
  let score = 0
  let last = -2
  for (let ci = 0; ci < c.length && qi < q.length; ci++) {
    if (c[ci] !== q[qi]) continue
    score += ci // prefer early matches
    if (ci === last + 1) score -= 12 // contiguous run
    if (ci === 0 || /[\s\-_/().]/.test(c[ci - 1])) score -= 18 // word/file start
    last = ci
    qi++
  }
  if (qi !== q.length) return null
  if (c.startsWith(q)) score -= 35
  else if (c.includes(q)) score -= 18
  return score + c.length * 0.05
}

export interface FuzzyRanked<T> {
  item: T
  score: number
}

/** Rank items by the best fuzzy score across their searchable strings. */
export function fuzzyFilter<T>(
  items: T[],
  query: string,
  strings: (item: T) => string[],
  limit = 30
): FuzzyRanked<T>[] {
  const q = query.trim()
  if (!q) return items.slice(0, limit).map((item) => ({ item, score: 0 }))
  const ranked: FuzzyRanked<T>[] = []
  for (const item of items) {
    let best: number | null = null
    for (const text of strings(item)) {
      const score = fuzzyScore(q, text)
      if (score !== null && (best === null || score < best)) best = score
    }
    if (best !== null) ranked.push({ item, score: best })
  }
  ranked.sort((a, b) => a.score - b.score)
  return ranked.slice(0, limit)
}
