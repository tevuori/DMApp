import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('SQLite encounter presets persist compositions, update by name and stay scoped', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-encounter-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  try {
    const db = await import('../src/main/db.js')

    const id = db.saveEncounterPreset({
      campaign: 'c1',
      fileRel: 'c1/session.md',
      sectionAnchor: 'scena-1',
      name: 'Lesní přepadení',
      entries: [
        { name: 'Goblin', count: 4, slug: 'goblin', statblockAnchor: 'goblin-aidedd' },
        { name: 'Warg', count: 2, slug: 'worg' },
        { name: 'Goblin', count: 1, slug: 'goblin' }
      ]
    })
    assert.ok(id > 0)

    let presets = db.listEncounterPresets('c1', 'c1/session.md', 'scena-1')
    assert.equal(presets.length, 1)
    assert.equal(presets[0].id, id)
    assert.equal(presets[0].name, 'Lesní přepadení')
    const byName = new Map(presets[0].entries.map((e) => [e.name, e]))
    assert.equal(byName.get('Goblin')?.count, 5, 'duplicate rows are merged')
    assert.equal(byName.get('Goblin')?.slug, 'goblin')
    assert.equal(byName.get('Goblin')?.statblockAnchor, 'goblin-aidedd')
    assert.equal(byName.get('Warg')?.count, 2)

    // Same campaign+file+section+name updates in place instead of duplicating.
    const id2 = db.saveEncounterPreset({
      campaign: 'c1',
      fileRel: 'c1/session.md',
      sectionAnchor: 'scena-1',
      name: 'Lesní přepadení',
      entries: [{ name: 'Goblin', count: 2 }]
    })
    assert.equal(id2, id)
    presets = db.listEncounterPresets('c1', 'c1/session.md', 'scena-1')
    assert.equal(presets.length, 1)
    assert.deepEqual(
      presets[0].entries.map((e) => [e.name, e.count]),
      [['Goblin', 2]]
    )

    // Campaign/file/section scoping is explicit.
    assert.equal(db.listEncounterPresets('c2', 'c1/session.md', 'scena-1').length, 0)
    assert.equal(db.listEncounterPresets('c1', 'c1/other.md', 'scena-1').length, 0)
    assert.equal(db.listEncounterPresets('c1', 'c1/session.md', 'scena-2').length, 0)
    assert.equal(db.listEncounterPresets('c1', 'c1/session.md').length, 1)

    assert.throws(
      () =>
        db.saveEncounterPreset({
          campaign: 'c1',
          fileRel: 'c1/session.md',
          sectionAnchor: 'scena-1',
          name: 'Prázdný',
          entries: [{ name: 'Goblin', count: 0 }]
        }),
      /aspoň jedno monstrum/
    )

    db.deleteEncounterPreset(id)
    assert.equal(db.listEncounterPresets('c1').length, 0)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
