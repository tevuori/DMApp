// Pure session-checklist/current-scene pacing helpers. They intentionally do
// not know about React, Electron or SQLite so the timing semantics are directly testable.

export type ChecklistState = Record<string, number>
export type SceneStartState = Record<string, number>

export interface ChecklistData {
  checked: ChecklistState
  /** explicit session-timer starts retained after completion for exact per-scene durations */
  sceneStarts: SceneStartState
}

export interface CurrentSceneState {
  anchor: string
  /** elapsed session-timer second when the scene was explicitly started */
  startedSec: number
}

export interface PacingScene {
  anchor: string
  title: string
  num?: number
  budgetMin?: number
  optional?: boolean
}

export interface ScenePacingInfo {
  anchor: string
  budgetSec: number | null
  completedAtSec: number | null
  /** exact duration from an explicit start when available, otherwise inferred from completion ordering */
  actualSec: number | null
  isCurrent: boolean
  currentElapsedSec: number | null
  overtime: boolean
  overageSec: number
}

export interface ScenePacingOptions {
  overtimeRatio?: number
  sceneStarts?: SceneStartState
}

export interface PaceProjection {
  state: 'unknown' | 'ahead' | 'on-pace' | 'behind'
  /** number of completed budgeted scenes used as the empirical basis */
  basisCount: number
  /** unclamped actual/budget ratio of completed scenes; null without a basis */
  observedRatio: number | null
  /** bounded ratio used for projection so one retroactive/fast scene cannot explode it */
  ratio: number | null
  doneBudgetSec: number
  doneActualSec: number
  totalBudgetSec: number
  remainingBudgetSec: number
  projectedTotalSec: number | null
  projectedSlipSec: number | null
  unbudgetedRemaining: number
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null
}

function numericRecord(record: Record<string, unknown>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record)
      .map(([key, value]) => [key, nonNegativeInt(value)] as const)
      .filter((entry): entry is readonly [string, number] => entry[1] !== null)
  )
}

/**
 * Parse all checklist JSON formats seen in the wild:
 * - legacy array of anchors (`["scene"]`) from the oldest localStorage build
 * - legacy object `{ anchor: elapsedSeconds }`
 * - forward-compatible envelope `{ checked: { anchor: seconds }, sceneStarts: … }`
 * Unknown metadata keys are ignored because only finite numeric values are copied.
 */
export function parseChecklistData(json: string): ChecklistData {
  try {
    const raw = JSON.parse(json || '{}') as unknown
    if (Array.isArray(raw)) {
      return {
        checked: Object.fromEntries(raw.map((anchor) => [String(anchor), 0])),
        sceneStarts: {}
      }
    }
    if (!raw || typeof raw !== 'object') return { checked: {}, sceneStarts: {} }
    const record = raw as Record<string, unknown>
    const hasEnvelope = record.checked && typeof record.checked === 'object' && !Array.isArray(record.checked)
    const checked = numericRecord(
      hasEnvelope ? (record.checked as Record<string, unknown>) : record
    )
    const sceneStarts =
      hasEnvelope && record.sceneStarts && typeof record.sceneStarts === 'object' && !Array.isArray(record.sceneStarts)
        ? numericRecord(record.sceneStarts as Record<string, unknown>)
        : {}
    return { checked, sceneStarts }
  } catch {
    return { checked: {}, sceneStarts: {} }
  }
}

/** Backwards-compatible accessor for callers that only need completion timestamps. */
export function parseChecklistJson(json: string): ChecklistState {
  return parseChecklistData(json).checked
}

/** Parse the separate anchor→explicit-start JSON column defensively. */
export function parseSceneStartsJson(json: string): SceneStartState {
  try {
    const raw = JSON.parse(json || '{}') as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return numericRecord(raw as Record<string, unknown>)
  } catch {
    return {}
  }
}

export function normalizeCurrentScene(
  anchor: string | null | undefined,
  startedSec: number | null | undefined
): CurrentSceneState | null {
  const cleanAnchor = anchor?.trim() ?? ''
  const started = typeof startedSec === 'number' && Number.isFinite(startedSec)
    ? Math.max(0, Math.floor(startedSec))
    : null
  return cleanAnchor && started !== null ? { anchor: cleanAnchor, startedSec: started } : null
}

