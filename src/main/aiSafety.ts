import { readFileSync, writeFileSync } from 'fs'
import { gunzipSync, gzipSync } from 'zlib'
import type { AiApprovalRequest, AiWriteOperation, AiWriteOpStatus } from '../shared/types'
import { computeUnifiedDiff, idsOutsideSnapshotRotation } from '../shared/aiSafety'
import { resolveInWorkspace } from './campaigns'
import { getDb } from './db'
import { getSettings } from './settings'

export type AiApprovalFn = (request: Omit<AiApprovalRequest, 'id'>) => Promise<boolean>

interface OpRow {
  id: number
  tool: string
  file_rel: string
  args_json: string
  summary: string
  before_gz: Uint8Array
  after_gz: Uint8Array
  diff: string
  dry_run: number
  status: AiWriteOpStatus
  rollback_of: number | null
  snapshots_expired: number
  ts: string
}

function pack(text: string): Buffer {
  return gzipSync(Buffer.from(text, 'utf-8'))
}

function unpack(blob: Uint8Array): string {
  return gunzipSync(Buffer.from(blob)).toString('utf-8')
}

/** Keep arguments auditable without duplicating whole markdown payloads uncompressed. */
function compactArgs(args: Record<string, unknown>): string {
  const compacted = Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      typeof value === 'string' && value.length > 500
        ? `${value.slice(0, 220)}… [zkráceno, celkem ${value.length} znaků]`
        : value
    ])
  )
  return JSON.stringify(compacted)
}

function rowToOperation(row: OpRow): AiWriteOperation {
  return {
    id: row.id,
    tool: row.tool,
    fileRel: row.file_rel,
    argsJson: row.args_json,
    summary: row.summary,
    diff: row.diff,
    dryRun: row.dry_run === 1,
    status: row.status,
    rollbackOf: row.rollback_of,
    snapshotsExpired: row.snapshots_expired === 1,
    ts: row.ts
  }
}

function pruneSnapshots(fileRel: string): void {
  const keep = getSettings().aiSafety.snapshotKeep
  const rows = getDb()
    .prepare('SELECT id, file_rel AS fileRel FROM ai_write_op WHERE file_rel = ? ORDER BY id DESC')
    .all(fileRel) as { id: number; fileRel: string }[]
  // Metadata/history is persistent; only the large compressed payloads rotate.
  const empty = pack('')
  const expire = getDb().prepare(
    'UPDATE ai_write_op SET before_gz = ?, after_gz = ?, snapshots_expired = 1 WHERE id = ?'
  )
  for (const id of idsOutsideSnapshotRotation(rows, keep)) {
    expire.run(empty, empty, id)
  }
}

