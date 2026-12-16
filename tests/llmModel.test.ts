import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('GPT-6 Luna is the default and works with chat and tool request formats', async (t) => {
  const userData = mkdtempSync(join(tmpdir(), 'dmapp-llm-model-'))
  process.env.DMAPP_TEST_USERDATA = userData
  t.after(() => {
    delete process.env.DMAPP_TEST_USERDATA
    rmSync(userData, { recursive: true, force: true })
  })
  const { DEFAULT_SETTINGS, saveSettings } = await import('../src/main/settings.js')
  assert.equal(DEFAULT_SETTINGS.llm.model, 'gpt-6-luna')
  saveSettings({ ...DEFAULT_SETTINGS, workspaceRoot: userData, llm: {
    baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'test-only-not-a-secret', model: 'gpt-6-luna'
  } })
  const requests: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    requests.push(body)
    if (body.stream) {
      return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] })
  })
  const { llmChat, llmAgentChat } = await import('../src/main/llm.js')
  const messages = [{ role: 'user' as const, content: 'Test' }]

  await t.test('plain assistant scans use Luna without reasoning overhead', async () => {
    const result = await llmChat(messages)
    assert.equal(result.ok, true)
    assert.equal(result.model, 'gpt-6-luna')
    assert.equal(requests.at(-1)?.reasoning_effort, 'none')
    assert.equal(requests.at(-1)?.tools, undefined)
  })

  await t.test('non-streaming agent requests support function calling', async () => {
    const result = await llmAgentChat(messages, {})
    assert.equal(result.ok, true)
    assert.equal(requests.at(-1)?.reasoning_effort, 'none')
    assert.ok(Array.isArray(requests.at(-1)?.tools))
  })

  await t.test('streaming agent requests support function calling', async () => {
    const tokens: string[] = []
    const result = await llmAgentChat(messages, {}, undefined, undefined, (token) => tokens.push(token))
    assert.equal(result.ok, true)
    assert.equal(requests.at(-1)?.reasoning_effort, 'none')
    assert.equal(requests.at(-1)?.stream, true)
    assert.ok(Array.isArray(requests.at(-1)?.tools))
    assert.deepEqual(tokens, ['OK'])
  })

  await t.test('other providers are not given a model-specific parameter', async () => {
    await llmChat(messages, 'other-model')
    assert.equal(requests.at(-1)?.reasoning_effort, undefined)
    assert.equal(requests.at(-1)?.model, 'other-model')
  })
})
