// Pure canon workflow logic — similarity/dedup, contradiction prompt
// building + parsing, timeline labels. No external deps; shared between
// main (contradiction IPC), renderer (canon UI) and tests.

export type CanonEventKind =
  | 'proposed'
  | 'confirmed'
  | 'reopened'
  | 'edited'
  | 'merged-in'
  | 'merged-away'

/** Czech labels for canon timeline events. */
export function canonEventLabel(kind: CanonEventKind): string {
  switch (kind) {
    case 'proposed':
      return 'Navrženo'
    case 'confirmed':
      return 'Potvrzeno'
    case 'reopened':
      return 'Vráceno do návrhů'
    case 'edited':
      return 'Upraveno'
    case 'merged-in':
      return 'Sloučeno (převzal text jiného faktu)'
    case 'merged-away':
      return 'Sloučeno do jiného faktu'
  }
}

// ---- similarity / dedup ----

/** Normalize fact text for comparison: lowercase, strip diacritics and punctuation. */
export function normalizeFactText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(text: string): Set<string> {
  return new Set(
    normalizeFactText(text)
      .split(' ')
      .filter((t) => t.length >= 2)
  )
}

/**
 * Similarity of two fact texts, 0..1. Combines Jaccard overlap with a
 * containment ratio so "X ví o party" matches the longer
 * "X ví o slabostech party" reasonably well.
 */
export function factSimilarity(a: string, b: string): number {
  const na = normalizeFactText(a)
  const nb = normalizeFactText(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const ta = tokens(a)
  const tb = tokens(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter++
  const jaccard = inter / (ta.size + tb.size - inter)
  const containment = inter / Math.min(ta.size, tb.size)
  return Math.max(jaccard, containment * 0.85)
}

export interface SimilarMatch {
  id: number
  fact: string
  status: string
  /** 0..1 */
  score: number
  /** 'exact' = normalized texts identical → auto-dedupe candidate */
  kind: 'exact' | 'near'
}

/** Find facts similar to `newText`; sorted by descending similarity. */
export function findSimilarFacts(
  newText: string,
  existing: { id: number; fact: string; status?: string }[],
  threshold = 0.55
): SimilarMatch[] {
  const norm = normalizeFactText(newText)
  const out: SimilarMatch[] = []
  for (const f of existing) {
    const score = factSimilarity(newText, f.fact)
    if (normalizeFactText(f.fact) === norm && norm) {
      out.push({ id: f.id, fact: f.fact, status: f.status ?? '', score: 1, kind: 'exact' })
    } else if (score >= threshold) {
      out.push({ id: f.id, fact: f.fact, status: f.status ?? '', score, kind: 'near' })
    }
  }
  return out.sort((a, b) => b.score - a.score)
}

/**
 * Merged text of two similar facts — a deterministic starting point the
 * user can further edit. Containment keeps the longer version, otherwise
 * concatenates both statements.
 */
export function mergeFactTexts(a: string, b: string): string {
  const ca = a.trim().replace(/\s+/g, ' ')
  const cb = b.trim().replace(/\s+/g, ' ')
  if (!ca) return cb
  if (!cb) return ca
  const na = normalizeFactText(ca)
  const nb = normalizeFactText(cb)
  if (na === nb) return ca.length >= cb.length ? ca : cb
  if (na.includes(nb)) return ca
  if (nb.includes(na)) return cb
  const first = ca.replace(/[.;,]\s*$/, '')
  const second = cb.replace(/^[.;,]\s*/, '').replace(/[.;,]\s*$/, '')
  return `${first}; ${second.charAt(0).toLowerCase()}${second.slice(1)}`
}

// ---- contradiction detection ----

/**
 * Prompt part listing confirmed facts; the model must answer either `OK`
 * or `KONFLIKT: <číslo> — <důvod>` lines referencing the numbered list.
 */
export function buildContradictionUserPrompt(newFact: string, confirmed: string[]): string {
  const list = confirmed.map((f, i) => `${i + 1}. ${f}`).join('\n')
  return (
    `POTVRZENÝ KANON (číslovaný seznam):\n${list || '—'}\n\n` +
    `NOVÝ FAKT:\n${newFact}\n\n` +
    'Rozhodni, zda nový fakt odporuje některému z potvrzených faktů kanonu ' +
    '(přímý logický rozpor, ne jen doplnění či změna tématu). ' +
    'Odpověz PŘESNĚ v jednom z těchto tvarů:\n' +
    '- pokud rozpor není: jediný řádek "OK"\n' +
    '- pokud rozpor je: pro každý konflikt jeden řádek "KONFLIKT: <číslo faktu> — <krátký důvod česky>"\n' +
    'Žádný jiný text.'
  )
}

export interface ContradictionHit {
  /** 0-based index into the confirmed list passed to the prompt */
  index: number
  reason: string
}

/** Parse the LLM contradiction-check answer; tolerant to extra whitespace/casing. */
export function parseContradictionResponse(text: string, count: number): ContradictionHit[] {
  const hits: ContradictionHit[] = []
  const seen = new Set<number>()
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^konflikt\s*:\s*(\d+)\s*(?:[—–\-:]\s*(.+))?$/i)
    if (!m) continue
    const index = parseInt(m[1], 10) - 1
    if (index < 0 || index >= count || seen.has(index)) continue
    seen.add(index)
    hits.push({ index, reason: (m[2] ?? '').trim() })
  }
  return hits
}

// ---- source refs ----

/** Parse "file.md:42" or "file.md#anchor" or plain "file.md" source refs. */
export function parseSourceRef(ref: string): { file: string; line?: number; anchor?: string } | null {
  const m = ref.trim().match(/^([^#:]+?)(?:#([^:]+))?(?::(\d+))?$/)
  if (!m || !m[1]) return null
  return {
    file: m[1],
    anchor: m[2] || undefined,
    line: m[3] ? parseInt(m[3], 10) : undefined
  }
}
