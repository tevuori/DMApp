import type { Combatant } from '../../../shared/types'
import type { DrToken } from '../../../shared/dr'
import { resolveDrTokenByLabel } from './assistantActions'

export interface DrVisibilityPlanItem {
  combatantId: string
  combatantName: string
  tokenId: string
  tokenLabel: string
  targetVisible: boolean
}

export interface DrVisibilitySkip {
  combatantId: string
  combatantName: string
  reason: 'pc' | 'defeated' | 'not-defeated' | 'not-found' | 'ambiguous' | 'duplicate-token' | 'already-correct'
  detail?: string
}

export interface DrVisibilityPlan {
  items: DrVisibilityPlanItem[]
  skipped: DrVisibilitySkip[]
}

/**
 * Plan conservative combatant ↔ DR-token visibility changes. Planning is pure;
 * the caller must show the resulting concrete token names and obtain explicit
 * confirmation before any PATCH is sent. Duplicate token matches are skipped so
 * one combatant can never steal another combatant's token.
 */
export function planDrCombatVisibility(
  combatants: Combatant[],
  tokens: DrToken[],
  input: { targetVisible: boolean; onlyDefeated?: boolean }
): DrVisibilityPlan {
  const items: DrVisibilityPlanItem[] = []
  const skipped: DrVisibilitySkip[] = []
  const usedTokenIds = new Set<string>()

  for (const combatant of combatants) {
    if (combatant.kind === 'pc') {
      skipped.push({ combatantId: combatant.id, combatantName: combatant.name, reason: 'pc' })
      continue
    }
    if (input.targetVisible && combatant.defeated) {
      skipped.push({ combatantId: combatant.id, combatantName: combatant.name, reason: 'defeated' })
      continue
    }
    if (input.onlyDefeated && !combatant.defeated) {
      skipped.push({ combatantId: combatant.id, combatantName: combatant.name, reason: 'not-defeated' })
      continue
    }

    const resolution = resolveDrTokenByLabel(tokens, combatant.name)
    if (!resolution.item) {
      skipped.push({
        combatantId: combatant.id,
        combatantName: combatant.name,
        reason: resolution.status === 'ambiguous' ? 'ambiguous' : 'not-found',
        detail: resolution.matches.map((token) => token.label).join(', ') || undefined
      })
      continue
    }
    const token = resolution.item
    if (usedTokenIds.has(token.id)) {
      skipped.push({
        combatantId: combatant.id,
        combatantName: combatant.name,
        reason: 'duplicate-token',
        detail: token.label
      })
      continue
    }
    if (token.isVisibleForPlayers === input.targetVisible) {
      skipped.push({
        combatantId: combatant.id,
        combatantName: combatant.name,
        reason: 'already-correct',
        detail: token.label
      })
      continue
    }
    usedTokenIds.add(token.id)
    items.push({
      combatantId: combatant.id,
      combatantName: combatant.name,
      tokenId: token.id,
      tokenLabel: token.label,
      targetVisible: input.targetVisible
    })
  }

  return { items, skipped }
}

export function drVisibilitySkipSummary(plan: DrVisibilityPlan): string {
  const missing = plan.skipped.filter((s) => s.reason === 'not-found').length
  const ambiguous = plan.skipped.filter((s) => s.reason === 'ambiguous').length
  const already = plan.skipped.filter((s) => s.reason === 'already-correct').length
  const parts: string[] = []
  if (missing) parts.push(`${missing}× nenalezeno`)
  if (ambiguous) parts.push(`${ambiguous}× nejednoznačné`)
  if (already) parts.push(`${already}× už ve správném stavu`)
  return parts.join(', ')
}
