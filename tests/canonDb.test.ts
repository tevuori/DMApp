import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('canon workflow: audit trail, edit, merge, FTS stays in sync', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-canon-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const db = await import('../src/main/db.js')

    // proposed fact from a session-log source
    const id = db.addCanon({
      campaign: 'c1',
      session: 'c1',
      fact: 'Strahd je nemrtvý',
      status: 'proposed',
      source: 'session-log',
      source_ref: 'c1/s1.md'
    })
    let events = db.listCanonEvents(id)
    assert.deepEqual(events.map((e) => e.kind), ['proposed'])
    assert.equal(events[0].source, 'session-log')

    // confirm → confirmed event; idempotent re-confirm adds nothing
    db.setCanonStatus(id, 'confirmed')
    db.setCanonStatus(id, 'confirmed')
    events = db.listCanonEvents(id)
    assert.deepEqual(events.map((e) => e.kind), ['proposed', 'confirmed'])

    // reopen + edit → audit entries with the previous text as detail
    db.setCanonStatus(id, 'proposed')
    db.updateCanonText(id, 'Strahd je nemrtvý upír')
    events = db.listCanonEvents(id)
    assert.deepEqual(events.map((e) => e.kind), ['proposed', 'confirmed', 'reopened', 'edited'])
    assert.equal(events[3].detail, 'Strahd je nemrtvý')

    // FTS reflects the edited text, not the old one
    assert.equal(db.searchCanon('c1', 'upír').length, 1)
    assert.equal(db.searchCanon('c1', 'nemrtvý').length, 1)
    assert.equal(db.listCanon('c1')[0].source_ref, 'c1/s1.md')

    // merge a duplicate fact in — survivor keeps merged text + merged-in event,
    // the absorbed fact disappears along with its timeline
    const dup = db.addCanon({
      campaign: 'c1',
      session: 'c2',
      fact: 'Strahd je upír',
      status: 'proposed',
      source: 'manual',
      source_ref: ''
    })
    db.mergeCanonFacts(id, dup, 'Strahd je nemrtvý upír; strahd je upír')
    const facts = db.listCanon('c1')
    assert.equal(facts.length, 1)
    assert.equal(facts[0].fact, 'Strahd je nemrtvý upír; strahd je upír')
    events = db.listCanonEvents(id)
    assert.equal(events.at(-1)?.kind, 'merged-in')
    assert.equal(events.at(-1)?.detail, 'Strahd je upír')
    assert.equal(db.listCanonEvents(dup).length, 0)

    // delete removes the fact and cascades its timeline
    db.deleteCanon(id)
    assert.equal(db.listCanon('c1').length, 0)
    assert.equal(db.listCanonEvents(id).length, 0)

    rmSync(userData, { recursive: true, force: true })
  } catch (err) {
    rmSync(userData, { recursive: true, force: true })
    throw err
  }
})
