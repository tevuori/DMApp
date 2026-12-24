import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('legacy entity tables retain aliases while gaining custom types', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-entity-migration-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const legacy = new Database(join(userData, 'dmapp.db'))
    legacy.pragma('foreign_keys = ON')
    legacy.exec(`
      CREATE TABLE entity (
        id INTEGER PRIMARY KEY,
        campaign TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'npc' CHECK(type IN ('npc','place','faction','artifact')),
        name TEXT NOT NULL,
        role TEXT DEFAULT '',
        status TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        UNIQUE(campaign, type, name)
      );
      CREATE TABLE entity_alias (
        id INTEGER PRIMARY KEY,
        entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
        campaign TEXT NOT NULL,
        alias TEXT NOT NULL,
        alias_fold TEXT NOT NULL,
        UNIQUE(campaign, alias_fold)
      );
      INSERT INTO entity (id, campaign, type, name, role, status, notes)
        VALUES (7, 'legacy', 'place', 'Starý les', 'les', '', 'staré poznámky');
      INSERT INTO entity_alias (entity_id, campaign, alias, alias_fold)
        VALUES (7, 'legacy', 'Lesík', 'lesik');
    `)
    legacy.close()

    const db = await import('../src/main/db.js')
    const rows = db.listEntities('legacy')
    assert.equal(rows[0]?.custom_type, '')
    assert.deepEqual(rows[0]?.aliases, ['Lesík'])

    db.upsertEntity({
      campaign: 'legacy',
      type: 'custom',
      custom_type: 'Řád',
      name: 'Stříbrná věž',
      role: '',
      status: '',
      notes: ''
    })
    assert.equal(db.listEntities('legacy').find((row) => row.type === 'custom')?.custom_type, 'Řád')
    assert.deepEqual(db.getDb().prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
