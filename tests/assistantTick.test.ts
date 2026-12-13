import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMemoryMessages,
  buildTickMessages,
  parseTickResponse
} from '../src/main/assistant/prompts.js'
import { classifyTranscriptTrigger, detectEventTriggers } from '../src/main/assistant/triggers.js'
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

test('parseTickResponse validates action suggestions and caps them across hints', () => {
  const out = parseTickResponse(
    JSON.stringify({
      hints: [
        {
          kind: 'auto',
          content: 'Ikki dostal zásah za 5.',
          suggestions: [
            { type: 'damage_pc', pc: 'Ikki Peeky', amount: '5', label: 'Zraň Ikki', reason: 'Hráč hlásil 5 damage' },
            { type: 'damage_pc', pc: 'Ikki Peeky', amount: 0, label: 'invalid amount dropped' }
          ]
        },
        {
          kind: 'auto',
          content: 'Skrytý kobold vystoupil ze stínu.',
          suggestions: [
            { type: 'dr_reveal_token', token: 'Kobold 2', label: 'Odkrýt kobolda' },
            { type: 'send_discord', content: 'Ze stínu vystupuje kobold s tasenou čepelí.', label: 'Poslat read-aloud' }
          ]
        }
      ],
      canonFacts: [],
      npcs: []
    })
  )
  assert.ok(out)
  assert.equal(out.hints.length, 2)
  assert.deepEqual(out.hints[0].suggestions, [
    { type: 'damage_pc', pc: 'Ikki Peeky', amount: 5, label: 'Zraň Ikki', reason: 'Hráč hlásil 5 damage' }
  ])
  // global budget is two suggestions per scan, so only one survives in the second hint
  assert.deepEqual(out.hints[1].suggestions, [
    { type: 'dr_reveal_token', token: 'Kobold 2', label: 'Odkrýt kobolda' }
  ])
})

test('parseTickResponse drops unknown or untargeted action suggestions', () => {
  const out = parseTickResponse(
    JSON.stringify({
      hints: [{
        kind: 'auto',
        content: 'nejistý návrh',
        suggestions: [
          { type: 'delete_everything', pc: 'Ikki' },
          { type: 'damage_pc', amount: 5 },
          { type: 'dr_reveal_token', label: 'Odkrýt něco neurčitého' },
          { type: 'send_discord', content: 'ahoj hráčům' }
        ]
      }],
      canonFacts: [],
      npcs: []
    })
  )
  assert.ok(out)
  assert.deepEqual(out.hints[0].suggestions, [
    { type: 'send_discord', content: 'ahoj hráčům', label: 'Poslat na Discord' }
  ])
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
    newSegments: [seg(1, 'je tam něco nebezpečného?')],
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

test('classifyTranscriptTrigger accepts meaningful player questions even without final punctuation', () => {
  assert.deepEqual(classifyTranscriptTrigger('Tak co je asi za těma dveřma', 'sys'), ['otázka v transcriptu'])
  assert.deepEqual(classifyTranscriptTrigger('Vidím něco ve stínu?', 'sys'), ['otázka v transcriptu'])
})

test('classifyTranscriptTrigger ignores backchannels and ordinary DM questions to players', () => {
  assert.deepEqual(classifyTranscriptTrigger('jo?', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('hm', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('Co děláte teď?', 'mic'), [])
  // …but a DM explicitly thinking aloud at the assistant still counts
  assert.deepEqual(classifyTranscriptTrigger('Nevím, co teď udělat?', 'mic'), ['otázka v transcriptu'])
})

test('classifyTranscriptTrigger detects explicit waiting on the DM', () => {
  const reasons = classifyTranscriptTrigger('Čekáme na tebe, co říká kapitán?', 'sys')
  assert.ok(reasons.includes('explicitní čekání na DM'))
  assert.ok(reasons.includes('otázka v transcriptu'))
  assert.deepEqual(classifyTranscriptTrigger('Tak co teď?', 'sys'), ['explicitní čekání na DM'])
})

test('classifyTranscriptTrigger detects rules, monster, loot, map and initiative needs', () => {
  assert.ok(classifyTranscriptTrigger('Jak funguje opportunity attack, když odejdu z dosahu?', 'sys').includes('pravidlová nejasnost'))
  assert.ok(classifyTranscriptTrigger('Můžeš najít nějaký statblock pro goblin šéfa?', 'sys').includes('monstrum/statblock'))
  assert.ok(classifyTranscriptTrigger('Prohledáváme těla, co je na nich za loot?', 'sys').includes('loot/poklad'))
  assert.ok(classifyTranscriptTrigger('Ukaž nám prosím mapu jeskyně', 'sys').includes('mapa/prostor'))
  assert.ok(classifyTranscriptTrigger('Hoďte si iniciativu, jedeme do souboje', 'sys').includes('iniciativa/souboj'))
})

test('classifyTranscriptTrigger does not fire on ordinary narration with similar vocabulary', () => {
  assert.deepEqual(classifyTranscriptTrigger('Zabiju goblina mečem a pokračuju dál', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('Použiju kouzlo a odejdu', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('Mám mapu v ruce', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('Poklad je náš', 'sys'), [])
  assert.deepEqual(classifyTranscriptTrigger('prostě řeč bez otázky', 'sys'), [])
})

test('detectEventTriggers combines multiple deterministic transcript reasons once', () => {
  const t = detectEventTriggers({
    newSegments: [
      seg(1, 'Jak funguje koncentrace?', 'sys'),
      seg(2, 'A můžeš najít statblock toho šéfa?', 'sys'),
      seg(3, 'Ještě jednou jak funguje koncentrace?', 'sys')
    ],
    combatActive: false, lastCombatActive: false, checklistJson: 'x', lastChecklistJson: 'x'
  })
  assert.equal(t.fired, true)
  assert.deepEqual(t.reasons, ['otázka v transcriptu', 'pravidlová nejasnost', 'monstrum/statblock'])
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
  assert.doesNotMatch(system, /strukturované návrhy akcí/)
})

test('buildTickMessages exposes conservative structured action schema only in experiment mode', () => {
  const { system } = buildTickMessages({
    memory: '',
    newTranscript: [seg(1, 'dostal jsem za pět')],
    trigger: 'combat začal',
    canonFacts: [],
    pcs: [],
    combat: null,
    hooks: [],
    experimentActions: true
  })
  assert.match(system, /strukturované návrhy akcí/)
  assert.match(system, /DM je vždy musí ručně potvrdit/)
  assert.match(system, /damage\/heal jen když transcript jednoznačně říká počet HP/)
  assert.match(system, /dr_reveal_token/)
  assert.match(system, /send_discord/)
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
