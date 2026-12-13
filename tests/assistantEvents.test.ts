import test from 'node:test'
import assert from 'node:assert/strict'
import { assistantHintCreatedPayload } from '../src/shared/assistantEvents.js'
import type { AssistantHint } from '../src/shared/types.js'

function hint(overrides: Partial<AssistantHint> = {}): AssistantHint {
  return {
    id: 7,
    session_id: 3,
    campaign: 'c1',
    kind: 'advice',
    prompt_hint: '',
    content: 'Nezapomeň na kapitánovu slíbenou odměnu.',
    actions: '[]',
    suggestions_json: '[]',
    status: 'new',
    created_at: '2026-12-10T19:42:11Z',
    ...overrides
  }
}

test('assistantHintCreatedPayload carries identity but not the full markdown body', () => {
  const payload = assistantHintCreatedPayload(hint())
  assert.equal(payload.id, 7)
  assert.equal(payload.session_id, 3)
  assert.equal(payload.campaign, 'c1')
  assert.equal(payload.kind, 'advice')
  assert.equal(payload.created_at, '2026-12-10T19:42:11Z')
  assert.equal(payload.preview, 'Nezapomeň na kapitánovu slíbenou odměnu.')
  // the compact event must not leak the full content field
  assert.equal('content' in payload, false)
  assert.equal('actions' in payload, false)
  assert.equal('prompt_hint' in payload, false)
})

test('assistantHintCreatedPayload collapses markdown whitespace for the toast preview', () => {
  const payload = assistantHintCreatedPayload(
    hint({ content: '## Nadpis\n\n- první bod\n- druhý bod\n\n> citace' })
  )
  assert.equal(payload.preview.includes('\n'), false)
  assert.match(payload.preview, /^## Nadpis - první bod - druhý bod > citace$/)
})

test('assistantHintCreatedPayload clips long previews with ellipsis', () => {
  const long = 'x'.repeat(400)
  const payload = assistantHintCreatedPayload(hint({ content: long }))
  assert.equal(payload.preview.length, 160)
  assert.ok(payload.preview.endsWith('…'))
  const short = 'y'.repeat(160)
  assert.equal(assistantHintCreatedPayload(hint({ content: short })).preview, short)
})

test('assistantHintCreatedPayload supports custom and auto kinds', () => {
  assert.equal(assistantHintCreatedPayload(hint({ kind: 'custom' })).kind, 'custom')
  assert.equal(assistantHintCreatedPayload(hint({ kind: 'auto' })).kind, 'auto')
})
