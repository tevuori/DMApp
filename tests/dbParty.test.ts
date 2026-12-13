import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function blankPc(campaign: string, name: string, over: Record<string, unknown> = {}) {
  return {
    campaign,
    name,
    player: '',
    className: 'klerik',
    level: 3,
    ac: 16,
    maxHp: 24,
    hp: 24,
    dexMod: 2,
    dataJson: '{}',
    percBonus: 4,
    insBonus: 2,
    invBonus: 0,
    languages: 'společná',
    conditions: '[]',
    notes: '',
    ...over
  }
}

test('SQLite party CRUD, HP clamp, conditions, attunement limit and snapshot', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-party-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const db = await import('../src/main/db.js')

    const id = db.addPc(blankPc('c1', 'Vorlath') as never)
    const id2 = db.addPc(blankPc('c1', 'Mirela', { level: 4 }) as never)
    assert.equal(db.listPcs('c1').length, 2)
    assert.equal(db.listPcs('c2').length, 0, 'PCs are scoped per campaign')

    // hp clamped to maxHp on insert
    const id3 = db.addPc(blankPc('c1', 'Overhealed', { hp: 999, maxHp: 10 }) as never)
    assert.equal(db.getPc(id3)?.hp, 10)

    // damage/heal clamp
    db.damagePc(id, 30)
    assert.equal(db.getPc(id)?.hp, 0)
    db.healPc(id, 10)
    assert.equal(db.getPc(id)?.hp, 10)
    db.healPc(id, 999)
    assert.equal(db.getPc(id)?.hp, 24)
    assert.equal(db.damagePc(9999, 5), null)

    // conditions dedupe + removal
    db.addPcCondition(id, 'otrávená')
    db.addPcCondition(id, 'Otrávená')
    db.addPcCondition(id, 'vyčerpání')
    let conds = JSON.parse(db.getPc(id)?.conditions ?? '[]') as string[]
    assert.deepEqual(conds, ['otrávená', 'vyčerpání'])
    db.removePcCondition(id, 'otrávená')
    conds = JSON.parse(db.getPc(id)?.conditions ?? '[]') as string[]
    assert.deepEqual(conds, ['vyčerpání'])

    // inventory + attunement limit of 3
    const items = [
      db.addPcItem(id, 'Meč +1', '', true),
      db.addPcItem(id, 'Amulet', '', true),
      db.addPcItem(id, 'Prsten', '', true),
      db.addPcItem(id, 'Pouta', '', false)
    ]
    assert.equal(db.setPcItemAttuned(items[3], true), false, '4th attunement blocked')
    assert.equal(db.setPcItemAttuned(items[0], false), true)
    assert.equal(db.setPcItemAttuned(items[3], true), true)
    assert.equal(db.listPcItems(id).filter((i) => i.attuned).length, 3)

    // update editable fields only
    db.updatePc(id2, { level: 5, ac: 18 })
    const updated = db.getPc(id2)
    assert.equal(updated?.level, 5)
    assert.equal(updated?.ac, 18)

    // snapshot: levels 3 (Vorlath), 5 (Mirela), 3 (Overhealed)
    const snap = db.getPartySnapshot('c1')
    assert.equal(snap.count, 3)
    assert.deepEqual([...snap.levels].sort(), [3, 3, 5])
    // easy: lvl3 75 + lvl5 250 + lvl3 75 = 400
    assert.equal(snap.xpBudget.easy, 400)

    // canon fact with pc link + migration column
    const factId = db.addCanon({
      campaign: 'c1',
      session: 'c3',
      fact: 'Vorlath slíbil ochranu vesnici',
      status: 'confirmed',
      source: 'test',
      pc: 'Vorlath'
    })
    const facts = db.listCanon('c1')
    assert.equal(facts.find((f) => f.id === factId)?.pc, 'Vorlath')

    // cascade delete removes items
    db.deletePc(id)
    assert.equal(db.listPcItems(id).length, 0)
    assert.equal(db.listPcs('c1').length, 2)

    // session events for pc damage while a session is active
    const sessionId = db.startSession('c1', 'c1/test.md', 'test')
    db.damagePc(id2, 4)
    db.addPcCondition(id2, 'zlomená ruka')
    const kinds = db.listSessionEvents(sessionId).map((e) => e.kind)
    assert.ok(kinds.includes('pc_damage'))
    assert.ok(kinds.includes('pc_condition'))
    db.endSession(sessionId)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
