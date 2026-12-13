import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Combatant, CombatEvent, CombatState } from '../src/shared/types.js'

function combatant(overrides: Partial<Combatant> = {}): Combatant {
  return {
    id: 'pc-combatant',
    kind: 'pc',
    name: 'Áša',
    pcId: 1,
    initiative: 12,
    dexMod: 4,
    ac: 17,
    maxHp: 30,
    hp: 18,
    tempHp: 5,
    conditions: ['otupělá'],
    concentration: 'Bless',
    reactionUsed: false,
    defeated: false,
    sortOrder: 0,
    ...overrides
  }
}

function combatStateFor(combatants: Combatant[], overrides: Partial<CombatState> = {}): CombatState {
  return {
    id: 'combat-live',
    campaign: 'c1',
    fileRel: 'c1/test.md',
    name: 'Test encounter',
    status: 'active',
    round: 1,
    activeId: combatants[0]?.id ?? null,
    combatants,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    ...overrides
  }
}

function combatEvent(
  state: CombatState,
  clientId: string,
  kind: CombatEvent['kind'],
  text: string,
  data: unknown = {}
): Omit<CombatEvent, 'id' | 'ts'> {
  return {
    clientId,
    combatId: state.id,
    campaign: state.campaign,
    fileRel: state.fileRel,
    round: state.round,
    kind,
    actor: '',
    target: 'Áša',
    text,
    dataJson: JSON.stringify(data)
  }
}

