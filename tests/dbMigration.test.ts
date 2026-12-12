import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('legacy session_ui_state tables gain current-scene columns without losing rows', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-db-migration-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const legacy = new Database(join(userData, 'dmapp.db'))
    legacy.exec(`
      CREATE TABLE session_ui_state (
        campaign TEXT NOT NULL,
        file_rel TEXT NOT NULL,
        checklist_json TEXT NOT NULL DEFAULT '{}',
        elapsed_ms INTEGER NOT NULL DEFAULT 0,
        running_since_ms INTEGER,
        updated_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (campaign, file_rel)
      )
    `)
    legacy
      .prepare('INSERT INTO session_ui_state (campaign, file_rel, checklist_json, elapsed_ms) VALUES (?, ?, ?, ?)')
      .run('legacy', 'session.md', '{"old":123}', 456000)
    legacy.close()

    const db = await import('../src/main/db.js')
    const migrated = db.getSessionUiState('legacy', 'session.md')
    assert.ok(migrated)
    assert.equal(migrated.elapsedMs, 456000)
    assert.equal(migrated.checklistJson, '{"old":123}')
    assert.equal(migrated.currentSceneAnchor, null)
    assert.equal(migrated.currentSceneStartedSec, null)
    assert.equal(migrated.sceneStartsJson, '{}')

    db.saveSessionUiState({
      campaign: 'legacy',
      fileRel: 'session.md',
      checklistJson: '{"old":123}',
      elapsedMs: 456000,
      runningSinceMs: null,
      currentSceneAnchor: 'current',
      currentSceneStartedSec: 77,
      sceneStartsJson: '{"current":77}'
    })
    const updated = db.getSessionUiState('legacy', 'session.md')
    assert.equal(updated?.currentSceneAnchor, 'current')
    assert.equal(updated?.currentSceneStartedSec, 77)
    assert.equal(updated?.sceneStartsJson, '{"current":77}')

    const cols = db.getDb().prepare('PRAGMA table_info(session_ui_state)').all() as Array<{ name: string }>
    for (const name of ['current_scene_anchor', 'current_scene_started_sec', 'scene_starts_json']) {
      assert.ok(cols.some((col) => col.name === name), `missing migrated column ${name}`)
    }
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
