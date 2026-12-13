import type { PlayerCharacter } from '../../../shared/types'
import type { DrMapSummary, DrToken } from '../../../shared/dr'
import {
  parseAssistantActionSuggestionsJson,
  type AssistantActionSuggestion
} from '../../../shared/assistantActions'
import { drMapKey, normalizeDrMatchText } from '../../../shared/drMapMatching'

export interface NameResolution<T> {
  status: 'none' | 'unique' | 'ambiguous'
  item?: T
  matches: T[]
}

function tokens(input: string): string[] {
  return normalizeDrMatchText(input).split(' ').filter(Boolean)
}

function stripTrailingIndex(words: string[]): string[] {
  const copy = [...words]
  while (copy.length > 1 && /^\d{1,2}$/.test(copy[copy.length - 1])) copy.pop()
  return copy
}

function trailingIndex(words: string[]): number | null {
  const last = words[words.length - 1]
  return last && /^\d{1,2}$/.test(last) ? Number(last) : null
}

/** conservative fuzzy name score; exact/unique prefix beats partial token overlap */
function nameScore(queryRaw: string, labelRaw: string): number {
  const query = normalizeDrMatchText(queryRaw)
  const label = normalizeDrMatchText(labelRaw)
  if (!query || !label) return 0
  if (query === label) return 100

  const qTokens = tokens(query)
  const lTokens = tokens(label)
  if (!qTokens.length || !lTokens.length) return 0
  // `Goblin 1` must never prefix-match `Goblin 10` merely because one string is
  // shorter. Numbered enemy families are exactly where a wrong reveal/hide would
  // be most confusing, so conflicting explicit indexes are disqualifying.
  const qIndex = trailingIndex(qTokens)
  const lIndex = trailingIndex(lTokens)
  if (qIndex !== null && lIndex !== null && qIndex !== lIndex) return 0

  if (label.startsWith(query)) return 86 - Math.min(10, label.length - query.length)
  if (query.startsWith(label)) return 78 - Math.min(8, query.length - label.length)

  const qBase = stripTrailingIndex(qTokens)
  const lBase = stripTrailingIndex(lTokens)
  const qSet = new Set(qBase)
  const lSet = new Set(lBase)
  if ([...qSet].every((t) => lSet.has(t))) return 70
  if ([...lSet].every((t) => qSet.has(t))) return 66
  const overlap = [...qSet].filter((t) => lSet.has(t)).length
  if (!overlap) return 0
  return Math.round((overlap / Math.max(qSet.size, lSet.size)) * 55)
}

function resolveByName<T>(items: T[], query: string | undefined, labelOf: (item: T) => string): NameResolution<T> {
  if (!query?.trim()) return { status: 'none', matches: [] }
  const scored = items
    .map((item) => ({ item, score: nameScore(query, labelOf(item)) }))
    .filter((entry) => entry.score >= 55)
    .sort((a, b) => b.score - a.score || labelOf(a.item).localeCompare(labelOf(b.item), 'cs'))
  if (!scored.length) return { status: 'none', matches: [] }
  const best = scored[0].score
  const tied = scored.filter((entry) => entry.score >= best - 2).map((entry) => entry.item)
  if (tied.length === 1) return { status: 'unique', item: tied[0], matches: tied }
  return { status: 'ambiguous', matches: tied.slice(0, 6) }
}

export function resolvePcByName(pcs: PlayerCharacter[], query: string | undefined): NameResolution<PlayerCharacter> {
  return resolveByName(pcs, query, (pc) => pc.name)
}

export function resolveDrTokenByLabel(tokens: DrToken[], query: string | undefined): NameResolution<DrToken> {
  return resolveByName(tokens, query, (token) => token.label)
}

/** Prefer exact campaign/index keys (`c4-02` ↔ `C4 — 02`) before fuzzy titles. */
export function resolveDrMapByTitle(maps: DrMapSummary[], query: string | undefined): NameResolution<DrMapSummary> {
  const key = query ? drMapKey(query) : null
  if (key) {
    const keyed = maps.filter((map) => drMapKey(map.title) === key)
    if (keyed.length === 1) return { status: 'unique', item: keyed[0], matches: keyed }
    if (keyed.length > 1) return { status: 'ambiguous', matches: keyed.slice(0, 6) }
  }
  return resolveByName(maps, query, (map) => map.title)
}

export function hintActionSuggestions(hint: { suggestions_json?: string }): AssistantActionSuggestion[] {
  return parseAssistantActionSuggestionsJson(hint.suggestions_json)
}

export function actionTypeIcon(type: AssistantActionSuggestion['type']): string {
  switch (type) {
    case 'add_hook': return '🪝'
    case 'damage_pc': return '⚔'
    case 'heal_pc': return '✚'
    case 'dr_reveal_token': return '👁'
    case 'dr_hide_token': return '🫥'
    case 'dr_activate_map': return '🗺'
    case 'send_discord': return '📣'
  }
}
