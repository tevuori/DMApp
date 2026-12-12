import { describe, expect, it } from 'vitest'
import { buildOnlinePreflightItems, summarizePreflight, type OnlinePreflightInput } from './preflight'

const base: OnlinePreflightInput = {
  timerRunning: true,
  timerHasTime: true,
  llmReady: true,
  micDevice: 'auto',
  sysDevice: 'auto',
  autoStartWithSession: true,
  continuousEnabled: true,
  assistantStatus: {
    state: 'ready',
    sources: { mic: 'up', sys: 'up' },
    startedAt: null
  },
  continuous: {
    running: true,
    enabled: true,
    reason: '',
    ticks: 3,
    budgetUsed: 100,
    budgetCap: 1000,
    lastTickAt: null,
    memoryChars: 0,
    memorySummary: ''
  },
  pcCount: 4,
  pcDownCount: 0,
  dr: { configured: false, apiAvailable: false }
}

describe('online preflight checklist', () => {
  it('marks a healthy online setup mostly ok while keeping echo as manual warning', () => {
    const items = buildOnlinePreflightItems(base)
    expect(items.find((i) => i.id === 'sys')?.level).toBe('ok')
    expect(items.find((i) => i.id === 'echo')?.level).toBe('warn')
    expect(summarizePreflight(items).bad).toBe(0)
  })

  it('treats sysDevice=off as a critical Discord player-voice problem with a preset fix', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      sysDevice: 'off',
      assistantStatus: { state: 'off', sources: { mic: 'off', sys: 'off' }, startedAt: null }
    })
    const sys = items.find((i) => i.id === 'sys')
    expect(sys?.level).toBe('bad')
    expect(sys?.detail).toContain('hlasy hráčů')
    expect(sys?.action).toBe('preset')
  })

  it('surfaces missing continuous mode, timer and LLM with Czech remediation', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      timerRunning: false,
      continuousEnabled: false,
      continuous: null,
      llmReady: false
    })
    expect(items.find((i) => i.id === 'timer')?.action).toBe('timer')
    expect(items.find((i) => i.id === 'continuous')?.action).toBe('preset')
    expect(items.find((i) => i.id === 'llm')?.level).toBe('bad')
  })

  it('distinguishes a paused timer from a session that never started', () => {
    const items = buildOnlinePreflightItems({ ...base, timerRunning: false, timerHasTime: true })
    expect(items.find((i) => i.id === 'timer')?.status).toBe('pozastavený')
    expect(items.find((i) => i.id === 'timer')?.actionLabel).toBe('Pokračovat')
  })

  it('does not call configured capture healthy while a live session is not capturing it', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      assistantStatus: { state: 'off', sources: { mic: 'off', sys: 'off' }, startedAt: null }
    })
    expect(items.find((i) => i.id === 'mic')?.level).toBe('warn')
    expect(items.find((i) => i.id === 'sys')?.level).toBe('bad')
    expect(items.find((i) => i.id === 'sys')?.detail).toContain('hlasy hráčů')
  })

  it('keeps configured-but-inactive capture informational before the session starts', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      timerRunning: false,
      timerHasTime: false,
      assistantStatus: { state: 'off', sources: { mic: 'off', sys: 'off' }, startedAt: null }
    })
    expect(items.find((i) => i.id === 'mic')?.level).toBe('info')
    expect(items.find((i) => i.id === 'sys')?.level).toBe('info')
  })

  it('gracefully reports a missing DR renderer API as a non-blocking integration problem', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      dr: { configured: true, apiAvailable: false }
    })
    const dr = items.find((i) => i.id === 'dr')
    expect(dr?.level).toBe('info')
    expect(dr?.detail).toContain('není dostupné')
  })

  it('warns when DR REST works but the socket channel needed by ping/share is down', () => {
    const items = buildOnlinePreflightItems({
      ...base,
      dr: { configured: true, apiAvailable: true, reachable: true, socketOk: false, detail: '10 map · socket chybí' }
    })
    const dr = items.find((i) => i.id === 'dr')
    expect(dr?.level).toBe('warn')
    expect(dr?.status).toContain('socket')
  })
})
