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

    db.upsertNpc({ campaign: 'c1', name: 'Arven', role: 'průvodce', status: 'alive', canon: 0, notes: '' })
    db.upsertNpc({ campaign: 'c1', name: 'Mora', role: 'čarodějka', status: 'alive', canon: 0, notes: '' })
    db.addPcItem(id2, 'Kniha kouzel', '', false)
    const npcs = db.listNpcs('c1')
    db.addRelation(npcs[0].id, npcs[1].id, 'spojenci', 'důvěra')
    db.upsertEntity({
      campaign: 'c1',
      type: 'custom',
      custom_type: 'Řád',
      name: 'Stříbrná věž',
      role: 'tajná organizace',
      status: 'aktivní',
      notes: 'poznámka'
    })
    db.saveCombatState({
      id: 'legacy-combat',
      campaign: 'c1',
      fileRel: 'c1/test.md',
      name: 'Lesní setkání',
      status: 'active',
      round: 1,
      activeId: 'mirela',
      combatants: [
        {
          id: 'mirela',
          kind: 'pc',
          name: 'Mirela',
          pcId: id2,
          initiative: 14,
          dexMod: 2,
          maxHp: 24,
          hp: 20,
          tempHp: 0,
          conditions: [],
          concentration: null,
          reactionUsed: false,
          defeated: false,
          sortOrder: 0
        }
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })

    const campaignData = db.exportCampaignDatabase('c1')
    const { parseCampaignBackup, CAMPAIGN_BACKUP_FORMAT, CAMPAIGN_BACKUP_VERSION } =
      await import('../src/shared/campaignBackup.js')
    const parsedBackup = parseCampaignBackup({
      format: CAMPAIGN_BACKUP_FORMAT,
      version: CAMPAIGN_BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      campaign: { id: 'c1', name: 'C1' },
      files: [{ path: 'session.md', contentBase64: 'SGVsbG8=' }],
      data: campaignData
    })
    assert.equal(parsedBackup.ok, true, parsedBackup.error)
    assert.ok(parsedBackup.backup)
    db.importCampaignDatabase('c2', 'c1', parsedBackup.backup.data)
    assert.equal(db.listPcs('c2').length, db.listPcs('c1').length)
    assert.equal(db.listPcItems(db.listPcs('c2')[0].id).length, 1)
    assert.equal(db.listCanon('c2').length, db.listCanon('c1').length)
    assert.equal(db.listRelations('c2').length, 1)
    assert.equal(db.listEntities('c2').find((e) => e.name === 'Stříbrná věž')?.custom_type, 'Řád')
    const copiedCombat = db.getActiveCombat('c2', 'c2/test.md')
    assert.ok(copiedCombat)
    assert.notEqual(copiedCombat.id, 'legacy-combat')
    assert.equal(
      copiedCombat.combatants[0].pcId,
      db.listPcs('c2')[0].id,
      'combat references must point at the newly imported PC row'
    )
    const copiedSession = db.listRecentSessions('c2')[0]
    assert.ok(copiedSession)
    assert.equal(copiedSession?.file_rel, 'c2/test.md')
    assert.ok(db.listSessionEvents(copiedSession.id).some((event) => event.kind === 'pc_damage'))

    const invalidCampaignData = structuredClone(campaignData)
    invalidCampaignData.npc[1].name = invalidCampaignData.npc[0].name
    assert.throws(() => db.importCampaignDatabase('c3', 'c1', invalidCampaignData))
    assert.equal(db.listNpcs('c3').length, 0, 'failed imports roll back all inserted campaign rows')
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
