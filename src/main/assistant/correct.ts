/**
 * Entity-aware transcript correction — pure functions, no IO.
 *
 * ASR mangles proper nouns (npc names, places): "Kapitán Mirek" comes out as
 * "Pan Marek". This module fuzzy-matches word tokens against the campaign's
 * entity names/aliases (folded, diacritics-stripped) and rewrites the tokens
 * to their canonical form. A per-campaign mishearing map (exact fold match)
 * is applied with priority over fuzzy matching — it is the user-extensible,
 * reviewable audit trail of corrections.
 *
 * Also: echo dedup heuristic — when the mic acoustically captures the same
 * speech the sys channel already transcribed digitally, the mic copy is a
 * strictly worse duplicate and should be dropped.
 */

export interface EntityEntry {
  /** canonical display name, e.g. "Kapitán Mirek" */
  canonical: string
  /** folded matchable parts: tokens of the name + tokens of aliases */
  parts: string[]
  /** map folded part → original-cased token for replacement, e.g. "mirek" → "Mirek" */
  partOriginal: Map<string, string>
}

export interface CorrectionRule {
  mishearingFold: string
  canonical: string
}

export interface CorrectionHit {
  /** token as it appeared in the transcript */
  original: string
  /** what it was replaced with */
  replacement: string
  /** canonical entity name behind the correction */
  entity: string
  /** true when applied via the exact mishearing map, false when fuzzy */
  fromMap: boolean
}

/** build the lookup structure from entity rows; each entity contributes the
 * tokens of its name plus tokens of every alias */
export function buildEntityIndex(
  entities: { name: string; aliases: string[] }[],
  fold: (s: string) => string
): EntityEntry[] {
  const out: EntityEntry[] = []
  for (const e of entities) {
    const partOriginal = new Map<string, string>()
    const addPhrase = (phrase: string) => {
      for (const tok of phrase.split(/\s+/)) {
        const f = fold(tok)
        if (!f) continue
        // first occurrence wins — the canonical name is added before aliases
        if (!partOriginal.has(f)) partOriginal.set(f, tok)
      }
    }
    addPhrase(e.name)
    for (const a of e.aliases) addPhrase(a)
    out.push({ canonical: e.name, parts: [...partOriginal.keys()], partOriginal })
  }
  return out
}

