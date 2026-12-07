import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('FTS lore index: incremental refresh, diacritics-insensitive search, alias mentions', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-db-test-'))
  const workspace = mkdtempSync(join(tmpdir(), 'dmapp-ws-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    // workspace: one campaign doc mentioning Kapitán Mirek twice (once by alias)
    mkdirSync(join(workspace, 'c1'))
    const doc = join(workspace, 'c1', 'test.md')
    writeFileSync(
      doc,
      [
        '# Test doc',
        '',
        '## Scéna 1',
        'Kapitán Mirek přišel do přístavu.',
        'Kapitán se usmál.',
        '',
        '## Scéna 2',
        'Nic zde.'
      ].join('\n'),
      'utf-8'
    )
    // settings.json → workspaceRoot (getSettings caches on first read)
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ workspaceRoot: workspace }),
      'utf-8'
    )

    const lore = await import('../src/main/loreIndex.js')
    const db = await import('../src/main/db.js')

    // first refresh indexes the file, second is a no-op
    assert.equal(lore.refreshLoreIndex('c1'), 1)
    assert.equal(lore.refreshLoreIndex('c1'), 0)

    // diacritics-insensitive: query without diacritics hits accented text
    const hits = lore.searchLoreFts('c1', 'kapitan mirek')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].line, 4)
    assert.equal(hits[0].heading, 'Scéna 1')
    assert.match(hits[0].file, /test\.md$/)

    // prefix matching: "mir" hits "Mirek" (a sklonování typu "Mirka" taky)
    assert.equal(lore.searchLoreFts('c1', 'mir').length, 1)

    // entity + alias are one entity: mention search merges both rows
    db.upsertEntity({
      campaign: 'c1',
      type: 'npc',
      name: 'Kapitán Mirek',
      role: 'kapitán lodi',
      status: '',
      notes: ''
    })
    const entities = db.listEntities('c1')
    const mirek = entities.find((e) => e.name === 'Kapitán Mirek')!
    assert.ok(mirek, 'entity created')
    assert.equal(db.addAlias(mirek.id, 'kapitán'), true)
    // duplicate alias rejected
    assert.equal(db.addAlias(mirek.id, 'Kapitán'), false)

    const mentions = lore.entityMentions('c1', ['Kapitán Mirek', 'kapitán'])
    assert.deepEqual(
      mentions.map((m) => m.line).sort(),
      [4, 5]
    )

    // NPC mirror: upsertNpc creates an entity row of type npc
    db.upsertNpc({
      campaign: 'c1',
      name: 'Test Npc',
      role: 'test',
      status: 'alive',
      canon: 0,
      notes: ''
    })
    const mirror = db.entityForNpc('c1', 'Test Npc')
    assert.ok(mirror, 'npc mirrored to entity')
    assert.equal(mirror!.type, 'npc')

    // file change → reindex picks it up incrementally
    writeFileSync(doc, readFileSync(doc, 'utf-8') + '\nMirek odplul.\n', 'utf-8')
    utimesSync(doc, new Date(), new Date(Date.now() + 5000))
    assert.equal(lore.refreshLoreIndex('c1'), 1)
    assert.ok(lore.searchLoreFts('c1', 'odplul').length === 1)

    // alias rows cascade-delete with the entity
    const aliasCountBefore = db.listAliases(mirek.id).length
    assert.equal(aliasCountBefore, 1)
    db.deleteEntity(mirek.id)
    assert.equal(db.listAliases(mirek.id).length, 0)
  } finally {
    rmSync(userData, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})
