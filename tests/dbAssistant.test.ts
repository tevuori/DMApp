import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('assistant hints persist with status workflow and campaign ordering', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-db-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const db = await import('../src/main/db.js')

    const sessionId = db.startSession('c1', 'c1/test.md', 'test')
    const id1 = db.insertAssistantHint({
      session_id: sessionId,
      campaign: 'c1',
      kind: 'recap',
      prompt_hint: '',
      content: 'první hint',
      actions: ['search_lore: karavana']
    })
    const id2 = db.insertAssistantHint({
      session_id: null,
      campaign: 'c1',
      kind: 'readaloud',
      prompt_hint: 'temné',
      content: 'druhý hint'
    })
    db.insertAssistantHint({ session_id: null, campaign: 'c2', kind: 'npc', content: 'jiná kampaň' })

    // ascending order, only the c1 rows
    const all = db.listAssistantHints('c1')
    assert.equal(all.length, 2)
    assert.deepEqual(all.map((h) => h.id), [id1, id2])
    assert.equal(all[0].status, 'new')
    assert.equal(all[0].session_id, sessionId)
    assert.equal(JSON.parse(all[0].actions)[0], 'search_lore: karavana')
    assert.equal(all[1].actions, '[]')

    // dismissal hides from the default listing but stays in the DB
    db.setAssistantHintStatus(id1, 'dismissed')
    const visible = db.listAssistantHints('c1')
    assert.deepEqual(visible.map((h) => h.id), [id2])
    const withDismissed = db.listAssistantHints('c1', { includeDismissed: true })
    assert.equal(withDismissed.length, 2)

    // accepted status stays visible
    db.setAssistantHintStatus(id2, 'accepted')
    assert.equal(db.getAssistantHint(id2)?.status, 'accepted')
    assert.equal(db.listAssistantHints('c1').length, 1)

    db.endSession(sessionId)
  } finally {
    rmSync(userData, { recursive: true, force: true })
    delete process.env.DMAPP_TEST_USERDATA
  }
})