function budgetSeconds(scene: PacingScene): number | null {
  return typeof scene.budgetMin === 'number' && Number.isFinite(scene.budgetMin) && scene.budgetMin > 0
    ? Math.round(scene.budgetMin * 60)
    : null
}

/**
 * Compute per-section pacing. Completion timestamps are the only durable data
 * older builds have, so their durations are inferred in the order scenes were
 * checked off (not document order). Scenes started through the current-scene UI
 * retain exact start timestamps in the separate sceneStarts JSON column; those
 * exact spans win even when scenes run out of order or earlier scenes are retro-checked.
 */
export function computeScenePacing(
  scenes: PacingScene[],
  checked: ChecklistState,
  current: CurrentSceneState | null,
  elapsedSec: number,
  options: ScenePacingOptions = {}
): ScenePacingInfo[] {
  const overtimeRatio = options.overtimeRatio ?? 1.15
  const sceneStarts = options.sceneStarts ?? {}
  const sceneIndex = new Map(scenes.map((scene, index) => [scene.anchor, index]))
  const completions = scenes
    .map((scene, index) => {
      const at = nonNegativeInt(checked[scene.anchor])
      return at === null ? null : { anchor: scene.anchor, at, index }
    })
    .filter((entry): entry is { anchor: string; at: number; index: number } => entry !== null)
    .sort((a, b) => a.at - b.at || a.index - b.index)

  const actualByAnchor = new Map<string, number>()
  let previousCompletion = 0
  for (const completion of completions) {
    const explicitStart = nonNegativeInt(sceneStarts[completion.anchor])
    actualByAnchor.set(
      completion.anchor,
      explicitStart !== null
        ? Math.max(0, completion.at - explicitStart)
        : Math.max(0, completion.at - previousCompletion)
    )
    previousCompletion = completion.at
  }

  const elapsed = Math.max(0, Math.floor(elapsedSec))
  return scenes.map((scene) => {
    const completedAtSec = nonNegativeInt(checked[scene.anchor])
    const isCurrent = current?.anchor === scene.anchor && sceneIndex.has(scene.anchor)
    const currentElapsedSec = isCurrent
      ? Math.max(0, elapsed - Math.max(0, Math.floor(current?.startedSec ?? 0)))
      : null
    const actualSec = completedAtSec === null ? null : actualByAnchor.get(scene.anchor) ?? null
    // Re-starting an already checked scene means a fresh explicit measurement;
    // actualSec remains the historical estimate, currentElapsedSec the live one.
    const measuredSec = isCurrent ? currentElapsedSec : actualSec
    const budgetSec = budgetSeconds(scene)
    const overageSec =
      budgetSec !== null && measuredSec !== null ? Math.max(0, measuredSec - budgetSec) : 0
    return {
      anchor: scene.anchor,
      budgetSec,
      completedAtSec,
      actualSec,
      isCurrent,
      currentElapsedSec,
      overtime: budgetSec !== null && measuredSec !== null && measuredSec > budgetSec * overtimeRatio,
      overageSec
    }
  })
}

/**
 * Project total session length from measured completed budgeted scenes.
 * Elapsed session time is the anchor (so breaks/intro are not hidden), while
 * remaining work is scaled by the observed ratio. The ratio is bounded to keep
 * the estimate stable when a DM retroactively checks a scene with near-zero duration.
 */
