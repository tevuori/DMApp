import { app } from 'electron'
import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import { join } from 'path'
import type {
  CanonFact,
  CombatCommit,
  CombatEvent,
  CombatState,
  DbNpc,
  DiceMacro,
  Hook,
  LootItem,
  NpcRelation,
  SessionEvent,
  SessionEventKind,
  SessionRun,
  SessionUiState
} from '../shared/types'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (db) return db
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  db = new Database(join(dir, 'dmapp.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.exec(`
    CREATE TABLE IF NOT EXISTS npc (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT DEFAULT '',
      status TEXT DEFAULT 'alive',
      canon INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      UNIQUE(campaign, name)
    );
    CREATE TABLE IF NOT EXISTS npc_relation (
      id INTEGER PRIMARY KEY,
      npc_a INTEGER NOT NULL REFERENCES npc(id) ON DELETE CASCADE,
      npc_b INTEGER NOT NULL REFERENCES npc(id) ON DELETE CASCADE,
      relation TEXT NOT NULL,
      note TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS canon_fact (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      session TEXT DEFAULT '',
      fact TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('confirmed','proposed')),
      source TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS hook (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      pc TEXT DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done'))
    );
    CREATE TABLE IF NOT EXISTS loot_item (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      item TEXT NOT NULL,
      holder TEXT DEFAULT '',
      session TEXT DEFAULT '',
      note TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'held' CHECK(status IN ('held','spent','sold','lost')),
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS asset (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      kind TEXT DEFAULT '',
      prompt TEXT DEFAULT '',
      path TEXT DEFAULT '',
      status TEXT DEFAULT 'draft',
      UNIQUE(campaign, asset_id)
    );
    CREATE TABLE IF NOT EXISTS monster (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      json TEXT NOT NULL,
      fetched_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS roll_log (
      id INTEGER PRIMARY KEY,
      expression TEXT NOT NULL,
      total INTEGER NOT NULL,
      detail TEXT DEFAULT '',
      label TEXT DEFAULT '',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS llm_log (
      id INTEGER PRIMARY KEY,
      kind TEXT DEFAULT 'chat',
      model TEXT DEFAULT '',
      prompt TEXT DEFAULT '',
      response TEXT DEFAULT '',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS combat (
      id TEXT PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('setup','active','finished')),
      round INTEGER NOT NULL DEFAULT 0,
      active_id TEXT,
      state_json TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS combat_event (
      id INTEGER PRIMARY KEY,
      combat_id TEXT NOT NULL REFERENCES combat(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      round INTEGER NOT NULL,
      kind TEXT NOT NULL,
      actor TEXT DEFAULT '',
      target TEXT DEFAULT '',
      text TEXT NOT NULL,
      data_json TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS combat_lookup ON combat(campaign, file_rel, status, updated_at);
    CREATE INDEX IF NOT EXISTS combat_event_lookup ON combat_event(combat_id, id);
    CREATE TABLE IF NOT EXISTS session_run (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT DEFAULT '',
      title TEXT DEFAULT '',
      started_at TEXT DEFAULT (datetime('now')),
      ended_at TEXT
    );
    CREATE TABLE IF NOT EXISTS session_event (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN (
        'note',
        'roll',
        'monster_kill',
        'loot_add',
        'loot_status',
        'npc_status'
      )),
      text TEXT NOT NULL,
      data TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS session_event_session_idx
      ON session_event(session_id, id);
    CREATE INDEX IF NOT EXISTS session_run_active_idx
      ON session_run(ended_at);
    CREATE TABLE IF NOT EXISTS session_ui_state (
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL,
      checklist_json TEXT NOT NULL DEFAULT '{}',
      elapsed_ms INTEGER NOT NULL DEFAULT 0,
      running_since_ms INTEGER,
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (campaign, file_rel)
    );
    CREATE TABLE IF NOT EXISTS dice_macro (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      name TEXT NOT NULL,
      expression TEXT NOT NULL,
      target_name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(campaign, name, target_name)
    );
    CREATE INDEX IF NOT EXISTS dice_macro_campaign_idx ON dice_macro(campaign, target_name, name);
    CREATE VIRTUAL TABLE IF NOT EXISTS canon_fts USING fts5(
      fact, campaign, session, content='canon_fact', content_rowid='id'
    );
    CREATE TRIGGER IF NOT EXISTS canon_ai AFTER INSERT ON canon_fact BEGIN
      INSERT INTO canon_fts(rowid, fact, campaign, session)
      VALUES (new.id, new.fact, new.campaign, new.session);
    END;
    CREATE TRIGGER IF NOT EXISTS canon_ad AFTER DELETE ON canon_fact BEGIN
      INSERT INTO canon_fts(canon_fts, rowid, fact, campaign, session)
      VALUES ('delete', old.id, old.fact, old.campaign, old.session);
    END;
  `)
  return db
}

// ---- live session log ----

const SESSION_EVENT_KINDS = new Set<SessionEventKind>([
  'note',
  'roll',
  'monster_kill',
  'loot_add',
  'loot_status',
  'npc_status'
])

const LOOT_STATUS_CS: Record<LootItem['status'], string> = {
  held: 'nese se',
  spent: 'utraceno',
  sold: 'prodáno',
  lost: 'ztraceno'
}

const NPC_STATUS_CS: Record<string, string> = {
  alive: 'živá',
  dead: 'mrtvá',
  hostile: 'nepřátelská',
  missing: 'nezvěstná'
}

function asJson(data: unknown): string {
  try {
    return JSON.stringify(data ?? {})
  } catch {
    return '{}'
  }
}

export function startSession(campaign: string, fileRel: string, title: string): number {
  if (getActiveSession()) throw new Error('Už existuje neuzavřená session log.')
  return getDb()
    .prepare('INSERT INTO session_run (campaign, file_rel, title) VALUES (?, ?, ?)')
    .run(campaign, fileRel, title).lastInsertRowid as number
}

export function getActiveSession(): SessionRun | null {
  return (
    (getDb()
      .prepare('SELECT * FROM session_run WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1')
      .get() as SessionRun | undefined) ?? null
  )
}

export function endSession(id: number): void {
  getDb().prepare("UPDATE session_run SET ended_at = datetime('now') WHERE id = ?").run(id)
}

export function listRecentSessions(
  campaign: string,
  fileRel?: string,
  limit = 10
): SessionRun[] {
  const n = Math.max(1, Math.min(Math.floor(limit), 50))
  if (fileRel) {
    return getDb()
      .prepare('SELECT * FROM session_run WHERE campaign = ? AND file_rel = ? ORDER BY id DESC LIMIT ?')
      .all(campaign, fileRel, n) as SessionRun[]
  }
  return getDb()
    .prepare('SELECT * FROM session_run WHERE campaign = ? ORDER BY id DESC LIMIT ?')
    .all(campaign, n) as SessionRun[]
}

export function listSessionEvents(sessionId: number): SessionEvent[] {
  return getDb()
    .prepare('SELECT * FROM session_event WHERE session_id = ? ORDER BY id')
    .all(sessionId) as SessionEvent[]
}

export function addSessionEvent(
  sessionId: number,
  kind: SessionEventKind,
  text: string,
  data: unknown = {}
): number {
  if (!SESSION_EVENT_KINDS.has(kind)) throw new Error(`Neznámý typ session eventu: ${kind}`)
  const session = getDb().prepare('SELECT * FROM session_run WHERE id = ?').get(sessionId) as
    | SessionRun
    | undefined
  if (!session) throw new Error('Session log neexistuje.')
  if (!text.trim()) throw new Error('Prázdný text session eventu.')
  return getDb()
    .prepare(
      'INSERT INTO session_event (session_id, campaign, kind, text, data) VALUES (?, ?, ?, ?, ?)'
    )
    .run(sessionId, session.campaign, kind, text.trim(), asJson(data)).lastInsertRowid as number
}

function insertActiveSessionEvent(
  kind: SessionEventKind,
  text: string,
  data: unknown,
  campaign?: string
): boolean {
  const active = getActiveSession()
  if (!active) return false
  if (campaign !== undefined && active.campaign !== campaign) return false
  addSessionEvent(active.id, kind, text, data)
  return true
}

function appendActiveSessionEvent(
  kind: SessionEventKind,
  text: string,
  data: unknown,
  campaign?: string
): void {
  try {
    insertActiveSessionEvent(kind, text, data, campaign)
  } catch (err) {
    console.error('session event insert failed', err)
  }
}

// ---- persistent checklist/timer state per session document ----

interface SessionUiStateRow {
  campaign: string
  file_rel: string
  checklist_json: string
  elapsed_ms: number
  running_since_ms: number | null
  updated_at: string
}

function sessionUiStateFromRow(row: SessionUiStateRow): SessionUiState {
  return {
    campaign: row.campaign,
    fileRel: row.file_rel,
    checklistJson: row.checklist_json,
    elapsedMs: row.elapsed_ms,
    runningSinceMs: row.running_since_ms,
    updatedAt: row.updated_at
  }
}

export function getSessionUiState(campaign: string, fileRel: string): SessionUiState | null {
  const row = getDb()
    .prepare('SELECT * FROM session_ui_state WHERE campaign = ? AND file_rel = ?')
    .get(campaign, fileRel) as SessionUiStateRow | undefined
  return row ? sessionUiStateFromRow(row) : null
}

export function saveSessionUiState(state: {
  campaign: string
  fileRel: string
  checklistJson: string
  elapsedMs: number
  runningSinceMs: number | null
}): void {
  getDb()
    .prepare(
      `INSERT INTO session_ui_state
        (campaign, file_rel, checklist_json, elapsed_ms, running_since_ms, updated_at)
       VALUES (@campaign, @fileRel, @checklistJson, @elapsedMs, @runningSinceMs, datetime('now'))
       ON CONFLICT(campaign, file_rel) DO UPDATE SET
        checklist_json = excluded.checklist_json,
        elapsed_ms = excluded.elapsed_ms,
        running_since_ms = excluded.running_since_ms,
        updated_at = datetime('now')`
    )
    .run({
      campaign: state.campaign,
      fileRel: state.fileRel,
      checklistJson: state.checklistJson,
      elapsedMs: Math.max(0, Math.floor(state.elapsedMs)),
      runningSinceMs: state.runningSinceMs === null ? null : Math.floor(state.runningSinceMs)
    })
}

// ---- custom dice macros ----

interface DiceMacroRow {
  id: number
  campaign: string
  name: string
  expression: string
  target_name: string
  notes: string
  created_at: string
}

function diceMacroFromRow(row: DiceMacroRow): DiceMacro {
  return {
    id: row.id,
    campaign: row.campaign,
    name: row.name,
    expression: row.expression,
    targetName: row.target_name,
    notes: row.notes,
    createdAt: row.created_at
  }
}

export function listDiceMacros(campaign: string): DiceMacro[] {
  const rows = getDb()
    .prepare('SELECT * FROM dice_macro WHERE campaign = ? ORDER BY target_name COLLATE NOCASE, name COLLATE NOCASE')
    .all(campaign) as DiceMacroRow[]
  return rows.map(diceMacroFromRow)
}

export function addDiceMacro(m: {
  campaign: string
  name: string
  expression: string
  targetName?: string
  notes?: string
}): number {
  return getDb()
    .prepare(
      `INSERT INTO dice_macro (campaign, name, expression, target_name, notes)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(campaign, name, target_name) DO UPDATE SET
         expression = excluded.expression,
         notes = excluded.notes`
    )
    .run(m.campaign, m.name.trim(), m.expression.trim(), m.targetName?.trim() ?? '', m.notes?.trim() ?? '')
    .lastInsertRowid as number
}

export function updateDiceMacro(
  id: number,
  fields: { name?: string; expression?: string; targetName?: string; notes?: string }
): void {
  const current = getDb().prepare('SELECT * FROM dice_macro WHERE id = ?').get(id) as DiceMacroRow | undefined
  if (!current) return
  getDb()
    .prepare('UPDATE dice_macro SET name = ?, expression = ?, target_name = ?, notes = ? WHERE id = ?')
    .run(
      fields.name?.trim() ?? current.name,
      fields.expression?.trim() ?? current.expression,
      fields.targetName?.trim() ?? current.target_name,
      fields.notes?.trim() ?? current.notes,
      id
    )
}

export function deleteDiceMacro(id: number): void {
  getDb().prepare('DELETE FROM dice_macro WHERE id = ?').run(id)
}

export function recordRoll(entry: {
  expression: string
  total: number
  detail: string
  label: string
}): void {
  const database = getDb()
  const insert = database.transaction(() => {
    database
      .prepare('INSERT INTO roll_log (expression, total, detail, label) VALUES (?, ?, ?, ?)')
      .run(entry.expression, entry.total, entry.detail, entry.label)
    const rollText = `${entry.label ? `${entry.label}: ` : ''}${entry.expression} = ${entry.total}`
    insertActiveSessionEvent('roll', rollText, entry)
  })
  insert()
}

export function listNpcs(campaign: string): DbNpc[] {
  return getDb()
    .prepare('SELECT * FROM npc WHERE campaign = ? ORDER BY name COLLATE NOCASE')
    .all(campaign) as DbNpc[]
}

export function upsertNpc(n: Omit<DbNpc, 'id'>): void {
  getDb()
    .prepare(
      `INSERT INTO npc (campaign, name, role, status, canon, notes)
       VALUES (@campaign, @name, @role, @status, @canon, @notes)
       ON CONFLICT(campaign, name) DO UPDATE SET role = excluded.role`
    )
    .run(n)
}

export function listCanon(campaign: string): CanonFact[] {
  return getDb()
    .prepare('SELECT * FROM canon_fact WHERE campaign = ? ORDER BY id DESC')
    .all(campaign) as CanonFact[]
}

export function addCanon(f: Omit<CanonFact, 'id'>): number {
  return getDb()
    .prepare(
      'INSERT INTO canon_fact (campaign, session, fact, status, source) VALUES (?, ?, ?, ?, ?)'
    )
    .run(f.campaign, f.session, f.fact, f.status, f.source).lastInsertRowid as number
}

export function setCanonStatus(id: number, status: 'confirmed' | 'proposed'): void {
  getDb().prepare('UPDATE canon_fact SET status = ? WHERE id = ?').run(status, id)
}

export function searchCanon(campaign: string, query: string): CanonFact[] {
  return getDb()
    .prepare(
      `SELECT c.* FROM canon_fact c
       JOIN canon_fts f ON f.rowid = c.id
       WHERE canon_fts MATCH ? AND c.campaign = ?
       ORDER BY rank`
    )
    .all(query, campaign) as CanonFact[]
}

export function deleteNpc(id: number): void {
  getDb().prepare('DELETE FROM npc WHERE id = ?').run(id)
}

export function updateNpc(
  id: number,
  fields: { status?: string; notes?: string; role?: string }
): void {
  const entries = Object.entries(fields).filter(([k]) => ['status', 'notes', 'role'].includes(k))
  const sets = entries.map(([k]) => `${k} = @${k}`).join(', ')
  if (!sets) return
  const before = getDb().prepare('SELECT * FROM npc WHERE id = ?').get(id) as DbNpc | undefined
  getDb()
    .prepare(`UPDATE npc SET ${sets} WHERE id = @id`)
    .run({ id, ...Object.fromEntries(entries) })
  if (before && fields.status !== undefined && fields.status !== before.status) {
    const from = NPC_STATUS_CS[before.status] ?? before.status
    const to = NPC_STATUS_CS[fields.status] ?? fields.status
    appendActiveSessionEvent(
      'npc_status',
      `NPC ${before.name}: ${from} → ${to}`,
      { npcId: before.id, name: before.name, from: before.status, to: fields.status },
      before.campaign
    )
  }
}

export function listRelations(campaign: string): NpcRelation[] {
  return getDb()
    .prepare(
      `SELECT r.*, a.name AS a_name, b.name AS b_name FROM npc_relation r
       JOIN npc a ON a.id = r.npc_a JOIN npc b ON b.id = r.npc_b
       WHERE a.campaign = ? ORDER BY r.id`
    )
    .all(campaign) as NpcRelation[]
}

export function addRelation(
  npcA: number,
  npcB: number,
  relation: string,
  note: string
): number {
  return getDb()
    .prepare('INSERT INTO npc_relation (npc_a, npc_b, relation, note) VALUES (?, ?, ?, ?)')
    .run(npcA, npcB, relation, note).lastInsertRowid as number
}

export function deleteRelation(id: number): void {
  getDb().prepare('DELETE FROM npc_relation WHERE id = ?').run(id)
}

export function listHooks(campaign: string): Hook[] {
  return getDb()
    .prepare("SELECT * FROM hook WHERE campaign = ? AND status = 'open' ORDER BY id")
    .all(campaign) as Hook[]
}

export function addHook(campaign: string, pc: string, text: string): number {
  return getDb()
    .prepare("INSERT INTO hook (campaign, pc, text, status) VALUES (?, ?, ?, 'open')")
    .run(campaign, pc, text).lastInsertRowid as number
}

export function setHookStatus(id: number, status: 'open' | 'done'): void {
  getDb().prepare('UPDATE hook SET status = ? WHERE id = ?').run(status, id)
}

export function listLoot(campaign: string): LootItem[] {
  return getDb()
    .prepare('SELECT * FROM loot_item WHERE campaign = ? ORDER BY status = \'held\' DESC, id DESC')
    .all(campaign) as LootItem[]
}

export function addLoot(l: Omit<LootItem, 'id' | 'created_at'>): number {
  const id = getDb()
    .prepare('INSERT INTO loot_item (campaign, item, holder, session, note, status) VALUES (?, ?, ?, ?, ?, ?)')
    .run(l.campaign, l.item, l.holder, l.session, l.note, l.status).lastInsertRowid as number
  appendActiveSessionEvent(
    'loot_add',
    `Získali loot: ${l.item}${l.holder ? ` — nese ${l.holder}` : ''}`,
    { lootId: id, item: l.item, holder: l.holder, note: l.note, status: l.status },
    l.campaign
  )
  return id
}

export function setLootStatus(id: number, status: LootItem['status']): void {
  const before = getDb().prepare('SELECT * FROM loot_item WHERE id = ?').get(id) as
    | LootItem
    | undefined
  getDb().prepare('UPDATE loot_item SET status = ? WHERE id = ?').run(status, id)
  if (before && before.status !== status) {
    appendActiveSessionEvent(
      'loot_status',
      `Loot ${before.item}: ${LOOT_STATUS_CS[before.status]} → ${LOOT_STATUS_CS[status]}`,
      { lootId: before.id, item: before.item, from: before.status, to: status },
      before.campaign
    )
  }
}

export function deleteLoot(id: number): void {
  getDb().prepare('DELETE FROM loot_item WHERE id = ?').run(id)
}

export function saveMonster(slug: string, name: string, json: string): void {
  getDb()
    .prepare(
      'INSERT INTO monster (slug, name, json) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET name = excluded.name, json = excluded.json, fetched_at = datetime(\'now\')'
    )
    .run(slug, name, json)
}

export function getMonster(slug: string): string | null {
  const row = getDb().prepare('SELECT json FROM monster WHERE slug = ?').get(slug) as
    | { json: string }
    | undefined
  return row?.json ?? null
}

export function listMonsters(): { slug: string; name: string; fetched_at: string }[] {
  return getDb()
    .prepare('SELECT slug, name, fetched_at FROM monster ORDER BY name')
    .all() as { slug: string; name: string; fetched_at: string }[]
}

// ---- combat tracker persistence ----

interface CombatRow {
  id: string
  campaign: string
  file_rel: string
  name: string
  status: CombatState['status']
  round: number
  active_id: string | null
  state_json: string
}

interface CombatEventRow {
  id: number
  combat_id: string
  campaign: string
  file_rel: string
  round: number
  kind: CombatEvent['kind']
  actor: string
  target: string
  text: string
  data_json: string
  ts: string
}

function combatFromRow(row: CombatRow): CombatState {
  const state = JSON.parse(row.state_json) as CombatState
  return {
    ...state,
    id: row.id,
    campaign: row.campaign,
    fileRel: row.file_rel,
    name: row.name,
    status: row.status,
    round: row.round,
    activeId: row.active_id
  }
}

export function saveCombatState(state: CombatState): void {
  getDb()
    .prepare(
      `INSERT INTO combat (id, campaign, file_rel, name, status, round, active_id, state_json, created_at, updated_at)
       VALUES (@id, @campaign, @fileRel, @name, @status, @round, @activeId, @stateJson, @createdAt, @updatedAt)
       ON CONFLICT(id) DO UPDATE SET
         campaign = excluded.campaign,
         file_rel = excluded.file_rel,
         name = excluded.name,
         status = excluded.status,
         round = excluded.round,
         active_id = excluded.active_id,
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`
    )
    .run({ ...state, activeId: state.activeId ?? null, stateJson: JSON.stringify(state) })
}

export function getActiveCombat(campaign: string, fileRel: string): CombatState | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM combat
       WHERE campaign = ? AND file_rel = ? AND status IN ('setup','active')
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(campaign, fileRel) as CombatRow | undefined
  return row ? combatFromRow(row) : null
}

export function getCombatEvents(combatId: string, limit = 500): CombatEvent[] {
  const rows = getDb()
    .prepare('SELECT * FROM combat_event WHERE combat_id = ? ORDER BY id DESC LIMIT ?')
    .all(combatId, limit > 0 ? limit : -1) as CombatEventRow[]
  return rows.reverse().map((r) => ({
    id: r.id,
    combatId: r.combat_id,
    campaign: r.campaign,
    fileRel: r.file_rel,
    round: r.round,
    kind: r.kind,
    actor: r.actor,
    target: r.target,
    text: r.text,
    dataJson: r.data_json,
    ts: r.ts
  }))
}

export function commitCombat(commit: CombatCommit): void {
  const insertEvent = getDb().prepare(
    `INSERT INTO combat_event
      (combat_id, campaign, file_rel, round, kind, actor, target, text, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  getDb().transaction(() => {
    saveCombatState(commit.state)
    for (const ev of commit.events) {
      insertEvent.run(
        ev.combatId,
        ev.campaign,
        ev.fileRel,
        ev.round,
        ev.kind,
        ev.actor ?? '',
        ev.target ?? '',
        ev.text,
        ev.dataJson ?? '{}'
      )
    }
  })()
}

export function deleteCombat(id: string): void {
  getDb().prepare('DELETE FROM combat WHERE id = ?').run(id)
}