test('SQLite combat truth sync: migrations, bidirectional HP sync and idempotent session mirrors', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-combat-truth-test-'))
  process.env.DMAPP_TEST_USERDATA = userData
  const { DatabaseSync } = require('node:sqlite')
  const legacy = new DatabaseSync(join(userData, 'dmapp.db'))
  const importedSheet = JSON.stringify({
    attacks: [{ name: 'Battleaxe', hit: '+4', damage: '1d8+2 Slashing' }],
    abilities: { DEX: 19 }
  })

  // Simulate the real pre-upgrade DB: hand-added nullable pc columns and a
  // session_event CHECK constraint that does not know combat kinds yet.
  legacy.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session_run (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT DEFAULT '',
      title TEXT DEFAULT '',
      started_at TEXT DEFAULT (datetime('now')),
      ended_at TEXT
    );
    CREATE TABLE session_event (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES session_run(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN (
        'note','roll','monster_kill','loot_add','loot_status','npc_status','pc_damage','pc_heal','pc_condition'
      )),
      text TEXT NOT NULL,
      data TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE pc (
      id INTEGER PRIMARY KEY,
      campaign TEXT NOT NULL,
      name TEXT NOT NULL,
      player TEXT DEFAULT '',
      class_name TEXT DEFAULT '',
      level INTEGER DEFAULT 1,
      ac INTEGER DEFAULT 10,
      max_hp INTEGER DEFAULT 1,
      hp INTEGER DEFAULT 1,
      dex_mod INTEGER,
      data_json TEXT,
      perc_bonus INTEGER DEFAULT 0,
      ins_bonus INTEGER DEFAULT 0,
      inv_bonus INTEGER DEFAULT 0,
      languages TEXT DEFAULT '',
      conditions TEXT DEFAULT '[]',
      notes TEXT DEFAULT '',
      UNIQUE(campaign, name)
    );
    CREATE TABLE pc_item (
      id INTEGER PRIMARY KEY,
      pc_id INTEGER NOT NULL REFERENCES pc(id) ON DELETE CASCADE,
      item TEXT NOT NULL,
      attuned INTEGER DEFAULT 0,
      note TEXT DEFAULT ''
    );
    CREATE TABLE combat (
      id TEXT PRIMARY KEY,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('setup','active','finished')),
      round INTEGER NOT NULL DEFAULT 0,
      active_id TEXT,
      state_json TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE combat_event (
      id INTEGER PRIMARY KEY,
      combat_id TEXT NOT NULL REFERENCES combat(id) ON DELETE CASCADE,
      campaign TEXT NOT NULL,
      file_rel TEXT NOT NULL DEFAULT '',
      round INTEGER NOT NULL,
      kind TEXT NOT NULL,
      actor TEXT DEFAULT '',
      target TEXT DEFAULT '',
      text TEXT NOT NULL,
      data_json TEXT DEFAULT '{}',
      ts TEXT DEFAULT (datetime('now'))
    );
  `)
  legacy.prepare(
    `INSERT INTO combat (id, campaign, file_rel, name, status, round, state_json)
     VALUES ('legacy-combat', 'c1', 'c1/test.md', 'legacy', 'finished', 0, '{"combatants":[]}')`
  ).run()
  legacy.prepare(
    `INSERT INTO combat_event (combat_id, campaign, file_rel, round, kind, text)
     VALUES ('legacy-combat', 'c1', 'c1/test.md', 0, 'system', 'legacy combat row')`
  ).run()
  const sessionId = Number(
    legacy.prepare("INSERT INTO session_run (campaign, file_rel, title) VALUES ('c1', 'c1/test.md', 'live')").run().lastInsertRowid
  )
  legacy.prepare("INSERT INTO session_event (session_id, campaign, kind, text, data) VALUES (?, 'c1', 'note', 'legacy note', '{}')").run(sessionId)
  const pcId = Number(
    legacy.prepare(
      `INSERT INTO pc (campaign, name, player, class_name, level, ac, max_hp, hp, dex_mod, data_json,
        perc_bonus, ins_bonus, inv_bonus, languages, conditions, notes)
       VALUES ('c1', 'Áša', 'Terka', 'klerik', 4, 17, 30, 20, 4, ?, 2, 3, 1, 'společná', '[]', '')`
    ).run(importedSheet).lastInsertRowid
  )
  legacy.prepare('INSERT INTO pc_item (pc_id, item, attuned, note) VALUES (?, ?, 0, ?)').run(pcId, 'Meč', 'zachovaný')
  legacy.close()

  try {
    const db = await import('../src/main/db.js')
    db.getDb()

    // Hand-created nullable columns are normalized to the official NOT NULL
    // defaults without losing either PC inventory rows or old session events.
    const pcCols = db.getDb().prepare('PRAGMA table_info(pc)').all() as {
      name: string
      notnull: number
      dflt_value: string | null
    }[]
    const dexCol = pcCols.find((c) => c.name === 'dex_mod')
    const dataCol = pcCols.find((c) => c.name === 'data_json')
    assert.equal(dexCol?.notnull, 1)
    assert.equal(dexCol?.dflt_value, '0')
    assert.equal(dataCol?.notnull, 1)
    assert.equal(dataCol?.dflt_value, "'{}'")
    assert.equal(db.listPcItems(pcId).length, 1, 'pc_item rows survive the pc table rebuild')
    assert.equal(db.listSessionEvents(sessionId)[0]?.text, 'legacy note')
    assert.match(
      (db.getDb().prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='session_event'").get() as { sql: string }).sql,
      /'combat_event'/
    )
    const combatEventCols = db.getDb().prepare('PRAGMA table_info(combat_event)').all() as { name: string }[]
    assert.ok(combatEventCols.some((c) => c.name === 'client_id'))
    assert.equal(db.getCombatEvents('legacy-combat')[0]?.text, 'legacy combat row')
    assert.equal(db.getCombatEvents('legacy-combat')[0]?.clientId, undefined)

    const migratedPc = db.getPc(pcId)
    assert.equal(migratedPc?.dexMod, 4)
    assert.equal(migratedPc?.dataJson, importedSheet)

    // Ordinary partial updates preserve sheet data; explicit sheet updates round-trip.
    db.updatePc(pcId, { notes: 'nezasáhne do sheetu' })
    assert.equal(db.getPc(pcId)?.dexMod, 4)
    assert.equal(db.getPc(pcId)?.dataJson, importedSheet)
    const updatedSheet = JSON.stringify({ attacks: [{ name: 'Rapier', hit: '+6', damage: '1d8+4 Piercing' }] })
    db.updatePc(pcId, { dexMod: 5, dataJson: updatedSheet })
    assert.equal(db.getPc(pcId)?.dexMod, 5)
    assert.equal(db.getPc(pcId)?.dataJson, updatedSheet)

    const initialCombatant = combatant({ pcId, hp: 18 })
    const initial = combatStateFor([initialCombatant])
    db.commitCombat({
      state: initial,
      events: [combatEvent(initial, 'start-1', 'combat-start', 'Kolo 1 — boj začal: Áša')]
    })
    assert.equal(db.getPc(pcId)?.hp, 20, 'initial combat creation must not overwrite PC HP')

    const damaged = combatStateFor([{ ...initialCombatant, hp: 12 }], {
      updatedAt: '2026-01-01T10:01:00.000Z'
    })
    const damageCommit = {
      state: damaged,
      events: [
        combatEvent(
          damaged,
          'damage-1',
          'damage',
          'Áša dostává 6 damage (temp 5→0, HP 18→12)',
          { amount: 6, hpBefore: 18, hpAfter: 12, tempBefore: 5, tempAfter: 0 }
        ),
        combatEvent(
          damaged,
          'condition-1',
          'condition',
          'Áša: stav frightened přidán',
          { before: { defeated: false }, after: { defeated: false }, condition: 'frightened' }
        )
      ]
    }
    const committedDamage = db.commitCombat(damageCommit)
    assert.equal(db.getPc(pcId)?.hp, 12, 'combat HP delta propagates to pc.hp')

    // Repeating byte-for-byte the same commit is an idempotency no-op both in
    // combat_event and in the live session mirror.
    db.commitCombat(damageCommit)
    assert.equal(db.getPc(pcId)?.hp, 12)
    const duplicateCheck = db.getDb()
      .prepare("SELECT COUNT(*) AS n FROM combat_event WHERE client_id = 'damage-1'")
      .get() as { n: number }
    assert.equal(duplicateCheck.n, 1)

    // Events from older clients without clientId use an exact-commit fingerprint,
    // so byte-for-byte retries still cannot duplicate combat_event rows.
    const legacyEvent = combatEvent(
      damaged,
      '',
      'hp',
      'Legacy HP úprava',
      { hpBefore: 18, hpAfter: 12 }
    )
    delete legacyEvent.clientId
    const legacyCommit = { state: damaged, events: [legacyEvent] }
    db.commitCombat(legacyCommit)
    db.commitCombat(legacyCommit)
    const legacyDuplicateCheck = db.getDb()
      .prepare("SELECT COUNT(*) AS n FROM combat_event WHERE text = 'Legacy HP úprava'")
      .get() as { n: number }
    assert.equal(legacyDuplicateCheck.n, 1)

    let sessionEvents = db.listSessionEvents(sessionId)
    assert.equal(sessionEvents.filter((e) => e.kind === 'combat_start').length, 1)
    assert.equal(sessionEvents.filter((e) => e.kind === 'combat_event' && e.text.includes('HP 18→12')).length, 1)
    assert.equal(sessionEvents.filter((e) => e.kind === 'combat_event' && e.text.includes('frightened')).length, 1)
    assert.equal(sessionEvents.filter((e) => e.kind === 'combat_event' && e.text.includes('Legacy HP úprava')).length, 1)

    // State, pc.hp, combat_event rows and session mirrors commit atomically:
    // a mirror validation failure rolls back even the already-applied PC update.
    const badAtomicState: CombatState = {
      ...committedDamage,
      combatants: committedDamage.combatants.map((c) => ({ ...c, hp: 8 })),
      updatedAt: '2026-01-01T10:01:30.000Z'
    }
    assert.throws(() => db.commitCombat({
      state: badAtomicState,
      events: [combatEvent(badAtomicState, 'bad-atomic', 'damage', '', { hpBefore: 12, hpAfter: 8 })]
    }))
    assert.equal(db.getPc(pcId)?.hp, 12, 'failed mirror insert rolls back the PC HP update')
    assert.equal(db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]?.hp, 12)
    assert.equal(
      (db.getDb().prepare("SELECT COUNT(*) AS n FROM combat_event WHERE client_id = 'bad-atomic'").get() as { n: number }).n,
      0
    )

    // Combat-originated HP truth does not rotate the sync lineage token, so a
    // follow-up combat edit is accepted without requiring a renderer reload.
    const followUpState: CombatState = {
      ...committedDamage,
      combatants: committedDamage.combatants.map((c) => ({ ...c, hp: 10 })),
      updatedAt: '2026-01-01T10:02:00.000Z'
    }
    db.commitCombat({ state: followUpState, events: [] })
    assert.equal(db.getPc(pcId)?.hp, 10)
    db.updatePc(pcId, { hp: 12 })
    assert.equal(db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]?.hp, 12)

    // PC → combat: temp HP, conditions and concentration survive; defeated is
    // set at zero and cleared by healing again.
    db.damagePc(pcId, 5)
    let synced = db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]
    assert.equal(db.getPc(pcId)?.hp, 7)
    assert.equal(synced?.hp, 7)
    assert.equal(typeof synced?.hpSyncRev, 'number', 'PC-side sync marks the canonical HP lineage')
    assert.equal(synced?.tempHp, 5)
    assert.deepEqual(synced?.conditions, ['otupělá'])
    assert.equal(synced?.concentration, 'Bless')
    assert.equal(synced?.defeated, false)

    db.damagePc(pcId, 99)
    synced = db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]
    assert.equal(db.getPc(pcId)?.hp, 0)
    assert.equal(synced?.hp, 0)
    assert.equal(synced?.defeated, true)
    assert.equal(synced?.tempHp, 5)

    db.healPc(pcId, 4)
    synced = db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]
    assert.equal(db.getPc(pcId)?.hp, 4)
    assert.equal(synced?.hp, 4)
    assert.equal(synced?.defeated, false)

    db.updatePc(pcId, { hp: 2 })
    const beforeExternal = db.getActiveCombat('c1', 'c1/test.md')
    assert.equal(beforeExternal?.combatants[0]?.hp, 2)

    // A stale renderer snapshot must not undo the newer PC-side truth when it
    // later commits unrelated combat edits.
    db.damagePc(pcId, 1)
    assert.equal(db.getPc(pcId)?.hp, 1)
    assert.ok(beforeExternal)
    db.commitCombat({
      state: {
        ...beforeExternal,
        name: 'Test encounter — stale edit',
        updatedAt: '2026-01-01T10:03:00.000Z'
      },
      events: []
    })
    assert.equal(db.getPc(pcId)?.hp, 1, 'stale combat snapshot cannot write old HP back to the PC')
    synced = db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]
    assert.equal(synced?.hp, 1)

    // A client holding the latest truth can still make combat-origin changes.
    const latest = db.getActiveCombat('c1', 'c1/test.md')
    assert.ok(latest)
    const downState: CombatState = {
      ...latest,
      combatants: latest.combatants.map((c) => ({ ...c, hp: 0 })),
      updatedAt: '2026-01-01T10:04:00.000Z'
    }
    db.commitCombat({
      state: downState,
      events: [
        combatEvent(
          downState,
          'damage-down',
          'damage',
          'Áša dostává 1 damage (HP 1→0)',
          { amount: 1, hpBefore: 1, hpAfter: 0 }
        )
      ]
    })
    assert.equal(db.getPc(pcId)?.hp, 0)
    sessionEvents = db.listSessionEvents(sessionId)
    const downMirror = sessionEvents.find((e) => e.kind === 'combat_event' && e.text.includes('HP 1→0'))
    assert.ok(downMirror)
    assert.match(downMirror.text, /Áša je na 0 HP/)

    // Finished combats are historical snapshots and do not receive PC-side HP mutations.
    const finishedCombatant = combatant({ id: 'finished-pc', pcId, hp: 0 })
    const finished = combatStateFor([finishedCombatant], {
      id: 'combat-finished',
      status: 'finished',
      activeId: null
    })
    db.commitCombat({ state: finished, events: [] })
    db.healPc(pcId, 4)
    assert.equal(db.getPc(pcId)?.hp, 4)
    assert.equal(db.getActiveCombat('c1', 'c1/test.md')?.combatants[0]?.hp, 4)
    const finishedJson = (db.getDb()
      .prepare('SELECT state_json FROM combat WHERE id = ?')
      .get('combat-finished') as { state_json: string }).state_json
    assert.equal((JSON.parse(finishedJson) as CombatState).combatants[0]?.hp, 0)

    // Defeated transitions in system events are the kill/down mirror signal.
    const current = db.getActiveCombat('c1', 'c1/test.md')
    assert.ok(current)
    const defeatEvent = combatEvent(
      current,
      'defeat-1',
      'system',
      'Goblin je poražen',
      { before: { defeated: false }, after: { defeated: true } }
    )
    db.commitCombat({
      state: current,
      events: [{ ...defeatEvent, actor: 'Goblin', target: 'Goblin' }]
    })
    sessionEvents = db.listSessionEvents(sessionId)
    assert.ok(sessionEvents.some((e) => e.kind === 'combat_event' && e.text === 'Goblin je poražen'))

    // Combat end is mirrored as a first-class session kind, again only once.
    const endState: CombatState = { ...current, status: 'finished', updatedAt: '2026-01-01T10:05:00.000Z' }
    const endCommit = {
      state: endState,
      events: [combatEvent(endState, 'end-1', 'combat-end', 'Boj skončil po 1 kolech')]
    }
    db.commitCombat(endCommit)
    db.commitCombat(endCommit)
    sessionEvents = db.listSessionEvents(sessionId)
    assert.equal(sessionEvents.filter((e) => e.kind === 'combat_end').length, 1)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
