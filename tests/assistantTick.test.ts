import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMemoryMessages,
  buildTickMessages,
  detectEventTriggers,
  parseTickResponse
} from '../src/main/assistant/prompts.js'
import type { TranscriptSegment } from '../src/shared/types.js'

function seg(id: number, text: string, source: 'mic' | 'sys' = 'sys'): TranscriptSegment {
  return { id, session_id: 1, campaign: 'c1', source, t0: id * 10, t1: id * 10 + 5, text, wall: '2026-12-10T19:42:11Z', ts: '' }
}

test('parseTickResponse parses clean strict JSON', () => {
  const out = parseTickResponse(
    '{"hints": [{"kind": "advice", "content": "nech hráče hodit"}], "canonFacts": ["Kapitán Mirek — nabídl 50 zlatých za karavanu"], "npcs": [{"name": "Mirek", "role": "kapitán"}]}'
  )
  assert.ok(out)
  assert.equal(out.hints.length, 1)
  assert.equal(out.hints[0].kind, 'advice')
  assert.deepEqual(out.canonFacts, ['Kapitán Mirek — nabídl 50 zlatých za karavanu'])
  assert.deepEqual(out.npcs, [{ name: 'Mirek', role: 'kapitán' }])
})

test('parseTickResponse tolerates markdown fences and surrounding prose', () => {
  const out = parseTickResponse(
    'Tady je výsledek:\n```json\n{"hints": [], "canonFacts": [], "npcs": []}\n```\nHotovo.'
  )
  assert.ok(out)
  assert.equal(out.hints.length, 0)
})

test('parseTickResponse returns null for garbage', () => {
  assert.equal(parseTickResponse('žádný json tady'), null)
  assert.equal(parseTickResponse('{broken json'), null)
  assert.equal(parseTickResponse(''), null)
})

test('parseTickResponse sanitizes invalid kinds to auto and caps counts', () => {
  const out = parseTickResponse(
    JSON.stringify({
      hints: [
        { kind: 'readaloud', content: 'a' },
        { kind: 'NONSENSE', content: 'b' },
        { kind: 'npc', content: 'c — dropped over cap' }
      ],
      canonFacts: ['krátký', 'tento fakt je dostatečně dlouhý na přijetí', 'také dlouhý fakt', 'třetí nad cap'],
      npcs: []
    })
  )
  assert.ok(out)
  assert.equal(out.hints.length, 2)
  assert.equal(out.hints[0].kind, 'readaloud')
  assert.equal(out.hints[1].kind, 'auto')
  assert.equal(out.canonFacts.length, 2) // 'krátký' filtered (too short), cap 2
  assert.equal(out.canonFacts[0], 'tento fakt je dostatečně dlouhý na přijetí')
})

test('parseTickResponse rejects non-proper-noun npc names', () => {
  const out = parseTickResponse(
    JSON.stringify({
      hints: [],
      canonFacts: [],
      npcs: [
        { name: 'goblin', role: 'lowercase — reject' },
        { name: 'Mirek', role: 'ok' },
        { name: 'X', role: 'too short' },
        { name: 'Pan Mirek', role: 'two words ok' }
      ]
    })
  )
  assert.ok(out)
  assert.deepEqual(out.npcs.map((n) => n.name), ['Mirek', 'Pan Mirek'])
})

test('detectEventTriggers fires on question in new segments', () => {
  const t = detectEventTriggers({
    newSegments: [seg(1, 'tak co tam jako je?')],
    combatActive: false, lastCombatActive: false, checklistJson: 'x', lastChecklistJson: 'x'
  })
  assert.equal(t.fired, true)
  assert.deepEqual(t.reasons, ['otázka v transcriptu'])
})

test('detectEventTriggers fires on combat transitions both ways', () => {
  const start = detectEventTriggers({
    newSegments: [], combatActive: true, lastCombatActive: false, checklistJson: 'x', lastChecklistJson: 'x'
  })
  assert.deepEqual(start.reasons, ['combat začal'])
  const end = detectEventTriggers({
    newSegments: [], combatActive: false, lastCombatActive: true, checklistJson: 'x', lastChecklistJson: 'x'
  })
  assert.deepEqual(end.reasons, ['combat skončil'])
})

test('detectEventTriggers fires on checklist change and combines reasons', () => {
  const t = detectEventTriggers({
    newSegments: [seg(1, 'je tam?')],
    combatActive: true, lastCombatActive: false,
    checklistJson: '{"a":true}', lastChecklistJson: '{"a":false}'
  })
  assert.equal(t.reasons.length, 3)
})

test('detectEventTriggers quiet when nothing changed', () => {
  const t = detectEventTriggers({
    newSegments: [seg(1, 'prostě řeč bez otázky')],
    combatActive: true, lastCombatActive: true, checklistJson: 'x', lastChecklistJson: 'x'
  })
  assert.equal(t.fired, false)
  assert.deepEqual(t.reasons, [])
})

test('buildTickMessages includes memory, trigger and strict-JSON rules', () => {
  const { system, user } = buildTickMessages({
    memory: 'Družina je ve Bělosedle, jednají s kapitánem.',
    newTranscript: [seg(1, 'kolik chceš za průvodce?')],
    trigger: 'otázka v transcriptu',
    canonFacts: ['- Herenova říše je uzavřená'],
    pcs: [],
    combat: null,
    hooks: []
  })
  assert.match(system, /striktně JSON/)
  assert.match(system, /VĚTŠINOU PRÁZDNÉ/)
  assert.match(system, /PAMĚŤ SESSION/)
  assert.match(system, /Družina je ve Bělosedle/)
  assert.match(system, /Herenova říše je uzavřená/)
  assert.match(user, /kolik chceš za průvodce\?/)
  assert.match(user, /TRIGGER scanu: otázka v transcriptu/)
})

test('buildTickMessages notes empty transcript for event-only scans', () => {
  const { user } = buildTickMessages({
    memory: '', newTranscript: [], trigger: 'combat začal',
    canonFacts: [], pcs: [], combat: null, hooks: []
  })
  assert.match(user, /žádný nový úsek/)
})

test('buildMemoryMessages condenses previous summary with new transcript', () => {
  const { system, user } = buildMemoryMessages({
    previousSummary: 'Dosud: družina dorazila do Bělosedla.',
    newTranscript: [seg(1, 'kapitán nabídl 50 zlatých')]
  })
  assert.match(system, /250 slov/)
  assert.match(user, /družina dorazila do Bělosedla/)
  assert.match(user, /kapitán nabídl 50 zlatých/)
  assert.match(user, /DOSAVADNÍ SHRNUTÍ/)
})
