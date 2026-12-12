import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

    // Guarded AI writes persist restorable compressed snapshots; undoing the
    // undo row restores the AI edit again (redo), and dry-run leaves the file alone.
    const workspace = mkdtempSync(join(tmpdir(), 'dmapp-ai-safety-workspace-'))
    try {
      mkdirSync(join(workspace, 'c1'), { recursive: true })
      const rel = 'c1/ai-test.md'
      writeFileSync(join(workspace, rel), 'Základ dokumentu\n', 'utf-8')
      const settings = await import('../src/main/settings.js')
      const maskedSettings = settings.maskSettingsForRenderer({
        ...settings.DEFAULT_SETTINGS,
        llm: { ...settings.DEFAULT_SETTINGS.llm, apiKey: 'secret-llm-key' },
        discord: { webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/secret-webhook-token' }
      })
      assert.equal(maskedSettings.llm.apiKey, '')
      assert.equal(maskedSettings.llm.apiKeySet, true)
      assert.equal(maskedSettings.discord.webhookUrl, '')
      assert.equal(maskedSettings.discord.webhookConfigured, true)
      settings.saveSettings({
        workspaceRoot: workspace,
        llm: { baseUrl: 'http://test.invalid', apiKey: '', model: 'test' },
        aiSafety: { autoApprove: true, dryRun: false, snapshotKeep: 10 },
        generation: { geminiBridgePath: '/nonexistent', timeoutSec: 60 },
        dungeonRevealer: { baseUrl: 'https://example.invalid', passwordFile: '/nonexistent' },
        discord: { webhookUrl: '' },
        assistant: {
          ...settings.DEFAULT_SETTINGS.assistant,
          pythonPath: '/nonexistent', modelDir: '/nonexistent', vadModel: '/nonexistent',
          micDevice: 'off', sysDevice: 'off', autoStartWithSession: false
        }
      })
      const safety = await import('../src/main/aiSafety.js')
      const applied = await safety.guardedDocumentWrite({
        fileRel: rel,
        tool: 'append_to_document',
        args: { markdown: 'AI doplněk' },
        summary: 'testovací AI přidání',
        mutate: (cur) => `${cur.replace(/\s*$/, '')}\n\nAI doplněk\n`
      })
      assert.equal(applied.state, 'applied')
      assert.match(readFileSync(join(workspace, rel), 'utf-8'), /AI doplněk/)
      assert.ok(applied.diff.includes('+AI doplněk'))

      const undo = safety.rollbackAiWriteOperation(applied.opId)
      assert.equal(undo.ok, true)
      assert.equal(readFileSync(join(workspace, rel), 'utf-8'), 'Základ dokumentu\n')

      const redo = safety.rollbackAiWriteOperation()
      assert.equal(redo.ok, true)
      assert.match(readFileSync(join(workspace, rel), 'utf-8'), /AI doplněk/)

      settings.saveSettings({
        workspaceRoot: workspace,
        llm: { baseUrl: 'http://test.invalid', apiKey: '', model: 'test' },
        aiSafety: { autoApprove: true, dryRun: true, snapshotKeep: 10 },
        generation: { geminiBridgePath: '/nonexistent', timeoutSec: 60 },
        dungeonRevealer: { baseUrl: 'https://example.invalid', passwordFile: '/nonexistent' },
        discord: { webhookUrl: '' },
        assistant: {
          ...settings.DEFAULT_SETTINGS.assistant,
          pythonPath: '/nonexistent', modelDir: '/nonexistent', vadModel: '/nonexistent',
          micDevice: 'off', sysDevice: 'off', autoStartWithSession: false
        }
      })
      assert.equal(statSync(join(userData, 'settings.json')).mode & 0o777, 0o600)
      const beforeDryRun = readFileSync(join(workspace, rel), 'utf-8')
      const dry = await safety.guardedDocumentWrite({
        fileRel: rel,
        tool: 'append_to_document',
        args: { markdown: 'DRY only' },
        summary: 'dry-run test',
        mutate: (cur) => `${cur}DRY only\n`
      })
      assert.equal(dry.state, 'dry-run')
      assert.equal(readFileSync(join(workspace, rel), 'utf-8'), beforeDryRun)
      assert.ok(dry.diff.includes('+DRY only'))
      const history = safety.listAiWriteOperations(10)
      assert.ok(history.some((op) => op.status === 'dry-run' && op.summary === 'dry-run test'))
      assert.ok(history.every((op) => op.snapshotsExpired === false))
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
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
    assert.equal(ui?.currentSceneAnchor, null)
    assert.equal(ui?.currentSceneStartedSec, null)
    assert.equal(ui?.sceneStartsJson, '{}')

    // current-scene/exact-start fields persist; omitting them in a backward-compatible save keeps them,
    // while an explicit null clears the anchor without touching legacy checklist JSON.
    db.saveSessionUiState({
      campaign: 'c1',
      fileRel: 'c1/test.md',
      checklistJson: '{"scena-1":42}',
      elapsedMs: 61000,
      runningSinceMs: null,
      currentSceneAnchor: 'scena-2',
      currentSceneStartedSec: 123,
      sceneStartsJson: '{"scena-2":100}'
    })
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.currentSceneAnchor, 'scena-2')
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.currentSceneStartedSec, 123)
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.sceneStartsJson, '{"scena-2":100}')
    db.saveSessionUiState({
      campaign: 'c1',
      fileRel: 'c1/test.md',
      checklistJson: '{"scena-1":42,"scena-2":200}',
      elapsedMs: 62000,
      runningSinceMs: null
    })
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.currentSceneAnchor, 'scena-2')
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.sceneStartsJson, '{"scena-2":100}')
    db.saveSessionUiState({
      campaign: 'c1',
      fileRel: 'c1/test.md',
      checklistJson: '{"scena-1":42,"scena-2":200}',
      elapsedMs: 62000,
      runningSinceMs: null,
      currentSceneAnchor: null,
      currentSceneStartedSec: null
    })
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.currentSceneAnchor, null)
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.sceneStartsJson, '{"scena-2":100}')
    assert.equal(db.getSessionUiState('c1', 'c1/test.md')?.checklistJson, '{"scena-1":42,"scena-2":200}')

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