function insertOperation(input: {
  tool: string
  fileRel: string
  argsJson: string
  summary: string
  before: string
  after: string
  diff: string
  dryRun: boolean
  status: AiWriteOpStatus
  rollbackOf?: number | null
}): number {
  const id = getDb()
    .prepare(
      `INSERT INTO ai_write_op
        (tool, file_rel, args_json, summary, before_gz, after_gz, diff, dry_run, status, rollback_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.tool,
      input.fileRel,
      input.argsJson,
      input.summary,
      pack(input.before),
      pack(input.after),
      input.diff,
      input.dryRun ? 1 : 0,
      input.status,
      input.rollbackOf ?? null
    ).lastInsertRowid as number
  pruneSnapshots(input.fileRel)
  return id
}

export interface GuardedWriteInput {
  fileRel: string
  tool: string
  args: Record<string, unknown>
  summary: string
  /** computes the complete next document content from the current content */
  mutate: (before: string) => string
  approve?: AiApprovalFn
}

export interface GuardedWriteResult {
  state: 'applied' | 'dry-run' | 'rejected' | 'unchanged'
  opId?: number
  before: string
  after: string
  diff: string
}

/**
 * The single protected write path for LLM document tools. It snapshots both
 * sides compressed in SQLite, optionally asks the renderer to approve a diff,
 * supports global dry-run, and rotates old per-file snapshots.
 */
export async function guardedDocumentWrite(input: GuardedWriteInput): Promise<GuardedWriteResult> {
  const abs = resolveInWorkspace(input.fileRel)
  if (!abs) throw new Error('soubor mimo workspace')
  const before = readFileSync(abs, 'utf-8')
  const after = input.mutate(before)
  const diff = computeUnifiedDiff(before, after)
  const base = {
    before,
    after,
    diff
  }
  if (before === after) return { ...base, state: 'unchanged' }

  const argsJson = compactArgs(input.args ?? {})
  const safety = getSettings().aiSafety
  if (safety.dryRun) {
    const opId = insertOperation({
      tool: input.tool,
      fileRel: input.fileRel,
      argsJson,
      summary: input.summary,
      before,
      after,
      diff,
      dryRun: true,
      status: 'dry-run'
    })
    return { ...base, state: 'dry-run', opId }
  }

  let approved = true
  if (!safety.autoApprove) {
    approved = input.approve
      ? await input.approve({
          tool: input.tool,
          fileRel: input.fileRel,
          summary: input.summary,
          diff,
          argsJson
        })
      : false
  }
  if (!approved) {
    const opId = insertOperation({
      tool: input.tool,
      fileRel: input.fileRel,
      argsJson,
      summary: input.summary,
      before,
      after,
      diff,
      dryRun: false,
      status: 'rejected'
    })
    return { ...base, state: 'rejected', opId }
  }

  // Approval can sit open while the DM edits the file manually. Never smash
  // those newer edits with a diff computed against a stale snapshot.
  if (readFileSync(abs, 'utf-8') !== before) {
    throw new Error('Dokument se mezitím změnil — AI zápis byl pro bezpečnost zrušen, zkus to znovu.')
  }
  // Persist the compact before/after snapshot first — the write is only then
  // attempted. If the filesystem write itself fails, the inert log row is removed.
  const opId = insertOperation({
    tool: input.tool,
    fileRel: input.fileRel,
    argsJson,
    summary: input.summary,
    before,
    after,
    diff,
    dryRun: false,
    status: 'applied'
  })
  try {
    writeFileSync(abs, after, 'utf-8')
  } catch (err) {
    getDb().prepare('DELETE FROM ai_write_op WHERE id = ?').run(opId)
    throw err
  }
  return { ...base, state: 'applied', opId }
}

export function listAiWriteOperations(limit = 50): AiWriteOperation[] {
  const n = Math.max(1, Math.min(Math.floor(limit), 200))
  const rows = getDb()
    .prepare(
      `SELECT id, tool, file_rel, args_json, summary, diff, dry_run, status, rollback_of,
              snapshots_expired, ts, before_gz, after_gz
       FROM ai_write_op ORDER BY id DESC LIMIT ?`
    )
    .all(n) as OpRow[]
  return rows.map(rowToOperation)
}

/**
 * Restore the `before` snapshot of the newest applied operation (or a chosen
 * one). The restore itself is logged as an applied undo operation containing a
 * snapshot of the pre-restore file, so invoking rollback on that entry acts as redo.
 */
export function rollbackAiWriteOperation(opId?: number): { ok: boolean; message: string } {
  const database = getDb()
  const row = (
    opId
      ? database.prepare('SELECT * FROM ai_write_op WHERE id = ?').get(opId)
      : database
          .prepare(
            "SELECT * FROM ai_write_op WHERE status = 'applied' AND snapshots_expired = 0 ORDER BY id DESC LIMIT 1"
          )
          .get()
  ) as OpRow | undefined
  if (!row) return { ok: false, message: 'Není co vracet — žádná obnovitelná provedená AI změna.' }
  if (row.status !== 'applied') {
    return { ok: false, message: 'Tuto operaci už nelze vrátit (není ve stavu provedeno).' }
  }
  if (row.snapshots_expired === 1) {
    return { ok: false, message: 'Snapshot této starší operace už byl rotován.' }
  }
  const abs = resolveInWorkspace(row.file_rel)
  if (!abs) return { ok: false, message: 'Soubor už není dostupný ve workspace.' }

  try {
    const current = readFileSync(abs, 'utf-8')
    const restored = unpack(row.before_gz)
    // The pre-restore snapshot is durable before the restore itself touches the file.
    const undoId = insertOperation({
      tool: `undo:${row.tool}`,
      fileRel: row.file_rel,
      argsJson: JSON.stringify({ rollbackOf: row.id }),
      summary: `Rollback: ${row.summary}`,
      before: current,
      after: restored,
      diff: computeUnifiedDiff(current, restored),
      dryRun: false,
      status: 'applied',
      rollbackOf: row.id
    })
    try {
      writeFileSync(abs, restored, 'utf-8')
    } catch (err) {
      database.prepare('DELETE FROM ai_write_op WHERE id = ?').run(undoId)
      throw err
    }
    database.prepare("UPDATE ai_write_op SET status = 'rolled-back' WHERE id = ?").run(row.id)
    return { ok: true, message: `Změna vrácena (historie #${undoId}).` }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