/** classic Levenshtein with early length bailout */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 3) return Math.abs(la - lb) // we never need exact beyond 3
  let prev = new Array<number>(lb + 1)
  let curr = new Array<number>(lb + 1)
  for (let j = 0; j <= lb; j++) prev[j] = j
  for (let i = 1; i <= la; i++) {
    curr[0] = i
    for (let j = 1; j <= lb; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[lb]
}

function maxFuzzyDist(len: number): number {
  if (len <= 5) return 1
  if (len <= 8) return 2
  return 3
}

interface Token {
  text: string
  start: number
  end: number
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  const re = /\S+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return tokens
}

/** strip leading/trailing punctuation from a token, remembering what was stripped */
function splitPunctuation(tok: string): { pre: string; core: string; post: string } {
  const m = tok.match(/^([\p{P}]*)(.*?)([\p{P}]*)$/u)
  return { pre: m?.[1] ?? '', core: m?.[2] ?? tok, post: m?.[3] ?? '' }
}

function isCapitalized(word: string): boolean {
  const first = word.charAt(0)
  return first !== first.toLowerCase() && first === first.toUpperCase()
}

/** match the capitalization style of the original token (first-letter only — good
 * enough for names; all-caps tokens stay all-caps) */
function applyCase(replacement: string, original: string): string {
  if (!replacement) return replacement
  if (original.length > 1 && original === original.toUpperCase()) return replacement.toUpperCase()
  if (isCapitalized(original)) return replacement.charAt(0).toUpperCase() + replacement.slice(1)
  return replacement.charAt(0).toLowerCase() + replacement.slice(1)
}

/**
 * Correct one transcript segment. Returns the corrected text plus the list of
 * applied corrections. Conservative by design:
 *  - exact mishearing-map hits apply always (user/seeded knowledge)
 *  - fuzzy hits need folded length >= 4
 *  - lowercase tokens (probably common Czech words) need distance <= 1
 *  - ambiguous best matches (two entities equally close) are skipped
 */
export function correctTranscriptText(
  text: string,
  entities: EntityEntry[],
  map: CorrectionRule[],
  fold: (s: string) => string
): { text: string; hits: CorrectionHit[] } {
  const mapIndex = new Map(map.map((r) => [r.mishearingFold, r.canonical]))
  const tokens = tokenize(text)
  const hits: CorrectionHit[] = []
  // token index → replacement core (positions shift-free: we rebuild at the end)
  const replacements = new Map<number, { core: string; hit: CorrectionHit }>()

  for (let i = 0; i < tokens.length; i++) {
    const { pre, core, post } = splitPunctuation(tokens[i].text)
    if (!core || core.length < 3) continue
    const coreFold = fold(core)
    if (!coreFold || coreFold.length < 3) continue

    // 1) exact mishearing-map hit
    const mapHit = mapIndex.get(coreFold)
    if (mapHit) {
      const replacement = pre + applyCase(mapHit, core) + post
      replacements.set(i, {
        core: replacement,
        hit: { original: tokens[i].text, replacement, entity: mapHit, fromMap: true }
      })
      continue
    }

    // 2) fuzzy match against entity parts
    if (coreFold.length < 4) continue
    let best: { entry: EntityEntry; partFold: string; dist: number } | null = null
    let ambiguous = false
    let exactAlready = false
    for (const entry of entities) {
      for (const partFold of entry.parts) {
        if (partFold === coreFold) {
          exactAlready = true // token already IS a correct variant — leave it alone
          break
        }
        const dist = editDistance(coreFold, partFold)
        const cap = isCapitalized(core)
        const limit = cap ? maxFuzzyDist(partFold.length) : 1
        if (dist === 0 || dist > limit) continue
        if (!best || dist < best.dist) {
          best = { entry, partFold, dist }
          ambiguous = false
        } else if (dist === best.dist && best.entry !== entry) {
          ambiguous = true
        }
      }
      if (exactAlready) break
    }
    if (exactAlready || !best || ambiguous) continue

    // inflection guard: Czech case endings change the TAIL of a word, while ASR
    // mishearings differ in the middle/start. When the two forms share a prefix
    // covering all but the last 1-2 chars, assume a correct inflection and leave
    // the token alone — rewriting it to the nominative would corrupt grammar.
    let prefixLen = 0
    const shorter = Math.min(coreFold.length, best.partFold.length)
    while (prefixLen < shorter && coreFold[prefixLen] === best.partFold[prefixLen]) prefixLen++
    if (prefixLen >= shorter - 2) continue

    const originalPart = best.entry.partOriginal.get(best.partFold) ?? best.entry.canonical
    const replacement = pre + applyCase(originalPart, core) + post
    replacements.set(i, {
      core: replacement,
      hit: { original: tokens[i].text, replacement, entity: best.entry.canonical, fromMap: false }
    })
  }

  if (replacements.size === 0) return { text, hits }
  const out: string[] = []
  let cursor = 0
  for (let i = 0; i < tokens.length; i++) {
    const rep = replacements.get(i)
    if (!rep) continue
    out.push(text.slice(cursor, tokens[i].start), rep.core)
    cursor = tokens[i].end
    hits.push(rep.hit)
  }
  out.push(text.slice(cursor))
  return { text: out.join(''), hits }
}

/**
 * Echo duplication heuristic: is this mic segment just an acoustic copy of
 * speech the sys channel already captured digitally? Compares folded content
 * words; returns true when overlap exceeds the threshold.
 */
export function isEchoDuplicate(
  micText: string,
  sysTexts: string[],
  fold: (s: string) => string,
  threshold = 0.6
): boolean {
  const contentWords = (t: string) =>
    t
      .split(/\s+/)
      .map((w) => fold(w.replace(/^[\p{P}]+|[\p{P}]+$/gu, '')))
      .filter((w) => w.length >= 2)
  const micWords = contentWords(micText)
  if (micWords.length < 3) return false // too short to judge — keep it
  const sysSet = new Set(sysTexts.flatMap(contentWords))
  if (sysSet.size === 0) return false
  const overlap = micWords.filter((w) => sysSet.has(w)).length
  return overlap / micWords.length >= threshold
}

/**
 * Language-flip garbage detector. On degraded acoustic input (echo, noise,
 * quiet speech) the multilingual ASR sometimes hallucinates whole segments in
 * a neighboring language. Polish and Russian output is never valid in a Czech
 * session: Cyrillic is obvious, and Polish uses characters Czech never has
 * (ł ń ś ź ż plus digraphs like czę). English is NOT filtered — code-switching
 * is a real part of play.
 */
export function looksLikeNonCzechGarbage(text: string): boolean {
  // any cyrillic at all
  if (/[а-яА-ЯёЁ]/.test(text)) return true
  // polish-only characters
  if (/[łŁńŃśŚźŹżŻ]/.test(text)) return true
  // polish digraph-heavy words that cannot be czech (rz/sz/cz clusters with polish spelling)
  if (/\b(szcz|rz|czę|dzi)\w*/i.test(text)) return true
  // standalone 'w' as a word — polish 'in'; czech grammar never has it (uses 'v')
  if (/(?:^|\s)[wW](?:\s|$)/.test(text)) return true
  // '-acja' word ending — polish spelling; czech uses -ace/-acie in such words
  if (/\wacja\b/i.test(text)) return true
  return false
}
