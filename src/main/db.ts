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
  Hook,
  LootItem,
  NpcRelation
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
  const sets = Object.keys(fields)
    .map((k) => `${k} = @${k}`)
    .join(', ')
  if (!sets) return
  getDb()
    .prepare(`UPDATE npc SET ${sets} WHERE id = @id`)
    .run({ id, ...fields })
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
  return getDb()
    .prepare('INSERT INTO loot_item (campaign, item, holder, session, note, status) VALUES (?, ?, ?, ?, ?, ?)')
    .run(l.campaign, l.item, l.holder, l.session, l.note, l.status).lastInsertRowid as number
}

export function setLootStatus(id: number, status: LootItem['status']): void {
  getDb().prepare('UPDATE loot_item SET status = ? WHERE id = ?').run(status, id)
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
