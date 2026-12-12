import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatRelativeTime,
  parseRecapDraft,
  relativeSeconds,
  serializeSessionEvents
} from '../src/renderer/src/lib/sessionRecap.js'
import type { SessionEvent } from '../src/shared/types.js'

test('parseRecapDraft extracts recap, canon bullets and numbered hooks', () => {
  const parsed = parseRecapDraft(`## Recap
Party jednala s X a získala mapu.

## Canon návrhy
- X ví o slabostech party
- Mapa ukazuje skrytý průchod

## Hooky na příště
1. X může party kontaktovat přes posla
* Mapa odhalí novou lokaci
`)

  assert.equal(parsed.recap, 'Party jednala s X a získala mapu.')
  assert.deepEqual(parsed.canon, ['X ví o slabostech party', 'Mapa ukazuje skrytý průchod'])
  assert.deepEqual(parsed.hooks, ['X může party kontaktovat přes posla', 'Mapa odhalí novou lokaci'])
})

test('parseRecapDraft accepts unaccented headings and plain proposal lines', () => {
  const parsed = parseRecapDraft(`## Recap
Krátké shrnutí.
## Canon navrhy
NPC Ada je mrtvá.
## Hooky na priste
Vyšetřit její vraždu.
`)
  assert.deepEqual(parsed.canon, ['NPC Ada je mrtvá.'])
  assert.deepEqual(parsed.hooks, ['Vyšetřit její vraždu.'])
})

test('SQLite UTC timestamps produce relative session times', () => {
  const seconds = relativeSeconds('2026-01-01 10:12:30', '2026-01-01 10:00:00')
  assert.equal(seconds, 750)
  assert.equal(formatRelativeTime(seconds), '+12:30')
})

function event(id: number, minute: number, text: string): SessionEvent {
  return {
    id,
    session_id: 1,
    campaign: 'c1',
    kind: 'note',
    text,
    data: '{}',
    ts: `2026-01-01 10:${String(minute).padStart(2, '0')}:00`
  }
}

test('serializeSessionEvents renders combat mirrors in Czech without internal sync metadata', () => {
  const combatEvent: SessionEvent = {
    id: 10,
    session_id: 1,
    campaign: 'c1',
    kind: 'combat_event',
    text: 'Áša dostává 7 slashing — HP 7→0 — Áša je na 0 HP',
    data: JSON.stringify({
      source: 'combat',
      combatName: 'Test encounter',
      round: 2,
      combatDedupe: 'internal-hash',
      combatData: { hpBefore: 7, hpAfter: 0 }
    }),
    ts: '2026-01-01 10:02:00'
  }
  const endEvent: SessionEvent = {
    ...combatEvent,
    id: 11,
    kind: 'combat_end',
    text: 'Boj skončil po 2 kolech',
    ts: '2026-01-01 10:03:00'
  }
  const out = serializeSessionEvents([combatEvent, endEvent], '2026-01-01 10:00:00')
  assert.match(out, /\[\+02:00\] boj: Áša dostává 7 slashing/)
  assert.match(out, /\(Test encounter · kolo 2\)/)
  assert.match(out, /\[\+03:00\] boj skončil: Boj skončil po 2 kolech/)
  assert.ok(!out.includes('internal-hash'))
  assert.ok(!out.includes('hpBefore'))
})

test('serializeSessionEvents keeps chronology and marks truncation', () => {
  const events = [event(1, 0, 'začátek'), event(2, 1, 'party jedná s X'), event(3, 2, 'získali mapu')]
  const full = serializeSessionEvents(events, '2026-01-01 10:00:00', 12000)
  assert.ok(full.indexOf('začátek') < full.indexOf('party jedná s X'))
  assert.ok(full.indexOf('party jedná s X') < full.indexOf('získali mapu'))

  const many = Array.from({ length: 100 }, (_, i) => event(i + 1, i % 60, `událost ${i} ${'x'.repeat(80)}`))
  const truncated = serializeSessionEvents(many, '2026-01-01 10:00:00', 1200)
  assert.match(truncated, /zkráceno: vynecháno \d+ nejstarších událostí/)
  assert.ok(truncated.includes('událost 99'))
  assert.ok(truncated.length <= 1400)
})
