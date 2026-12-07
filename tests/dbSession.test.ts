import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SQLite session log records manual and automatic events only while active', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-db-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const db = await import('../src/main/db.js')
    assert.equal(db.getActiveSession(), null)

    const sessionId = db.startSession('c1', 'c1/test.md', 'test')
    assert.equal(db.getActiveSession()?.id, sessionId)
    assert.throws(() => db.startSession('c1', 'c1/other.md', 'other'), /neuzavřená/)

    db.addSessionEvent(sessionId, 'note', 'party jedná s X', { manual: true })
    db.addSessionEvent(sessionId, 'monster_kill', 'Zabili Skeleton ×2', {
      name: 'Skeleton',
      count: 2
    })
    db.recordRoll({ expression: '1d20', total: 12, detail: '[12]', label: 'test hod' })

    const lootId = db.addLoot({
      campaign: 'c1',
      item: 'mapa',
      holder: 'party',
      session: '',
      note: '',
      status: 'held'
    })
    db.setLootStatus(lootId, 'sold')

    db.upsertNpc({ campaign: 'c1', name: 'Test Npc', role: 'test', status: 'alive', canon: 0, notes: '' })
    const npc = db.listNpcs('c1')[0]
    db.updateNpc(npc.id, { status: 'dead' })
    db.updateNpc(npc.id, { notes: 'poznámka bez eventu' })

    const events = db.listSessionEvents(sessionId)
    assert.deepEqual(
      events.map((e) => e.kind),
      ['note', 'monster_kill', 'roll', 'loot_add', 'loot_status', 'npc_status']
    )
    assert.ok(events.some((e) => e.text === 'NPC Test Npc: živá → mrtvá'))
    assert.ok(events.some((e) => e.text === 'Loot mapa: nese se → prodáno'))
    assert.ok(events.some((e) => e.text === 'test hod: 1d20 = 12'))

    db.endSession(sessionId)
    assert.equal(db.getActiveSession(), null)
    const before = db.listSessionEvents(sessionId).length
    db.recordRoll({ expression: '1d6', total: 3, detail: '[3]', label: 'po konci' })
    assert.equal(db.listSessionEvents(sessionId).length, before)

    const rollCount = db
      .getDb()
      .prepare('SELECT COUNT(*) AS n FROM roll_log')
      .get() as { n: number }
    assert.equal(rollCount.n, 2)
    assert.equal(db.listRecentSessions('c1', 'c1/test.md')[0]?.id, sessionId)

    // persistent checklist/timer state survives as a SQLite row
    db.saveSessionUiState({
      campaign: 'c1',
      fileRel: 'c1/test.md',
      checklistJson: '{"scena-1":42}',
      elapsedMs: 61000,
      runningSinceMs: null
    })
    const ui = db.getSessionUiState('c1', 'c1/test.md')
    assert.equal(ui?.checklistJson, '{"scena-1":42}')
    assert.equal(ui?.elapsedMs, 61000)
    assert.equal(ui?.runningSinceMs, null)

    // custom dice macros are campaign-scoped and editable
    db.addDiceMacro({ campaign: 'c1', name: 'Zásah', expression: '1d20+6', targetName: 'Bandit' })
    const macro = db.listDiceMacros('c1')[0]
    assert.equal(macro.expression, '1d20+6')
    assert.equal(macro.targetName, 'Bandit')
    db.updateDiceMacro(macro.id, { expression: '1d20+7' })
    assert.equal(db.listDiceMacros('c1')[0]?.expression, '1d20+7')
    db.deleteDiceMacro(macro.id)
    assert.equal(db.listDiceMacros('c1').length, 0)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