export function projectPace(
  scenes: PacingScene[],
  pacing: ScenePacingInfo[],
  elapsedSec: number,
  onPaceThresholdSec = 300
): PaceProjection {
  const infoByAnchor = new Map(pacing.map((info) => [info.anchor, info]))
  const budgetByAnchor = new Map(scenes.map((scene) => [scene.anchor, budgetSeconds(scene)]))
  const totalBudgetSec = scenes.reduce((sum, scene) => sum + (budgetSeconds(scene) ?? 0), 0)

  const completedBudgeted = pacing.filter((info) => {
    const budget = budgetByAnchor.get(info.anchor)
    // A zero-second measurement is the legacy array-format sentinel and, in
    // practice, also the result of retroactive checking. Do not let it drag the
    // empirical ratio toward an impossible "instantaneous" pace.
    return (
      info.completedAtSec !== null &&
      info.actualSec !== null &&
      info.actualSec > 0 &&
      budget !== null &&
      budget !== undefined
    )
  })
  const doneBudgetSec = completedBudgeted.reduce(
    (sum, info) => sum + (budgetByAnchor.get(info.anchor) ?? 0),
    0
  )
  const doneActualSec = completedBudgeted.reduce((sum, info) => sum + (info.actualSec ?? 0), 0)
  const observedRatio = doneBudgetSec > 0 ? doneActualSec / doneBudgetSec : null
  const ratio =
    observedRatio !== null && Number.isFinite(observedRatio) && observedRatio > 0
      ? Math.min(2.5, Math.max(0.25, observedRatio))
      : null

  let remainingBudgetSec = 0
  let unbudgetedRemaining = 0
  let projectedRemainingSec = 0
  if (ratio !== null) {
    for (const scene of scenes) {
      const info = infoByAnchor.get(scene.anchor)
      if (info?.completedAtSec !== null && info?.completedAtSec !== undefined && !info.isCurrent) continue
      const budget = budgetByAnchor.get(scene.anchor) ?? null
      if (budget === null) {
        unbudgetedRemaining++
        continue
      }
      remainingBudgetSec += budget
      if (info?.isCurrent) {
        const currentElapsed = info.currentElapsedSec ?? 0
        projectedRemainingSec += Math.max(0, budget * ratio - currentElapsed)
      } else {
        projectedRemainingSec += budget * ratio
      }
    }
  } else {
    remainingBudgetSec = scenes.reduce((sum, scene) => {
      const info = infoByAnchor.get(scene.anchor)
      const done = info?.completedAtSec !== null && info?.completedAtSec !== undefined
      return sum + (!done ? (budgetByAnchor.get(scene.anchor) ?? 0) : 0)
    }, 0)
    unbudgetedRemaining = scenes.filter((scene) => {
      const info = infoByAnchor.get(scene.anchor)
      const done = info?.completedAtSec !== null && info?.completedAtSec !== undefined
      return !done && budgetByAnchor.get(scene.anchor) === null
    }).length
  }

  if (ratio === null || totalBudgetSec <= 0) {
    return {
      state: 'unknown',
      basisCount: completedBudgeted.length,
      observedRatio,
      ratio: null,
      doneBudgetSec,
      doneActualSec,
      totalBudgetSec,
      remainingBudgetSec,
      projectedTotalSec: null,
      projectedSlipSec: null,
      unbudgetedRemaining
    }
  }

  const projectedTotalSec = Math.max(0, Math.floor(elapsedSec)) + projectedRemainingSec
  const projectedSlipSec = projectedTotalSec - totalBudgetSec
  const state =
    projectedSlipSec > onPaceThresholdSec
      ? 'behind'
      : projectedSlipSec < -onPaceThresholdSec
        ? 'ahead'
        : 'on-pace'

  return {
    state,
    basisCount: completedBudgeted.length,
    observedRatio,
    ratio,
    doneBudgetSec,
    doneActualSec,
    totalBudgetSec,
    remainingBudgetSec,
    projectedTotalSec,
    projectedSlipSec,
    unbudgetedRemaining
  }
}

/** Next incomplete section after `afterAnchor`, wrapping to the first incomplete one. */
export function findNextSceneAnchor(
  scenes: PacingScene[],
  checked: ChecklistState,
  afterAnchor?: string | null
): string | null {
  const incomplete = scenes.filter((scene) => !(scene.anchor in checked))
  if (!incomplete.length) return null
  const afterIndex = afterAnchor ? scenes.findIndex((scene) => scene.anchor === afterAnchor) : -1
  if (afterIndex >= 0) {
    const later = scenes.slice(afterIndex + 1).find((scene) => !(scene.anchor in checked))
    if (later) return later.anchor
  }
  return incomplete[0].anchor
}

/** Human scene title without parser budgeting/optional annotations. */
export function cleanSceneTitle(title: string): string {
  return title
    .replace(/^\d+\.\s*/, '')
    .replace(/\s*\([^)]*\d+\s*min[^)]*\)/gi, '')
    .replace(/\s*\((?:voliteln[^)]*|optional[^)]*|odbočka[^)]*|škrtni[^)]*)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
