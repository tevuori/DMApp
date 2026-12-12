import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHintMessages,
  formatTranscript,
  recentTranscriptWindow
} from '../src/main/assistant/prompts.js'
import type { PlayerCharacter, TranscriptSegment } from '../src/shared/types.js'

function seg(id: number, wall: string, text: string, source: 'mic' | 'sys' = 'sys'): TranscriptSegment {
  return { id, session_id: 1, campaign: 'c1', source, t0: id * 10, t1: id * 10 + 5, text, wall, ts: wall }
}

test('recentTranscriptWindow keeps only segments within the window of the newest one', () => {
  const segs = [
    seg(1, '2026-12-10T18:55:00Z', 'staré — před oknem'),
    seg(2, '2026-12-10T19:10:00Z', 'v okně'),
    seg(3, '2026-12-10T19:14:30Z', 'nejnovější')
  ]
  const out = recentTranscriptWindow(segs, 15)
  assert.deepEqual(out.map((s) => s.id), [2, 3])
})

test('recentTranscriptWindow anchors on the newest segment, not on now', () => {
  // all segments are hours old (listening paused) — window must still work
  const segs = [
    seg(1, '2020-01-01T09:50:00Z', 'staré'),
    seg(2, '2020-01-01T10:10:00Z', 'v okně')
  ]
  const out = recentTranscriptWindow(segs, 15)
  assert.deepEqual(out.map((s) => s.id), [2])
})

test('recentTranscriptWindow caps characters from the end, dropping oldest first', () => {
  const segs = [
    seg(1, '2026-12-10T19:14:00Z', 'a'.repeat(100)),
    seg(2, '2026-12-10T19:14:20Z', 'b'.repeat(100)),
    seg(3, '2026-12-10T19:14:40Z', 'c'.repeat(100))
  ]
  const out = recentTranscriptWindow(segs, 15, 250) // fits ~2 segments + overhead
  assert.deepEqual(out.map((s) => s.id), [2, 3])
})

test('recentTranscriptWindow handles empty input', () => {
  assert.deepEqual(recentTranscriptWindow([]), [])
})

test('formatTranscript labels mic as DM and sys as hráči with HH:MM:SS', () => {
  const out = formatTranscript([
    seg(1, '2026-12-10T19:42:11Z', 'hráči vstoupili do místnosti', 'mic'),
    seg(2, '2026-12-10T19:42:30Z', 'já útočím na goblina', 'sys')
  ])
  assert.equal(
    out,
    '[19:42:11] DM: hráči vstoupili do místnosti\n[19:42:30] hráči: já útočím na goblina'
  )
})

function pc(over: Partial<PlayerCharacter>): PlayerCharacter {
  return {
    id: 1, campaign: 'c1', name: 'Kael', player: '', className: 'fighter', level: 5,
    ac: 16, maxHp: 45, hp: 34, dexMod: 1, dataJson: '{}', percBonus: 2, insBonus: 1, invBonus: 0,
    languages: '', conditions: '[]', notes: '', ...over
  }
}

test('buildHintMessages assembles ground-truth sections and the task', () => {
  const { system, user } = buildHintMessages({
    kind: 'recap',
    docName: 'c4.md',
    docContent: '# Session 4\n\n## Scéna: Bělosedlo',
    canonFacts: ['- Herenova říše je uzavřená'],
    pcs: [pc({ conditions: '["unavený"]' })],
    combat: null,
    hooks: [{ id: 1, campaign: 'c1', pc: 'Kael', text: 'najít karavanu', status: 'open' }],
    transcript: [seg(1, '2026-12-10T19:42:11Z', 'kapitán nám nabídl 50 zlatých')]
  })
  assert.match(system, /KANON/)
  assert.match(system, /Herenova říše je uzavřená/)
  assert.match(system, /DRUŽINA \(ground truth/)
  assert.match(system, /Kael \(fighter 5\), HP 34\/45, AC 16, stavy: unavený/)
  assert.match(system, /OTEVŘENÉ HOOKY/)
  assert.match(system, /najít karavanu/)
  assert.match(system, /Session 4/)
  assert.match(user, /TRANSKRIPT HRY/)
  assert.match(user, /mic\/DM = dungeon master/)
  assert.match(user, /kapitán nám nabídl 50 zlatých/)
  assert.match(user, /Rekapitulace/)
  assert.match(user, /ÚKOL/)
})

test('buildHintMessages notes empty transcript explicitly', () => {
  const { user } = buildHintMessages({
    kind: 'readaloud',
    docName: '', docContent: '', canonFacts: [], pcs: [], combat: null, hooks: [], transcript: []
  })
  assert.match(user, /TRANSKRIPT HRY: prázdný/)
})

test('buildHintMessages includes combat state when active', () => {
  const { system } = buildHintMessages({
    kind: 'enemies',
    docName: '', docContent: '', canonFacts: [], pcs: [],
    combat: {
      id: 'x', campaign: 'c1', fileRel: 'c1/x.md', name: 'test', status: 'active',
      round: 3, activeId: 'g1',
      combatants: [
        {
          id: 'g1', kind: 'monster', name: 'Goblin', initiative: 12, dexMod: 2, sortOrder: 0,
          maxHp: 7, hp: 7, tempHp: 0, conditions: [], concentration: null,
          reactionUsed: false, defeated: false
        },
        {
          id: 'k1', kind: 'pc', name: 'Kael', initiative: 9, dexMod: 1, sortOrder: 1,
          maxHp: 45, hp: 34, tempHp: 0, conditions: [], concentration: null,
          reactionUsed: false, defeated: false
        }
      ],
      createdAt: '', updatedAt: ''
    },
    hooks: [], transcript: []
  })
  assert.match(system, /AKTIVNÍ SOUBOJ/)
  assert.match(system, /kolo 3/)
  assert.match(system, /Goblin HP 7\/7.*NA TAHU/)
  assert.match(system, /Kael HP 34\/45/)
})

test('buildHintMessages passes the DM refinement into the user message', () => {
  const { user } = buildHintMessages({
    kind: 'npc', promptHint: 'hostinský ve Bělosedle',
    docName: '', docContent: '', canonFacts: [], pcs: [], combat: null, hooks: [], transcript: []
  })
  assert.match(user, /Upřesnění od DM: hostinský ve Bělosedle/)
  assert.match(user, /NPC quicksheet/)
})
