import { app } from 'electron'
import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import type {
  CanonEvent,
  CanonFact,
  CombatCommit,
  CombatEvent,
  CombatState,
  Combatant,
  DbEntity,
  EncounterPreset,
  EncounterPresetEntry,
  DbNpc,
  EntityAlias,
  EntityWithAliases,
  DiceMacro,
  Hook,
  LootItem,
  NpcRelation,
  PartySnapshot,
  PcItem,
  PlayerCharacter,
  PartyMember,
  SessionEvent,
  SessionEventKind,
  SessionRun,
  SessionUiState,
  CampaignClock,
  StickyNote,
  AssistantHint, AssistantHintStatus, TranscriptSegment
} from '../shared/types'
import { canAttune, clampHp, computePartySnapshot, parsePcConditions } from '../shared/partyMath'
import { serializeAssistantActionSuggestions } from '../shared/assistantActions'

/** diacritic/case-insensitive fold for Czech text matching */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
}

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
    CREATE TABLE IF NOT EXISTS ai_write_op (
      id INTEGER PRIMARY KEY,
      tool TEXT NOT NULL,
      file_rel TEXT NOT NULL,
      args_json TEXT DEFAULT '{}',
      summary TEXT DEFAULT '',
      before_gz BLOB NOT NULL,
      after_gz BLOB NOT NULL,
      diff TEXT DEFAULT '',
      dry_run INTEGER DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('applied','dry-run','rejected','rolled-back')),
      rollback_of INTEGER,
      snapshots_expired INTEGER DEFAULT 0,
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS ai_write_op_file_idx ON ai_write_op(file_rel, id);
    CREATE INDEX IF NOT EXISTS ai_write_op_status_idx ON ai_write_op(status, id);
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
      client_id TEXT NOT NULL DEFAULT '',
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
    -- combat_event_client_idx is intentionally created by migrateCombatEventClientId():
    -- legacy databases only gain client_id after the migration runs.
    CREATE TABLE IF NOT EXISTS encounter_preset (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      section_anchor TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL COLLATE NOCASE,
      entries_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(campaign, file_rel, section_anchor, name)
    );
    CREATE INDEX IF NOT EXISTS encounter_preset_lookup
      ON encounter_preset(campaign, file_rel, section_anchor, updated_at);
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
        'npc_status',
        'pc_damage',
        'pc_heal',
        'pc_condition',
        'combat_start',
        'combat_end',
        'combat_event',
        'time_advance'
      )),
      text TEXT NOT NULL,
      data TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS session_event_session_idx
      ON session_event(session_id, id);
    CREATE INDEX IF NOT EXISTS session_run_active_idx
      ON session_run(ended_at);
    CREATE TABLE IF NOT EXISTS transcript_segment (
      id INTEGER PRIMARY KEY,
      session_id INTEGER REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('mic','sys')),
      t0 REAL NOT NULL,
      t1 REAL NOT NULL,
      text TEXT NOT NULL,
      wall TEXT DEFAULT '',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS transcript_segment_session_idx
      ON transcript_segment(session_id, id);
    CREATE INDEX IF NOT EXISTS transcript_segment_campaign_idx
      ON transcript_segment(campaign, id);
    CREATE TABLE IF NOT EXISTS transcript_correction (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      mishearing_fold TEXT NOT NULL,
      canonical TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'auto' CHECK(source IN ('auto','manual')),
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(campaign, mishearing_fold)
    );
    CREATE TABLE IF NOT EXISTS assistant_hint (
      id INTEGER PRIMARY KEY,
      session_id INTEGER REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      kind TEXT NOT NULL,
      prompt_hint TEXT DEFAULT '',
      content TEXT NOT NULL,
      actions TEXT DEFAULT '[]',
      suggestions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','accepted','dismissed')),
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS assistant_hint_campaign_idx
      ON assistant_hint(campaign, id);
    CREATE TABLE IF NOT EXISTS assistant_usage (
      id INTEGER PRIMARY KEY,
      session_id INTEGER,
      campaign TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('tick','memory','manual')),
      model TEXT DEFAULT '',
      prompt_tokens INTEGER DEFAULT 0,
      completion_tokens INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS assistant_usage_session_idx
      ON assistant_usage(session_id, id);
    CREATE TABLE IF NOT EXISTS session_memory (
      session_id INTEGER PRIMARY KEY REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      last_segment_id INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS assistant_scan_state (
      session_id INTEGER PRIMARY KEY REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      last_segment_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS pc (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      name TEXT NOT NULL,
      player TEXT DEFAULT '',
      class_name TEXT DEFAULT '',
      level INTEGER DEFAULT 1,
      ac INTEGER DEFAULT 10,
      max_hp INTEGER DEFAULT 1,
      hp INTEGER DEFAULT 1,
      dex_mod INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL DEFAULT '{}',
      perc_bonus INTEGER DEFAULT 0,
      ins_bonus INTEGER DEFAULT 0,
      inv_bonus INTEGER DEFAULT 0,
      languages TEXT DEFAULT '',
      conditions TEXT DEFAULT '[]',
      notes TEXT DEFAULT '',
      UNIQUE(campaign, name)
    );
    CREATE TABLE IF NOT EXISTS pc_item (
      id INTEGER PRIMARY KEY,
      pc_id INTEGER NOT NULL REFERENCES pc(id) ON DELETE CASCADE,
      item TEXT NOT NULL,
      attuned INTEGER DEFAULT 0,
      note TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS pc_item_pc_idx ON pc_item(pc_id);
    CREATE TABLE IF NOT EXISTS entity (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'npc' CHECK(type IN ('npc','place','faction','artifact')),
      name TEXT NOT NULL,
      role TEXT DEFAULT '',
      status TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      UNIQUE(campaign, type, name)
    );
    CREATE TABLE IF NOT EXISTS entity_alias (
      id INTEGER PRIMARY KEY,
      entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      alias TEXT NOT NULL,
      alias_fold TEXT NOT NULL,
      UNIQUE(campaign, alias_fold)
    );
    CREATE TABLE IF NOT EXISTS lore_doc (
      campaign TEXT NOT NULL,
      rel TEXT NOT NULL,
      mtime INTEGER NOT NULL,
      size INTEGER NOT NULL,
      PRIMARY KEY (campaign, rel)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS lore_fts USING fts5(
      text,
      file UNINDEXED,
      line_no UNINDEXED,
      heading UNINDEXED,
      campaign UNINDEXED,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE TABLE IF NOT EXISTS rules_doc (
      rel TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('markdown','pdf')),
      owner_campaign TEXT NOT NULL,
      rule_like INTEGER NOT NULL DEFAULT 0,
      mtime INTEGER NOT NULL,
      size INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'ok',
      error TEXT DEFAULT '',
      format_version INTEGER NOT NULL DEFAULT 0,
      indexed_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS rules_doc_kind_status_idx ON rules_doc(kind, status);
    CREATE VIRTUAL TABLE IF NOT EXISTS rules_fts USING fts5(
      text,
      heading,
      file UNINDEXED,
      line_start UNINDEXED,
      line_end UNINDEXED,
      page UNINDEXED,
      kind UNINDEXED,
      owner_campaign UNINDEXED,
      rule_like UNINDEXED,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE TABLE IF NOT EXISTS rules_pdf_cache (
      rel TEXT PRIMARY KEY,
      mtime INTEGER NOT NULL,
      size INTEGER NOT NULL,
      text TEXT NOT NULL,
      pages INTEGER NOT NULL DEFAULT 0,
      converter_version TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS session_ui_state (
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL,
      checklist_json TEXT NOT NULL DEFAULT '{}',
      elapsed_ms INTEGER NOT NULL DEFAULT 0,
      running_since_ms INTEGER,
      current_scene_anchor TEXT,
      current_scene_started_sec INTEGER,
      scene_starts_json TEXT NOT NULL DEFAULT '{}',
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
    CREATE TABLE IF NOT EXISTS canon_event (
      id INTEGER PRIMARY KEY,
      fact_id INTEGER NOT NULL REFERENCES canon_fact(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN (
        'proposed','confirmed','reopened','edited','merged-in','merged-away'
      )),
      detail TEXT DEFAULT '',
      session TEXT DEFAULT '',
      source TEXT DEFAULT '',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS canon_event_fact_idx ON canon_event(fact_id, id);
    CREATE TABLE IF NOT EXISTS app_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS campaign_clock (
      campaign TEXT PRIMARY KEY,
      minutes INTEGER NOT NULL DEFAULT 0,
      epoch_label TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sticky_note (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT 'yellow',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS sticky_note_lookup ON sticky_note(campaign, file_rel);
  `)
  // incremental migrations — added after the first release
  const cols = getDbCols(db, 'canon_fact')
  if (!cols.includes('source_ref')) {
    db.exec("ALTER TABLE canon_fact ADD COLUMN source_ref TEXT DEFAULT ''")
  }
  // FTS external-content table has no update trigger in early DBs — without it
  // edited fact texts would stay stale in the index
  const hasUpdateTrigger = (db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name='canon_au'")
    .get() as { n: number }).n > 0
  if (!hasUpdateTrigger) {
    db.exec(`
      CREATE TRIGGER canon_au AFTER UPDATE ON canon_fact BEGIN
        INSERT INTO canon_fts(canon_fts, rowid, fact, campaign, session)
        VALUES ('delete', old.id, old.fact, old.campaign, old.session);
        INSERT INTO canon_fts(rowid, fact, campaign, session)
        VALUES (new.id, new.fact, new.campaign, new.session);
      END;
    `)
  }
  migrateCanonPc(db)
  migrateSessionUiState(db)
  // migrate existing NPC rows into the generalized entity table (one-off,
  // INSERT OR IGNORE is idempotent) — npc table stays the primary NPC store,
  // entity rows mirror it for unified alias/mention/highlight matching
  db.exec(`
    INSERT OR IGNORE INTO entity (campaign, type, name, role, status, notes)
      SELECT campaign, 'npc', name, role, status, notes FROM npc;
  `)
  // additive migration for databases created while this feature was in development
  const aiOpColumns = db.prepare('PRAGMA table_info(ai_write_op)').all() as { name: string }[]
  if (!aiOpColumns.some((c) => c.name === 'snapshots_expired')) {
    db.exec('ALTER TABLE ai_write_op ADD COLUMN snapshots_expired INTEGER DEFAULT 0')
  }
  migratePcColumns(db)
  migrateCombatEventClientId(db)
  migrateSessionEventKinds(db)
  const assistantHintColumns = db.prepare('PRAGMA table_info(assistant_hint)').all() as { name: string }[]
  if (!assistantHintColumns.some((c) => c.name === 'suggestions_json')) {
    db.exec("ALTER TABLE assistant_hint ADD COLUMN suggestions_json TEXT NOT NULL DEFAULT '[]'")
  }
  if (!assistantHintColumns.some(c => c.name === 'metadata_json')) {
    db.exec("ALTER TABLE assistant_hint ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'")
  }
  if (!assistantHintColumns.some(c => c.name === 'pinned')) {
    db.exec('ALTER TABLE assistant_hint ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  }
  // rules_doc.format_version invalidates indexed chunks when extraction or
  // chunking semantics change, independently of file mtime/size.
  const rulesDocColumns = db.prepare('PRAGMA table_info(rules_doc)').all() as { name: string }[]
  if (!rulesDocColumns.some((c) => c.name === 'format_version')) {
    db.exec('ALTER TABLE rules_doc ADD COLUMN format_version INTEGER NOT NULL DEFAULT 0')
  }
  return db
}

function getDbCols(database: Database.Database, table: string): string[] {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (c) => c.name
  )
}

/** older DBs lack the canon_fact.pc column — add it in place */
function migrateCanonPc(database: Database.Database): void {
  const cols = database.prepare('PRAGMA table_info(canon_fact)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'pc')) {
    database.exec("ALTER TABLE canon_fact ADD COLUMN pc TEXT DEFAULT ''")
  }
}

/**
 * Older session_ui_state rows only had checklist_json + timer columns. Add the
 * current-scene/exact-start columns in place. Scene starts deliberately live in
 * their own column so checklist_json remains the legacy anchor→seconds object.
 * The column checks make the migration safe to run on every app start.
 */
function migrateSessionUiState(database: Database.Database): void {
  const cols = getDbCols(database, 'session_ui_state')
  if (!cols.includes('current_scene_anchor')) {
    database.exec('ALTER TABLE session_ui_state ADD COLUMN current_scene_anchor TEXT')
  }
  if (!cols.includes('current_scene_started_sec')) {
    database.exec('ALTER TABLE session_ui_state ADD COLUMN current_scene_started_sec INTEGER')
  }
  if (!cols.includes('scene_starts_json')) {
    database.exec("ALTER TABLE session_ui_state ADD COLUMN scene_starts_json TEXT NOT NULL DEFAULT '{}'")
  }
}

interface TableColumnInfo {
  name: string
  type: string
  notnull: number
  dflt_value: string | null
}

function tableColumnInfo(database: Database.Database, table: string): TableColumnInfo[] {
  return database.prepare(`PRAGMA table_info(${table})`).all() as TableColumnInfo[]
}

function normalizedDefault(value: string | null): string {
  const trimmed = (value ?? '').trim()
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function columnMatches(
  col: TableColumnInfo | undefined,
  type: string,
  notNull: boolean,
  defaultValue: string
): boolean {
  return (
    !!col &&
    col.type.toUpperCase() === type.toUpperCase() &&
    !!col.notnull === notNull &&
    normalizedDefault(col.dflt_value) === defaultValue
  )
}

/**
 * SQLite table rebuild used by migrations that cannot be expressed as ALTER
 * TABLE ADD COLUMN. Foreign keys must be disabled outside the transaction;
 * otherwise dropping the old parent table would cascade into child rows.
 */
function rebuildTable(database: Database.Database, statements: string[]): void {
  database.exec('PRAGMA foreign_keys = OFF')
  let began = false
  try {
    database.exec('BEGIN IMMEDIATE')
    began = true
    for (const sql of statements) database.exec(sql)
    database.exec('COMMIT')
    began = false
  } catch (err) {
    if (began) {
      try {
        database.exec('ROLLBACK')
      } catch {
        // preserve the original migration failure
      }
    }
    throw err
  } finally {
    database.exec('PRAGMA foreign_keys = ON')
  }
}

/**
 * Official pc character-sheet migration. Manually pre-created nullable columns
 * are normalized with a table rebuild; missing columns are first added with the
 * exact NOT NULL defaults so clean and hand-patched databases converge.
 */
function migratePcColumns(database: Database.Database): void {
  let cols = tableColumnInfo(database, 'pc')
  if (!cols.some((c) => c.name === 'dex_mod')) {
    database.exec('ALTER TABLE pc ADD COLUMN dex_mod INTEGER NOT NULL DEFAULT 0')
  }
  if (!cols.some((c) => c.name === 'data_json')) {
    database.exec("ALTER TABLE pc ADD COLUMN data_json TEXT NOT NULL DEFAULT '{}'")
  }
  cols = tableColumnInfo(database, 'pc')
  const dex = cols.find((c) => c.name === 'dex_mod')
  const data = cols.find((c) => c.name === 'data_json')
  if (columnMatches(dex, 'INTEGER', true, '0') && columnMatches(data, 'TEXT', true, '{}')) return

  rebuildTable(database, [
    `CREATE TABLE pc_new (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      name TEXT NOT NULL,
      player TEXT DEFAULT '',
      class_name TEXT DEFAULT '',
      level INTEGER DEFAULT 1,
      ac INTEGER DEFAULT 10,
      max_hp INTEGER DEFAULT 1,
      hp INTEGER DEFAULT 1,
      dex_mod INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL DEFAULT '{}',
      perc_bonus INTEGER DEFAULT 0,
      ins_bonus INTEGER DEFAULT 0,
      inv_bonus INTEGER DEFAULT 0,
      languages TEXT DEFAULT '',
      conditions TEXT DEFAULT '[]',
      notes TEXT DEFAULT '',
      UNIQUE(campaign, name)
    )`,
    `INSERT INTO pc_new (
      id, campaign, name, player, class_name, level, ac, max_hp, hp,
      dex_mod, data_json, perc_bonus, ins_bonus, inv_bonus, languages, conditions, notes
    )
    SELECT
      id, campaign, name, player, class_name, level, ac, max_hp, hp,
      CAST(COALESCE(dex_mod, 0) AS INTEGER),
      CASE WHEN data_json IS NULL OR trim(data_json) = '' THEN '{}' ELSE data_json END,
      perc_bonus, ins_bonus, inv_bonus, languages, conditions, notes
    FROM pc`,
    'DROP TABLE pc',
    'ALTER TABLE pc_new RENAME TO pc'
  ])
}

/** combat_event.client_id is the idempotency key used to make repeated commits safe. */
function migrateCombatEventClientId(database: Database.Database): void {
  const cols = tableColumnInfo(database, 'combat_event')
  if (!cols.some((c) => c.name === 'client_id')) {
    database.exec("ALTER TABLE combat_event ADD COLUMN client_id TEXT NOT NULL DEFAULT ''")
  }
  database.exec('CREATE INDEX IF NOT EXISTS combat_event_client_idx ON combat_event(combat_id, client_id)')
}

/**
 * SQLite cannot ALTER a CHECK constraint. Rebuild session_event once so combat
 * mirror kinds can be first-class values while all existing rows and ids are
 * preserved. The rebuild is idempotent: new databases already contain the
 * combat kinds in their CREATE TABLE SQL and return before copying anything.
 */
function migrateSessionEventKinds(database: Database.Database): void {
  const row = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'session_event'")
    .get() as { sql?: string } | undefined
  if (!row?.sql || row.sql.includes("'time_advance'")) return

  rebuildTable(database, [
    `CREATE TABLE session_event_new (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN (
        'note',
        'roll',
        'monster_kill',
        'loot_add',
        'loot_status',
        'npc_status',
        'pc_damage',
        'pc_heal',
        'pc_condition',
        'combat_start',
        'combat_end',
        'combat_event',
        'time_advance'
      )),
      text TEXT NOT NULL,
      data TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    )`,
    `INSERT INTO session_event_new (id, session_id, campaign, kind, text, data, ts)
     SELECT id, session_id, campaign, kind, text, data, ts FROM session_event`,
    'DROP TABLE session_event',
    'ALTER TABLE session_event_new RENAME TO session_event',
    `CREATE INDEX IF NOT EXISTS session_event_session_idx
      ON session_event(session_id, id)`
  ])
}

// ---- transcript correction map (mishearing → canonical, per campaign) ----

export interface TranscriptCorrectionRow {
  id: number
  campaign: string
  mishearing_fold: string
  canonical: string
  count: number
  source: 'auto' | 'manual'
  created_at: string
}

export function listTranscriptCorrections(campaign: string): TranscriptCorrectionRow[] {
  return getDb()
    .prepare('SELECT * FROM transcript_correction WHERE campaign = ? ORDER BY count DESC, canonical')
    .all(campaign) as TranscriptCorrectionRow[]
}

/** upsert a mishearing pair; repeated observations increment the count */
export function upsertTranscriptCorrection(
  campaign: string,
  mishearingFold: string,
  canonical: string,
  source: 'auto' | 'manual'
): void {
  getDb()
    .prepare(
      `INSERT INTO transcript_correction (campaign, mishearing_fold, canonical, count, source)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(campaign, mishearing_fold) DO UPDATE SET
         count = count + 1,
         canonical = excluded.canonical,
         source = CASE WHEN transcript_correction.source = 'manual' THEN 'manual' ELSE excluded.source END`
    )
    .run(campaign, mishearingFold, canonical, source)
}

export function deleteTranscriptCorrection(id: number): void {
  getDb().prepare('DELETE FROM transcript_correction WHERE id = ?').run(id)
}

// ---- entities (NPC / místa / frakce / artefakty) + aliasy ----

export function listEntities(campaign: string): EntityWithAliases[] {
  const rows = getDb()
    .prepare('SELECT * FROM entity WHERE campaign = ? ORDER BY type, name COLLATE NOCASE')
    .all(campaign) as DbEntity[]
  const aliases = getDb()
    .prepare('SELECT * FROM entity_alias WHERE campaign = ? ORDER BY alias')
    .all(campaign) as EntityAlias[]
  const byEntity = new Map<number, string[]>()
  for (const a of aliases) {
    const arr = byEntity.get(a.entity_id) ?? []
    arr.push(a.alias)
    byEntity.set(a.entity_id, arr)
  }
  return rows.map((e) => ({ ...e, aliases: byEntity.get(e.id) ?? [] }))
}

export function upsertEntity(e: Omit<DbEntity, 'id'>): void {
  getDb()
    .prepare(
      `INSERT INTO entity (campaign, type, name, role, status, notes)
       VALUES (@campaign, @type, @name, @role, @status, @notes)
       ON CONFLICT(campaign, type, name) DO UPDATE SET role = excluded.role`
    )
    .run(e)
}

export function updateEntity(
  id: number,
  fields: { name?: string; role?: string; status?: string; notes?: string }
): void {
  const entries = Object.entries(fields).filter(([k]) =>
    ['name', 'role', 'status', 'notes'].includes(k)
  )
  const sets = entries.map(([k]) => `${k} = @${k}`).join(', ')
  if (!sets) return
  getDb()
    .prepare(`UPDATE entity SET ${sets} WHERE id = @id`)
    .run({ id, ...Object.fromEntries(entries) })
}

export function getEntityById(id: number): DbEntity | null {
  return (
    (getDb().prepare('SELECT * FROM entity WHERE id = ?').get(id) as DbEntity | undefined) ?? null
  )
}

export function deleteEntity(id: number): void {
  getDb().prepare('DELETE FROM entity WHERE id = ?').run(id)
}

export function listAliases(entityId: number): EntityAlias[] {
  return getDb()
    .prepare('SELECT * FROM entity_alias WHERE entity_id = ? ORDER BY alias')
    .all(entityId) as EntityAlias[]
}

/** returns false when the alias (folded) is already taken in this campaign */
export function addAlias(entityId: number, alias: string): boolean {
  const entity = getDb().prepare('SELECT * FROM entity WHERE id = ?').get(entityId) as
    | DbEntity
    | undefined
  if (!entity) return false
  const clean = alias.trim()
  const fold = foldText(clean)
  if (!fold || fold === foldText(entity.name)) return false
  const clash = getDb()
    .prepare('SELECT entity_id FROM entity_alias WHERE campaign = ? AND alias_fold = ?')
    .get(entity.campaign, fold) as { entity_id: number } | undefined
  if (clash) return false
  getDb()
    .prepare(
      'INSERT INTO entity_alias (entity_id, campaign, alias, alias_fold) VALUES (?, ?, ?, ?)'
    )
    .run(entityId, entity.campaign, clean, fold)
  return true
}

export function removeAlias(id: number): void {
  getDb().prepare('DELETE FROM entity_alias WHERE id = ?').run(id)
}

/** entity row mirroring one NPC (by campaign+name), creating it if missing */
export function entityForNpc(campaign: string, name: string): DbEntity | null {
  const row = getDb()
    .prepare("SELECT * FROM entity WHERE campaign = ? AND type = 'npc' AND name = ?")
    .get(campaign, name) as DbEntity | undefined
  return row ?? null
}

function mirrorNpcToEntity(n: Omit<DbNpc, 'id'>): void {
  getDb()
    .prepare(
      `INSERT INTO entity (campaign, type, name, role, status, notes)
       VALUES (@campaign, 'npc', @name, @role, @status, @notes)
       ON CONFLICT(campaign, type, name) DO UPDATE SET role = excluded.role`
    )
    .run({
      campaign: n.campaign,
      name: n.name,
      role: n.role,
      status: n.status,
      notes: n.notes
    })
}


// ---- live session log ----

const SESSION_EVENT_KINDS = new Set<SessionEventKind>([
  'note',
  'roll',
  'monster_kill',
  'loot_add',
  'loot_status',
  'npc_status',
  'pc_damage',
  'pc_heal',
  'pc_condition',
  'combat_start',
  'combat_end',
  'combat_event',
  'time_advance'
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

// ---- transcript segments (AI assistant STT) ----

export function insertTranscriptSegment(seg: {
  session_id: number | null
  campaign: string
  source: 'mic' | 'sys'
  t0: number
  t1: number
  text: string
  wall: string
}): number {
  return getDb()
    .prepare(
      `INSERT INTO transcript_segment (session_id, campaign, source, t0, t1, text, wall)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(seg.session_id, seg.campaign, seg.source, seg.t0, seg.t1, seg.text, seg.wall)
    .lastInsertRowid as number
}

export function clearTranscriptSegments(campaign: string, throughId: number): void {
  if (!campaign || !Number.isSafeInteger(throughId) || throughId < 1) throw new Error('Neplatný rozsah přepisu.')
  getDb().prepare('DELETE FROM transcript_segment WHERE campaign = ? AND id <= ?').run(campaign, throughId)
}

/** recent segments of a campaign — default cap keeps the assistant context bounded */
export function listTranscriptSegments(
  campaign: string,
  opts: { sessionId?: number; limit?: number; sinceId?: number } = {}
): TranscriptSegment[] {
  const limit = opts.limit ?? 500
  if (opts.sinceId !== undefined) {
    return getDb()
      .prepare(
        'SELECT * FROM transcript_segment WHERE campaign = ? AND id > ? ORDER BY id LIMIT ?'
      )
      .all(campaign, opts.sinceId, limit) as TranscriptSegment[]
  }
  if (opts.sessionId !== undefined) {
    return getDb()
      .prepare(
        'SELECT * FROM transcript_segment WHERE session_id = ? ORDER BY id DESC LIMIT ?'
      )
      .all(opts.sessionId, limit)
      .reverse() as TranscriptSegment[]
  }
  return (getDb()
    .prepare('SELECT * FROM transcript_segment WHERE campaign = ? ORDER BY id DESC LIMIT ?')
    .all(campaign, limit) as TranscriptSegment[]).reverse()
}

// ---- assistant hints (phase 2: on-demand quick actions) ----

export function insertAssistantHint(hint: {
  session_id: number | null
  campaign: string
  kind: string
  prompt_hint?: string
  content: string
  actions?: string[]
  suggestions?: unknown[]
}): number {
  return getDb()
    .prepare(
      'INSERT INTO assistant_hint (session_id, campaign, kind, prompt_hint, content, actions, suggestions_json) VALUES (?,?,?,?,?,?,?)'
    )
    .run(
      hint.session_id,
      hint.campaign,
      hint.kind,
      hint.prompt_hint ?? '',
      hint.content,
      JSON.stringify(hint.actions ?? []),
      serializeAssistantActionSuggestions(hint.suggestions ?? [])
    ).lastInsertRowid as number
}

export function listAssistantHints(
  campaign: string,
  opts: { limit?: number; includeDismissed?: boolean } = {}
): AssistantHint[] {
  const limit = opts.limit ?? 50
  const where = opts.includeDismissed
    ? 'campaign = ?'
    : "campaign = ? AND status != 'dismissed'"
  return (getDb()
    .prepare(`SELECT * FROM assistant_hint WHERE ${where} ORDER BY id DESC LIMIT ?`)
    .all(campaign, limit) as AssistantHint[]).reverse()
}

export function setAssistantHintStatus(id: number, status: AssistantHintStatus): void {
  getDb().prepare('UPDATE assistant_hint SET status = ? WHERE id = ?').run(status, id)
}

export function setCopilotMetadata(id: number, metadata: unknown): void {
  getDb().prepare('UPDATE assistant_hint SET metadata_json = ? WHERE id = ?').run(JSON.stringify(metadata), id)
}

export function pinAssistantHint(id: number, pinned: boolean): void {
  getDb().prepare('UPDATE assistant_hint SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id)
}

export function getAssistantHint(id: number): AssistantHint | null {
  return (
    (getDb().prepare('SELECT * FROM assistant_hint WHERE id = ?').get(id) as AssistantHint) ?? null
  )
}

// ---- assistant token usage + rolling session memory (phase 3 continuous loop) ----

export function insertAssistantUsage(row: {
  session_id: number | null
  campaign: string
  kind: 'tick' | 'memory' | 'manual'
  model?: string
  prompt_tokens?: number
  completion_tokens?: number
}): void {
  getDb()
    .prepare(
      'INSERT INTO assistant_usage (session_id, campaign, kind, model, prompt_tokens, completion_tokens) VALUES (?,?,?,?,?,?)'
    )
    .run(
      row.session_id,
      row.campaign,
      row.kind,
      row.model ?? '',
      row.prompt_tokens ?? 0,
      row.completion_tokens ?? 0
    )
}

/** total tokens spent on autonomous activity (ticks + memory updates) in one session —
 * manual quick actions are intentionally excluded from the budget */
export function sumAssistantUsage(sessionId: number): { prompt: number; completion: number } {
  const row = getDb()
    .prepare(
      "SELECT COALESCE(SUM(prompt_tokens),0) AS p, COALESCE(SUM(completion_tokens),0) AS c FROM assistant_usage WHERE session_id = ? AND kind IN ('tick','memory')"
    )
    .get(sessionId) as { p: number; c: number }
  return { prompt: row.p, completion: row.c }
}

export function getSessionMemory(sessionId: number): {
  session_id: number
  campaign: string
  summary: string
  last_segment_id: number
  updated_at: string
} | null {
  return (
    (getDb().prepare('SELECT * FROM session_memory WHERE session_id = ?').get(sessionId) as {
      session_id: number
      campaign: string
      summary: string
      last_segment_id: number
      updated_at: string
    }) ?? null
  )
}

export function upsertSessionMemory(row: {
  session_id: number
  campaign: string
  summary: string
  last_segment_id: number
}): void {
  getDb()
    .prepare(
      `INSERT INTO session_memory (session_id, campaign, summary, last_segment_id, updated_at)
       VALUES (@session_id, @campaign, @summary, @last_segment_id, datetime('now'))
       ON CONFLICT(session_id) DO UPDATE SET
         summary = excluded.summary,
         last_segment_id = excluded.last_segment_id,
         updated_at = datetime('now')`
    )
    .run(row)
}

export interface AssistantScanStateRow {
  session_id: number
  campaign: string
  last_segment_id: number
  updated_at: string
}

/** persisted continuous-scan watermark. Keeping it in SQLite (not only in the
 * main-process memory) lets a restarted app resume exactly after the last scan
 * attempt instead of skipping transcript written shortly before shutdown. */
export function getAssistantScanState(sessionId: number): AssistantScanStateRow | null {
  return (
    (getDb().prepare('SELECT * FROM assistant_scan_state WHERE session_id = ?').get(sessionId) as
      | AssistantScanStateRow
      | undefined) ?? null
  )
}

export function upsertAssistantScanState(row: {
  session_id: number
  campaign: string
  last_segment_id: number
}): void {
  getDb()
    .prepare(
      `INSERT INTO assistant_scan_state (session_id, campaign, last_segment_id, updated_at)
       VALUES (@session_id, @campaign, @last_segment_id, datetime('now'))
       ON CONFLICT(session_id) DO UPDATE SET
         last_segment_id = excluded.last_segment_id,
         updated_at = datetime('now')`
    )
    .run(row)
}

/** transcript segments of one session above a watermark — the memory updater's input */
export function listTranscriptSince(sessionId: number, sinceId: number, limit = 500): TranscriptSegment[] {
  return getDb()
    .prepare(
      'SELECT * FROM transcript_segment WHERE session_id = ? AND id > ? ORDER BY id LIMIT ?'
    )
    .all(sessionId, sinceId, limit) as TranscriptSegment[]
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
  current_scene_anchor: string | null
  current_scene_started_sec: number | null
  scene_starts_json: string
  updated_at: string
}

function sessionUiStateFromRow(row: SessionUiStateRow): SessionUiState {
  return {
    campaign: row.campaign,
    fileRel: row.file_rel,
    checklistJson: row.checklist_json,
    elapsedMs: row.elapsed_ms,
    runningSinceMs: row.running_since_ms,
    currentSceneAnchor: row.current_scene_anchor ?? null,
    currentSceneStartedSec: row.current_scene_started_sec ?? null,
    sceneStartsJson: row.scene_starts_json ?? '{}',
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
  /** optional for backward-compatible callers; null explicitly clears the anchor */
  currentSceneAnchor?: string | null
  currentSceneStartedSec?: number | null
  /** optional exact anchor→start-second map; omission preserves the prior value */
  sceneStartsJson?: string
}): void {
  const prior = getSessionUiState(state.campaign, state.fileRel)
  const hasAnchor = Object.prototype.hasOwnProperty.call(state, 'currentSceneAnchor')
  const hasStarted = Object.prototype.hasOwnProperty.call(state, 'currentSceneStartedSec')
  const hasSceneStarts = Object.prototype.hasOwnProperty.call(state, 'sceneStartsJson')
  const rawAnchor = hasAnchor ? state.currentSceneAnchor : prior?.currentSceneAnchor
  const anchor = typeof rawAnchor === 'string' && rawAnchor.trim() ? rawAnchor.trim() : null
  const rawStarted = hasStarted
    ? state.currentSceneStartedSec
    : hasAnchor
      ? null
      : prior?.currentSceneStartedSec
  const started =
    anchor !== null && typeof rawStarted === 'number' && Number.isFinite(rawStarted)
      ? Math.max(0, Math.floor(rawStarted))
      : null
  const sceneStartsJson = hasSceneStarts
    ? (typeof state.sceneStartsJson === 'string' && state.sceneStartsJson.trim()
        ? state.sceneStartsJson
        : '{}')
    : prior?.sceneStartsJson ?? '{}'

  getDb()
    .prepare(
      `INSERT INTO session_ui_state
        (campaign, file_rel, checklist_json, elapsed_ms, running_since_ms,
         current_scene_anchor, current_scene_started_sec, scene_starts_json, updated_at)
       VALUES (@campaign, @fileRel, @checklistJson, @elapsedMs, @runningSinceMs,
         @currentSceneAnchor, @currentSceneStartedSec, @sceneStartsJson, datetime('now'))
       ON CONFLICT(campaign, file_rel) DO UPDATE SET
        checklist_json = excluded.checklist_json,
        elapsed_ms = excluded.elapsed_ms,
        running_since_ms = excluded.running_since_ms,
        current_scene_anchor = excluded.current_scene_anchor,
        current_scene_started_sec = excluded.current_scene_started_sec,
        scene_starts_json = excluded.scene_starts_json,
        updated_at = datetime('now')`
    )
    .run({
      campaign: state.campaign,
      fileRel: state.fileRel,
      checklistJson: state.checklistJson,
      elapsedMs: Math.max(0, Math.floor(state.elapsedMs)),
      runningSinceMs: state.runningSinceMs === null ? null : Math.floor(state.runningSinceMs),
      currentSceneAnchor: anchor,
      currentSceneStartedSec: started,
      sceneStartsJson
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
  mirrorNpcToEntity(n)
}

export function listCanon(campaign: string): CanonFact[] {
  return getDb()
    .prepare('SELECT * FROM canon_fact WHERE campaign = ? ORDER BY id DESC')
    .all(campaign) as CanonFact[]
}

function addCanonEvent(
  factId: number,
  kind: CanonEvent['kind'],
  detail: string,
  session: string,
  source: string
): void {
  getDb()
    .prepare(
      'INSERT INTO canon_event (fact_id, kind, detail, session, source) VALUES (?, ?, ?, ?, ?)'
    )
    .run(factId, kind, detail, session, source)
}

export function addCanon(f: Omit<CanonFact, 'id' | 'created_at'>): number {
  const id = getDb()
    .prepare(
      'INSERT INTO canon_fact (campaign, session, fact, status, source, source_ref, pc) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(f.campaign, f.session, f.fact, f.status, f.source, f.source_ref ?? '', f.pc ?? '')
    .lastInsertRowid as number
  addCanonEvent(id, f.status === 'confirmed' ? 'confirmed' : 'proposed', '', f.session, f.source)
  return id
}

export function setCanonStatus(id: number, status: 'confirmed' | 'proposed'): void {
  const before = getDb().prepare('SELECT * FROM canon_fact WHERE id = ?').get(id) as
    | CanonFact
    | undefined
  if (!before || before.status === status) return
  getDb().prepare('UPDATE canon_fact SET status = ? WHERE id = ?').run(status, id)
  addCanonEvent(
    id,
    status === 'confirmed' ? 'confirmed' : 'reopened',
    '',
    before.session,
    before.source
  )
}

export function updateCanonText(id: number, text: string): void {
  const before = getDb().prepare('SELECT * FROM canon_fact WHERE id = ?').get(id) as
    | CanonFact
    | undefined
  if (!before || before.fact === text) return
  getDb().prepare('UPDATE canon_fact SET fact = ? WHERE id = ?').run(text, id)
  addCanonEvent(id, 'edited', before.fact, before.session, before.source)
}

export function deleteCanon(id: number): void {
  getDb().prepare('DELETE FROM canon_fact WHERE id = ?').run(id)
}

/**
 * Merge `dropId` into `keepId`: keep gets the merged text plus a merged-in
 * audit entry mentioning the absorbed fact; the absorbed fact is deleted.
 */
export function mergeCanonFacts(keepId: number, dropId: number, mergedText: string): void {
  const database = getDb()
  const keep = database.prepare('SELECT * FROM canon_fact WHERE id = ?').get(keepId) as
    | CanonFact
    | undefined
  const drop = database.prepare('SELECT * FROM canon_fact WHERE id = ?').get(dropId) as
    | CanonFact
    | undefined
  if (!keep || !drop || keepId === dropId) return
  database.transaction(() => {
    if (keep.fact !== mergedText) {
      database.prepare('UPDATE canon_fact SET fact = ? WHERE id = ?').run(mergedText, keepId)
    }
    addCanonEvent(keepId, 'merged-in', drop.fact, keep.session, keep.source)
    database.prepare('DELETE FROM canon_fact WHERE id = ?').run(dropId)
  })()
}

export function listCanonEvents(factId: number): CanonEvent[] {
  return getDb()
    .prepare('SELECT * FROM canon_event WHERE fact_id = ? ORDER BY id')
    .all(factId) as CanonEvent[]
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
  const before = getDb().prepare('SELECT * FROM npc WHERE id = ?').get(id) as DbNpc | undefined
  getDb().prepare('DELETE FROM npc WHERE id = ?').run(id)
  if (before) {
    getDb()
      .prepare("DELETE FROM entity WHERE campaign = ? AND type = 'npc' AND name = ?")
      .run(before.campaign, before.name)
  }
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
  if (before) {
    getDb()
      .prepare(
        `INSERT INTO entity (campaign, type, name, role, status, notes)
         VALUES (@campaign, 'npc', @name, @role, @status, @notes)
         ON CONFLICT(campaign, type, name) DO UPDATE SET
           role = excluded.role, status = excluded.status, notes = excluded.notes`
      )
      .run({
        campaign: before.campaign,
        name: before.name,
        role: fields.role ?? before.role,
        status: fields.status ?? before.status,
        notes: fields.notes ?? before.notes
      })
  }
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

// ---- encounter planner presets ----

interface EncounterPresetRow {
  id: number
  campaign: string
  file_rel: string
  section_anchor: string
  name: string
  entries_json: string
  created_at: string
  updated_at: string
}

function cleanPresetEntries(entries: unknown): EncounterPresetEntry[] {
  if (!Array.isArray(entries)) return []
  const merged = new Map<string, EncounterPresetEntry>()
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue
    const e = raw as Partial<EncounterPresetEntry>
    const name = typeof e.name === 'string' ? e.name.trim() : ''
    if (!name) continue
    const count = Math.max(0, Math.min(999, Math.floor(Number(e.count) || 0)))
    const key = name.toLowerCase()
    const prev = merged.get(key)
    if (prev) {
      prev.count = Math.min(999, prev.count + count)
      if (!prev.slug && typeof e.slug === 'string' && e.slug) prev.slug = e.slug
      if (!prev.statblockAnchor && typeof e.statblockAnchor === 'string' && e.statblockAnchor) {
        prev.statblockAnchor = e.statblockAnchor
      }
      if (!prev.anchor && typeof e.anchor === 'string' && e.anchor) prev.anchor = e.anchor
      continue
    }
    merged.set(key, {
      name,
      count,
      ...(typeof e.slug === 'string' && e.slug ? { slug: e.slug } : {}),
      ...(typeof e.statblockAnchor === 'string' && e.statblockAnchor
        ? { statblockAnchor: e.statblockAnchor }
        : {}),
      ...(typeof e.anchor === 'string' && e.anchor ? { anchor: e.anchor } : {})
    })
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs'))
}

function encounterPresetFromRow(row: EncounterPresetRow): EncounterPreset {
  let entries: EncounterPresetEntry[] = []
  try {
    entries = cleanPresetEntries(JSON.parse(row.entries_json))
  } catch {
    entries = []
  }
  return {
    id: row.id,
    campaign: row.campaign,
    fileRel: row.file_rel,
    sectionAnchor: row.section_anchor,
    name: row.name,
    entries,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function listEncounterPresets(
  campaign: string,
  fileRel?: string,
  sectionAnchor?: string
): EncounterPreset[] {
  const where = ['campaign = ?']
  const args: string[] = [campaign]
  if (fileRel !== undefined) {
    where.push('file_rel = ?')
    args.push(fileRel)
  }
  if (sectionAnchor !== undefined) {
    where.push('section_anchor = ?')
    args.push(sectionAnchor)
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM encounter_preset WHERE ${where.join(' AND ')}
       ORDER BY updated_at DESC, name COLLATE NOCASE`
    )
    .all(...args) as EncounterPresetRow[]
  return rows.map(encounterPresetFromRow)
}

/** insert or replace a named composition preset; returns its stable row id */
export function saveEncounterPreset(preset: {
  campaign: string
  fileRel: string
  sectionAnchor: string
  name: string
  entries: EncounterPresetEntry[]
}): number {
  const name = preset.name.trim()
  if (!preset.campaign.trim()) throw new Error('Encounter preset musí mít kampaň.')
  if (!name) throw new Error('Encounter preset musí mít název.')
  const entries = cleanPresetEntries(preset.entries).filter((e) => e.count > 0)
  if (!entries.length) throw new Error('Encounter preset musí obsahovat aspoň jedno monstrum.')
  getDb()
    .prepare(
      `INSERT INTO encounter_preset
        (campaign, file_rel, section_anchor, name, entries_json, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(campaign, file_rel, section_anchor, name) DO UPDATE SET
        entries_json = excluded.entries_json,
        updated_at = datetime('now')`
    )
    .run(preset.campaign, preset.fileRel, preset.sectionAnchor, name, JSON.stringify(entries))
  const row = getDb()
    .prepare(
      `SELECT id FROM encounter_preset
       WHERE campaign = ? AND file_rel = ? AND section_anchor = ? AND name = ?`
    )
    .get(preset.campaign, preset.fileRel, preset.sectionAnchor, name) as { id: number } | undefined
  if (!row) throw new Error('Encounter preset se nepodařilo uložit.')
  return row.id
}

export function deleteEncounterPreset(id: number): void {
  getDb().prepare('DELETE FROM encounter_preset WHERE id = ?').run(id)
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
  client_id: string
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
    .run({
      id: state.id,
      campaign: state.campaign,
      fileRel: state.fileRel,
      name: state.name,
      status: state.status,
      round: state.round,
      activeId: state.activeId ?? null,
      stateJson: JSON.stringify(state),
      createdAt: state.createdAt,
      updatedAt: state.updatedAt
    })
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
    clientId: r.client_id || undefined,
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

function parseJsonObject(json: string | undefined): Record<string, unknown> {
  if (!json) return {}
  try {
    const parsed: unknown = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function combatStateFromStoredJson(json: string): CombatState | null {
  try {
    const parsed: unknown = JSON.parse(json)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const state = parsed as CombatState
    return Array.isArray(state.combatants) ? state : null
  } catch {
    return null
  }
}

let hpSyncRevCounter = 0

/** process-local monotonically increasing token; persisted only inside combatant snapshots */
function nextHpSyncRev(): number {
  const now = Date.now()
  hpSyncRevCounter = now > hpSyncRevCounter ? now : hpSyncRevCounter + 1
  return hpSyncRevCounter
}

function sameHpSyncToken(previous: number | undefined, incoming: number | undefined): boolean {
  if (previous === undefined && incoming === undefined) return true
  return previous !== undefined && incoming !== undefined && previous === incoming
}

/** clampHp expects a finite max; legacy/imported combat JSON is user data, so fail closed rather than writing NaN/null. */
function clampCombatHp(hp: number, maxHp: number): number {
  return Number.isFinite(maxHp) ? clampHp(hp, maxHp) : Math.max(0, Math.round(hp))
}

interface CombatHpReconciliation {
  state: CombatState
  pcUpdates: { pcId: number; hp: number }[]
}

/**
 * Reconcile a whole-snapshot combat commit with the previously persisted state.
 * Only HP deltas made by a client holding the current hpSyncRev are treated as
 * combat-originated truth. Stale snapshots keep their other edits but cannot
 * overwrite a newer PC→combat HP synchronization back into the PC row.
 */
function reconcileCombatPcHp(previous: CombatState | null, incoming: CombatState): CombatHpReconciliation {
  if (!previous) return { state: incoming, pcUpdates: [] }
  const previousById = new Map(previous.combatants.map((c) => [c.id, c]))
  const pcUpdates: { pcId: number; hp: number }[] = []
  let changed = false

  const combatants = incoming.combatants.map((next) => {
    if (typeof next.pcId !== 'number' || !Number.isFinite(next.hp)) return next
    const prev = previousById.get(next.id)
    if (!prev || typeof prev.pcId !== 'number' || prev.pcId !== next.pcId) return next

    const previousRev = typeof prev.hpSyncRev === 'number' ? prev.hpSyncRev : undefined
    const incomingRev = typeof next.hpSyncRev === 'number' ? next.hpSyncRev : undefined

    if (prev.hp === next.hp) {
      // Backfill/preserve the sync token on otherwise unchanged snapshots. This
      // is important for states created before truth sync existed.
      if (previousRev !== undefined && incomingRev !== previousRev) {
        changed = true
        return { ...next, hpSyncRev: previousRev }
      }
      return next
    }

    if (sameHpSyncToken(previousRev, incomingRev)) {
      // Same token = the client started from the latest persisted HP truth and
      // this delta was made in combat. Propagate it to the PC. The token itself
      // intentionally does not change: it certifies synchronization lineage,
      // so successive combat edits do not require a renderer reload. Only a
      // PC-side propagation mints a new token in propagatePcHpToOpenCombats().
      const row = getPcRow(next.pcId)
      if (row) {
        const hpForPc = clampHp(next.hp, row.max_hp)
        if (hpForPc !== row.hp) pcUpdates.push({ pcId: row.id, hp: hpForPc })
      }
      return next
    }

    // The client committed an older snapshot after a PC-side sync had already
    // advanced the canonical HP. Accept the rest of its combat mutation, but
    // do not let the stale HP value flow back into pc.hp.
    changed = true
    return {
      ...next,
      hp: clampCombatHp(prev.hp, next.maxHp),
      hpSyncRev: previousRev
    }
  })

  return {
    state: changed ? { ...incoming, combatants } : incoming,
    pcUpdates
  }
}

/**
 * PC-side HP mutation → all unfinished combat states in the campaign. This is
 * intentionally direct SQL state maintenance, not commitCombat(), so it cannot
 * re-enter the combat→PC direction and create a synchronization cycle.
 */
function propagatePcHpToOpenCombats(campaign: string, pcId: number, hp: number): void {
  const database = getDb()
  const rows = database
    .prepare(
      `SELECT * FROM combat
       WHERE campaign = ? AND status IN ('setup','active')
       ORDER BY updated_at`
    )
    .all(campaign) as CombatRow[]
  if (!rows.length) return

  const rev = nextHpSyncRev()
  const updatedAt = new Date().toISOString()
  const update = database.prepare('UPDATE combat SET state_json = ?, updated_at = ? WHERE id = ?')
  for (const row of rows) {
    const parsed = combatStateFromStoredJson(row.state_json)
    if (!parsed) continue
    let changed = false
    const combatants = parsed.combatants.map((c) => {
      if (c.pcId !== pcId) return c
      const nextHp = clampCombatHp(hp, c.maxHp)
      let defeated = c.defeated
      if (nextHp === 0) defeated = true
      else if (c.hp === 0 && nextHp > 0) defeated = false
      if (c.hp === nextHp && c.hpSyncRev === rev && c.defeated === defeated) return c
      changed = true
      return { ...c, hp: nextHp, defeated, hpSyncRev: rev }
    })
    if (!changed) continue
    const state: CombatState = {
      ...parsed,
      id: row.id,
      campaign: row.campaign,
      fileRel: row.file_rel,
      name: row.name,
      status: row.status,
      round: row.round,
      activeId: row.active_id,
      combatants,
      updatedAt
    }
    update.run(JSON.stringify(state), updatedAt, row.id)
  }
}

function combatMirrorSessionKind(ev: Omit<CombatEvent, 'id' | 'ts'>): SessionEventKind | null {
  if (ev.kind === 'combat-start') return 'combat_start'
  if (ev.kind === 'combat-end') return 'combat_end'
  // Attack rolls themselves intentionally stay out of the mirror: every hit
  // roll already goes through roll_log/session 'roll'; mirroring both would
  // make the live timeline noisy and semantically duplicated. Applied damage,
  // healing and state changes carry the durable combat truth.
  if (['damage', 'heal', 'hp', 'condition', 'concentration'].includes(ev.kind)) {
    return 'combat_event'
  }
  if (ev.kind === 'system') {
    const data = parseJsonObject(ev.dataJson)
    const before = data.before && typeof data.before === 'object' && !Array.isArray(data.before)
      ? data.before as Record<string, unknown>
      : {}
    const after = data.after && typeof data.after === 'object' && !Array.isArray(data.after)
      ? data.after as Record<string, unknown>
      : {}
    if (after.defeated === true && before.defeated !== true) return 'combat_event'
  }
  return null
}

function numericDataValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function hpTransitionFromEventData(dataJson: string | undefined): { before: number; after: number } | null {
  const data = parseJsonObject(dataJson)
  let before = numericDataValue(data.hpBefore)
  let after = numericDataValue(data.hpAfter)
  const beforeObj = data.before && typeof data.before === 'object' && !Array.isArray(data.before)
    ? data.before as Record<string, unknown>
    : null
  const afterObj = data.after && typeof data.after === 'object' && !Array.isArray(data.after)
    ? data.after as Record<string, unknown>
    : null
  before ??= beforeObj ? numericDataValue(beforeObj.hp) : null
  after ??= afterObj ? numericDataValue(afterObj.hp) : null
  return before !== null && after !== null ? { before, after } : null
}

function combatMirrorText(ev: Omit<CombatEvent, 'id' | 'ts'>): string {
  const transition = hpTransitionFromEventData(ev.dataJson)
  if ((ev.kind === 'damage' || ev.kind === 'hp') && transition && transition.before > 0 && transition.after === 0) {
    const target = ev.target || 'cíl'
    return `${ev.text} — ${target} je na 0 HP`
  }
  return ev.text
}

function legacyCombatEventFingerprint(state: CombatState, ev: Omit<CombatEvent, 'id' | 'ts'>): string {
  return createHash('sha256').update(JSON.stringify([
    state.id,
    state.updatedAt,
    ev.combatId,
    ev.round,
    ev.kind,
    ev.actor ?? '',
    ev.target ?? '',
    ev.text,
    ev.dataJson ?? '{}'
  ])).digest('hex')
}

/** Events from older clients have no idempotency key; fingerprint exact resubmissions. */
function effectiveCombatEventClientId(state: CombatState, ev: Omit<CombatEvent, 'id' | 'ts'>): string {
  return ev.clientId?.trim() || `legacy:${legacyCombatEventFingerprint(state, ev)}`
}

function combatMirrorDedupeKey(state: CombatState, ev: Omit<CombatEvent, 'id' | 'ts'>): string {
  const identity = ev.clientId?.trim()
    ? `client:${ev.clientId}`
    : `legacy:${legacyCombatEventFingerprint(state, ev)}`
  return createHash('sha256').update(identity).digest('hex')
}

function combatMirrorAlreadyInserted(sessionId: number, key: string): boolean {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM session_event
       WHERE session_id = ? AND kind IN ('combat_start','combat_end','combat_event')
         AND json_extract(data, '$.combatDedupe') = ?`
    )
    .get(sessionId, key) as { n: number }
  return row.n > 0
}

/** Mirror important combat facts into the matching live session, idempotently. */
function mirrorCombatEventsToSession(
  state: CombatState,
  events: Omit<CombatEvent, 'id' | 'ts'>[]
): void {
  const active = getActiveSession()
  if (!active) return
  for (const ev of events) {
    if (ev.campaign !== active.campaign || ev.fileRel !== active.file_rel) continue
    const kind = combatMirrorSessionKind(ev)
    if (!kind) continue
    const dedupeKey = combatMirrorDedupeKey(state, ev)
    if (combatMirrorAlreadyInserted(active.id, dedupeKey)) continue
    addSessionEvent(active.id, kind, combatMirrorText(ev), {
      source: 'combat',
      combatId: ev.combatId,
      combatName: state.name,
      combatEventKind: ev.kind,
      combatEventClientId: ev.clientId ?? '',
      combatDedupe: dedupeKey,
      round: ev.round,
      actor: ev.actor ?? '',
      target: ev.target ?? '',
      combatData: parseJsonObject(ev.dataJson)
    })
  }
}

export function commitCombat(commit: CombatCommit): CombatState {
  const database = getDb()
  let committedState = commit.state
  const insertEvent = database.prepare(
    `INSERT INTO combat_event
      (client_id, combat_id, campaign, file_rel, round, kind, actor, target, text, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const findClientEvent = database.prepare(
    'SELECT id FROM combat_event WHERE combat_id = ? AND client_id = ? LIMIT 1'
  )
  database.transaction(() => {
    const previousRow = database
      .prepare('SELECT state_json FROM combat WHERE id = ?')
      .get(commit.state.id) as { state_json: string } | undefined
    const previous = previousRow ? combatStateFromStoredJson(previousRow.state_json) : null
    const reconciled = reconcileCombatPcHp(previous, commit.state)
    committedState = reconciled.state

    saveCombatState(reconciled.state)

    const updatePcHp = database.prepare('UPDATE pc SET hp = ? WHERE id = ?')
    for (const update of reconciled.pcUpdates) updatePcHp.run(update.hp, update.pcId)

    const insertedEvents: Omit<CombatEvent, 'id' | 'ts'>[] = []
    for (const ev of commit.events) {
      const clientId = effectiveCombatEventClientId(commit.state, ev)
      if (findClientEvent.get(ev.combatId, clientId)) continue
      insertEvent.run(
        clientId,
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
      insertedEvents.push({ ...ev, clientId })
    }
    mirrorCombatEventsToSession(reconciled.state, insertedEvents)
  })()
  return committedState
}

export function deleteCombat(id: string): void {
  getDb().prepare('DELETE FROM combat WHERE id = ?').run(id)
}

// ---- party / player characters ----

interface PcRow {
  id: number
  campaign: string
  name: string
  player: string
  class_name: string
  level: number
  ac: number
  max_hp: number
  hp: number
  dex_mod: number
  data_json: string
  perc_bonus: number
  ins_bonus: number
  inv_bonus: number
  languages: string
  conditions: string
  notes: string
}

function pcFromRow(r: PcRow): PlayerCharacter {
  return {
    id: r.id,
    campaign: r.campaign,
    name: r.name,
    player: r.player,
    className: r.class_name,
    level: r.level,
    ac: r.ac,
    maxHp: r.max_hp,
    hp: r.hp,
    dexMod: r.dex_mod,
    dataJson: r.data_json,
    percBonus: r.perc_bonus,
    insBonus: r.ins_bonus,
    invBonus: r.inv_bonus,
    languages: r.languages,
    conditions: r.conditions,
    notes: r.notes
  }
}

function getPcRow(id: number): PcRow | undefined {
  return getDb().prepare('SELECT * FROM pc WHERE id = ?').get(id) as PcRow | undefined
}

export function listPcs(campaign: string): PlayerCharacter[] {
  return (getDb()
    .prepare('SELECT * FROM pc WHERE campaign = ? ORDER BY name COLLATE NOCASE')
    .all(campaign) as PcRow[]).map(pcFromRow)
}

/** case-insensitive lookup by exact/partial name inside one campaign (LLM tools) */
export function findPcByName(campaign: string, name: string): PlayerCharacter | null {
  const needle = name.trim().toLowerCase()
  if (!needle) return null
  const all = listPcs(campaign)
  return (
    all.find((p) => p.name.toLowerCase() === needle) ??
    all.find((p) => p.name.toLowerCase().includes(needle)) ??
    null
  )
}

export function getPc(id: number): PlayerCharacter | null {
  const row = getPcRow(id)
  return row ? pcFromRow(row) : null
}

export function addPc(p: Omit<PlayerCharacter, 'id'>): number {
  if (!p.name.trim()) throw new Error('Postava musí mít jméno.')
  return getDb()
    .prepare(
      `INSERT INTO pc (campaign, name, player, class_name, level, ac, max_hp, hp,
        dex_mod, data_json, perc_bonus, ins_bonus, inv_bonus, languages, conditions, notes)
       VALUES (@campaign, @name, @player, @className, @level, @ac, @maxHp, @hp,
        @dexMod, @dataJson, @percBonus, @insBonus, @invBonus, @languages, @conditions, @notes)`
    )
    .run({
      ...p,
      hp: clampHp(p.hp, p.maxHp),
      dexMod: Number.isFinite(p.dexMod) ? Math.trunc(p.dexMod) : 0,
      dataJson: p.dataJson || '{}'
    }).lastInsertRowid as number
}

const PC_EDITABLE = new Set([
  'name',
  'player',
  'className',
  'level',
  'ac',
  'maxHp',
  'hp',
  'dexMod',
  'dataJson',
  'percBonus',
  'insBonus',
  'invBonus',
  'languages',
  'conditions',
  'notes'
])

const PC_COLUMN: Record<string, string> = {
  className: 'class_name',
  maxHp: 'max_hp',
  dexMod: 'dex_mod',
  dataJson: 'data_json',
  percBonus: 'perc_bonus',
  insBonus: 'ins_bonus',
  invBonus: 'inv_bonus'
}

export function updatePc(id: number, fields: Partial<Omit<PlayerCharacter, 'id' | 'campaign'>>): void {
  const row = getPcRow(id)
  if (!row) return
  const mutable = Object.entries(fields).filter(([k]) => PC_EDITABLE.has(k)) as [string, unknown][]
  if (!mutable.length) return

  const maxHpValue = typeof fields.maxHp === 'number' && Number.isFinite(fields.maxHp)
    ? Math.max(1, Math.round(fields.maxHp))
    : row.max_hp
  let hpValue: number | undefined
  if (typeof fields.hp === 'number' && Number.isFinite(fields.hp)) {
    hpValue = clampHp(fields.hp, maxHpValue)
  } else if (typeof fields.maxHp === 'number' && row.hp > maxHpValue) {
    hpValue = clampHp(row.hp, maxHpValue)
  }

  const entries: [string, unknown][] = mutable.flatMap(([key, value]) => {
    if (key === 'hp') return hpValue !== undefined ? [[key, hpValue]] : []
    if (key === 'maxHp') return [[key, maxHpValue]]
    if (key === 'dexMod') {
      return [[key, typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0]]
    }
    if (key === 'dataJson') return [[key, typeof value === 'string' && value.trim() ? value : '{}']]
    return [[key, value]]
  })
  if (!entries.length) return
  if (hpValue !== undefined && !entries.some(([key]) => key === 'hp')) entries.push(['hp', hpValue])

  const sets = entries.map(([k]) => `${PC_COLUMN[k] ?? k} = @${k}`).join(', ')
  const database = getDb()
  database.transaction(() => {
    database
      .prepare(`UPDATE pc SET ${sets} WHERE id = @id`)
      .run({ id, ...Object.fromEntries(entries) })
    if (hpValue !== undefined && hpValue !== row.hp) {
      propagatePcHpToOpenCombats(row.campaign, id, hpValue)
    }
  })()
}

export function deletePc(id: number): void {
  getDb().prepare('DELETE FROM pc WHERE id = ?').run(id)
}

/** damage a PC; clamps hp at 0, logs to the live session */
export function damagePc(id: number, amount: number): PlayerCharacter | null {
  const row = getPcRow(id)
  if (!row) return null
  const dmg = Math.max(0, Math.round(amount))
  const hpAfter = Math.max(0, row.hp - dmg)
  const database = getDb()
  database.transaction(() => {
    database.prepare('UPDATE pc SET hp = ? WHERE id = ?').run(hpAfter, id)
    if (hpAfter !== row.hp) propagatePcHpToOpenCombats(row.campaign, id, hpAfter)
  })()
  if (dmg > 0) {
    appendActiveSessionEvent(
      'pc_damage',
      `${row.name}: -${dmg} HP (${row.hp} → ${hpAfter})`,
      { pcId: id, name: row.name, amount: dmg, from: row.hp, to: hpAfter },
      row.campaign
    )
  }
  return getPc(id)
}

/** heal a PC; clamps at max HP, logs to the live session */
export function healPc(id: number, amount: number): PlayerCharacter | null {
  const row = getPcRow(id)
  if (!row) return null
  const heal = Math.max(0, Math.round(amount))
  const hpAfter = Math.min(row.max_hp, row.hp + heal)
  const database = getDb()
  database.transaction(() => {
    database.prepare('UPDATE pc SET hp = ? WHERE id = ?').run(hpAfter, id)
    if (hpAfter !== row.hp) propagatePcHpToOpenCombats(row.campaign, id, hpAfter)
  })()
  if (heal > 0) {
    appendActiveSessionEvent(
      'pc_heal',
      `${row.name}: +${heal} HP (${row.hp} → ${hpAfter})`,
      { pcId: id, name: row.name, amount: heal, from: row.hp, to: hpAfter },
      row.campaign
    )
  }
  return getPc(id)
}

function writePcConditions(row: PcRow, conditions: string[]): void {
  getDb().prepare('UPDATE pc SET conditions = ? WHERE id = ?').run(JSON.stringify(conditions), row.id)
}

/** add a condition/injury to a PC (no-op when already present) */
export function addPcCondition(id: number, condition: string): PlayerCharacter | null {
  const row = getPcRow(id)
  if (!row) return null
  const cond = condition.trim()
  if (!cond) return pcFromRow(row)
  const cur = parsePcConditions(row.conditions)
  if (cur.some((c) => c.toLowerCase() === cond.toLowerCase())) return pcFromRow(row)
  writePcConditions(row, [...cur, cond])
  appendActiveSessionEvent(
    'pc_condition',
    `${row.name}: stav „${cond}“ přidán`,
    { pcId: id, name: row.name, condition: cond, action: 'add' },
    row.campaign
  )
  return getPc(id)
}

export function removePcCondition(id: number, condition: string): PlayerCharacter | null {
  const row = getPcRow(id)
  if (!row) return null
  const cur = parsePcConditions(row.conditions)
  const next = cur.filter((c) => c !== condition)
  if (next.length === cur.length) return pcFromRow(row)
  writePcConditions(row, next)
  appendActiveSessionEvent(
    'pc_condition',
    `${row.name}: stav „${condition}“ odebrán`,
    { pcId: id, name: row.name, condition, action: 'remove' },
    row.campaign
  )
  return getPc(id)
}

// ---- PC inventory ----

export function listPcItems(pcId: number): PcItem[] {
  return getDb()
    .prepare('SELECT * FROM pc_item WHERE pc_id = ? ORDER BY id')
    .all(pcId) as PcItem[]
}

export function addPcItem(pcId: number, item: string, note: string, attuned: boolean): number {
  if (!item.trim()) throw new Error('Prázdný předmět.')
  return getDb()
    .prepare('INSERT INTO pc_item (pc_id, item, attuned, note) VALUES (?, ?, ?, ?)')
    .run(pcId, item.trim(), attuned ? 1 : 0, note).lastInsertRowid as number
}

export function deletePcItem(id: number): void {
  getDb().prepare('DELETE FROM pc_item WHERE id = ?').run(id)
}

/** toggle attunement — enforces the 3-attuned-items limit, returns false when full */
export function setPcItemAttuned(id: number, attuned: boolean): boolean {
  const row = getDb().prepare('SELECT * FROM pc_item WHERE id = ?').get(id) as PcItem | undefined
  if (!row) return false
  if (attuned && !row.attuned) {
    const cnt = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pc_item WHERE pc_id = ? AND attuned = 1')
      .get(row.pc_id) as { n: number }
    if (!canAttune(cnt.n)) return false
  }
  getDb().prepare('UPDATE pc_item SET attuned = ? WHERE id = ?').run(attuned ? 1 : 0, id)
  return true
}

/** party composition + XP budgets for encounter difficulty estimation */
export function getPartySnapshot(campaign: string): PartySnapshot {
  const levels = (getDb()
    .prepare('SELECT level FROM pc WHERE campaign = ?')
    .all(campaign) as { level: number }[]).map((r) => r.level)
  return computePartySnapshot(levels)
}

// ---- encounter-builder party adapters backed by the real pc table ----

/** lightweight roster view (id/name/level) for the encounter builder UI */
export function listParty(campaign: string): PartyMember[] {
  return getDb()
    .prepare('SELECT id, name, level FROM pc WHERE campaign = ? ORDER BY id')
    .all(campaign) as PartyMember[]
}

/**
 * Replace the roster from the encounter builder's quick editor: updates levels
 * by name, inserts missing minimal PCs and removes PCs absent from the list.
 * Full PC management lives in the party tab — this only syncs name+level.
 */
export function saveParty(campaign: string, members: { name: string; level: number }[]): void {
  const clean = members
    .map((m) => ({ name: m.name.trim(), level: Math.min(20, Math.max(1, Math.round(m.level) || 1)) }))
    .filter((m) => m.name)
  getDb().transaction(() => {
    const existing = getDb().prepare('SELECT id, name FROM pc WHERE campaign = ?').all(campaign) as {
      id: number
      name: string
    }[]
    const keep = new Set(clean.map((m) => m.name.toLowerCase()))
    for (const row of existing) {
      if (!keep.has(row.name.toLowerCase())) {
        getDb().prepare('DELETE FROM pc WHERE id = ?').run(row.id)
      }
    }
    const upsert = getDb().prepare(
      `INSERT INTO pc (campaign, name, level) VALUES (?, ?, ?)
       ON CONFLICT(campaign, name) DO UPDATE SET level = excluded.level`
    )
    for (const m of clean) upsert.run(campaign, m.name, m.level)
  })()
}

// ---- generic key-value store (layouty, UI preference per kampaň/app) ----

export function kvGet(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM app_kv WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function kvSet(key: string, value: string): void {
  getDb()
    .prepare('INSERT INTO app_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value)
}

// ---- campaign clock (timekeeper) ----

export function getCampaignClock(campaign: string): CampaignClock {
  const row = getDb()
    .prepare('SELECT campaign, minutes, epoch_label AS epochLabel FROM campaign_clock WHERE campaign = ?')
    .get(campaign) as CampaignClock | undefined
  return row ?? { campaign, minutes: 0, epochLabel: '' }
}

export function setCampaignClock(campaign: string, minutes: number, epochLabel?: string): CampaignClock {
  const cur = getCampaignClock(campaign)
  const next: CampaignClock = {
    campaign,
    minutes: Math.max(0, Math.round(minutes)),
    epochLabel: epochLabel ?? cur.epochLabel
  }
  getDb()
    .prepare(
      `INSERT INTO campaign_clock (campaign, minutes, epoch_label) VALUES (?, ?, ?)
       ON CONFLICT(campaign) DO UPDATE SET minutes = excluded.minutes, epoch_label = excluded.epoch_label`
    )
    .run(campaign, next.minutes, next.epochLabel)
  return next
}

// ---- sticky notes ----

export function listStickyNotes(campaign: string, fileRel: string): StickyNote[] {
  const rows = getDb()
    .prepare(
      `SELECT id, campaign, file_rel AS fileRel, text, color, created_at AS createdAt
       FROM sticky_note WHERE campaign = ? AND file_rel IN ('', ?) ORDER BY id`
    )
    .all(campaign, fileRel) as StickyNote[]
  return rows
}

export function addStickyNote(campaign: string, fileRel: string, text: string, color: string): number {
  const res = getDb()
    .prepare('INSERT INTO sticky_note (campaign, file_rel, text, color) VALUES (?, ?, ?, ?)')
    .run(campaign, fileRel, text.trim(), color)
  return Number(res.lastInsertRowid)
}

export function updateStickyNote(id: number, fields: { text?: string; color?: string }): boolean {
  const sets: string[] = []
  const args: unknown[] = []
  if (fields.text !== undefined) {
    sets.push('text = ?')
    args.push(fields.text)
  }
  if (fields.color !== undefined) {
    sets.push('color = ?')
    args.push(fields.color)
  }
  if (!sets.length) return false
  args.push(id)
  return getDb().prepare(`UPDATE sticky_note SET ${sets.join(', ')} WHERE id = ?`).run(...args).changes > 0
}

export function deleteStickyNote(id: number): boolean {
  return getDb().prepare('DELETE FROM sticky_note WHERE id = ?').run(id).changes > 0
}
