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
      actions: ['search_lore: karavana'],
      suggestions: [{ type: 'damage_pc', pc: 'Ikki Peeky', amount: 5, label: 'Zraň Ikki' }]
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
    assert.equal(JSON.parse(all[0].suggestions_json)[0].type, 'damage_pc')
    assert.equal(JSON.parse(all[0].suggestions_json)[0].amount, 5)
    assert.equal(all[1].actions, '[]')
    assert.equal(all[1].suggestions_json, '[]')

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

    // ---- phase 3: usage accounting + rolling session memory ----
    db.insertAssistantUsage({ session_id: sessionId, campaign: 'c1', kind: 'tick', model: 'm', prompt_tokens: 100, completion_tokens: 20 })
    db.insertAssistantUsage({ session_id: sessionId, campaign: 'c1', kind: 'memory', model: 'm', prompt_tokens: 300, completion_tokens: 60 })
    db.insertAssistantUsage({ session_id: sessionId, campaign: 'c1', kind: 'manual', model: 'm', prompt_tokens: 999, completion_tokens: 999 })
    const usage = db.sumAssistantUsage(sessionId)
    // manual is excluded from the autonomous budget
    assert.deepEqual(usage, { prompt: 400, completion: 80 })

    assert.equal(db.getSessionMemory(sessionId), null)
    db.upsertSessionMemory({ session_id: sessionId, campaign: 'c1', summary: 'první shrnutí', last_segment_id: 5 })
    const mem1 = db.getSessionMemory(sessionId)
    assert.equal(mem1?.summary, 'první shrnutí')
    assert.equal(mem1?.last_segment_id, 5)
    db.upsertSessionMemory({ session_id: sessionId, campaign: 'c1', summary: 'kondenzovanější shrnutí', last_segment_id: 12 })
    const mem2 = db.getSessionMemory(sessionId)
    assert.equal(mem2?.summary, 'kondenzovanější shrnutí')
    assert.equal(mem2?.last_segment_id, 12)

    // watermark-based transcript pagination for the memory updater
    db.insertTranscriptSegment({ session_id: sessionId, campaign: 'c1', source: 'sys', t0: 1, t1: 2, text: 'první', wall: '' })
    db.insertTranscriptSegment({ session_id: sessionId, campaign: 'c1', source: 'mic', t0: 3, t1: 4, text: 'druhý', wall: '' })
    const allSegs = db.listTranscriptSegments('c1', { sessionId })
    assert.equal(allSegs.length, 2)
    const since = db.listTranscriptSince(sessionId, allSegs[0].id)
    assert.equal(since.length, 1)
    assert.equal(since[0].text, 'druhý')

    // ---- live-assistant: persisted scan watermark (restart-safe resume) ----
    assert.equal(db.getAssistantScanState(sessionId), null)
    db.upsertAssistantScanState({ session_id: sessionId, campaign: 'c1', last_segment_id: allSegs[0].id })
    const scan1 = db.getAssistantScanState(sessionId)
    assert.equal(scan1?.last_segment_id, allSegs[0].id)
    assert.equal(scan1?.campaign, 'c1')
    assert.ok(scan1?.updated_at)
    // upsert advances, never duplicates the row
    db.upsertAssistantScanState({ session_id: sessionId, campaign: 'c1', last_segment_id: allSegs[1].id })
    const scan2 = db.getAssistantScanState(sessionId)
    assert.equal(scan2?.last_segment_id, allSegs[1].id)
    db.endSession(sessionId)
    // the watermark survives session end (restart/resume insurance)…
    assert.equal(db.getAssistantScanState(sessionId)?.last_segment_id, allSegs[1].id)
    // …while a different session has an independent one
    const otherSession = db.startSession('c1', 'c1/other.md', 'test')
    assert.equal(db.getAssistantScanState(otherSession), null)
    db.insertTranscriptSegment({ session_id: null, campaign: 'c2', source: 'mic', t0: 0, t1: 1, text: 'jiná kampaň', wall: '' })
    db.clearTranscriptSegments('c1', allSegs[0].id)
    assert.deepEqual(db.listTranscriptSegments('c1').map((s) => s.id), [allSegs[1].id])
    assert.equal(db.listTranscriptSegments('c2').length, 1)
    assert.equal(db.getAssistantScanState(sessionId)?.last_segment_id, allSegs[1].id)
    assert.throws(() => db.clearTranscriptSegments('c1', NaN))
    assert.throws(() => db.clearTranscriptSegments('', 1))
    db.endSession(otherSession)
  } finally {
    rmSync(userData, { recursive: true, force: true })
    delete process.env.DMAPP_TEST_USERDATA
  }
})
