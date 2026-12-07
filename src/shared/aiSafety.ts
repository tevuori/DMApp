import type { AiWriteOperation, AiWriteOpStatus } from './types'

/**
 * Pragmatic unified diff for document mutations. The tools currently only
 * insert text, so a common-prefix/common-suffix hunk is compact, fast even
 * for large markdown files, and still correct for arbitrary line edits.
 */
export function computeUnifiedDiff(before: string, after: string, context = 3): string {
  if (before === after) return ''
  const oldLines = before.replace(/\r\n/g, '\n').split('\n')
  const newLines = after.replace(/\r\n/g, '\n').split('\n')

  let prefix = 0
  const shorter = Math.min(oldLines.length, newLines.length)
  while (prefix < shorter && oldLines[prefix] === newLines[prefix]) prefix++

  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const oldMidEnd = oldLines.length - suffix
  const newMidEnd = newLines.length - suffix
  const removed = oldLines.slice(prefix, oldMidEnd)
  const added = newLines.slice(prefix, newMidEnd)
  const contextStart = Math.max(0, prefix - context)
  const leading = oldLines.slice(contextStart, prefix)
  const trailing = oldLines.slice(oldMidEnd, Math.min(oldLines.length, oldMidEnd + context))

  const beforeCount = leading.length + removed.length + trailing.length
  const afterCount = leading.length + added.length + trailing.length
  const out: string[] = [
    '--- před AI změnou',
    '+++ po AI změně',
    `@@ -${contextStart + 1},${beforeCount} +${contextStart + 1},${afterCount} @@`
  ]
  for (const line of leading) out.push(` ${line}`)
  for (const line of removed) out.push(`-${line}`)
  for (const line of added) out.push(`+${line}`)
  for (const line of trailing) out.push(` ${line}`)
  return out.join('\n')
}

export interface RotationEntry {
  id: number
  fileRel: string
}

/**
 * `entries` must be newest-first. Returns ids outside the newest `keep`
 * entries of each file; rollback chains do not rely on other rows because
 * every operation embeds its own compressed snapshots.
 */
export function idsOutsideSnapshotRotation(
  entries: RotationEntry[],
  keep: number
): number[] {
  const limit = Math.max(1, Math.floor(keep))
  const seen = new Map<string, number>()
  const doomed: number[] = []
  for (const entry of entries) {
    const count = (seen.get(entry.fileRel) ?? 0) + 1
    seen.set(entry.fileRel, count)
    if (count > limit) doomed.push(entry.id)
  }
  return doomed
}

export const AI_OP_STATUS_CS: Record<AiWriteOpStatus, string> = {
  applied: 'provedeno',
  'dry-run': 'dry-run',
  rejected: 'zamítnuto',
  'rolled-back': 'vráceno'
}

/** Compact Czech one-line representation used in history/tests/notifications. */
export function formatAiOperationLog(op: Pick<AiWriteOperation, 'tool' | 'fileRel' | 'summary' | 'status' | 'ts'>): string {
  return `[${op.ts}] ${op.tool} — ${op.fileRel}: ${op.summary} (${AI_OP_STATUS_CS[op.status]})`
}
