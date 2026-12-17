import { describe, it, expect, vi, afterEach } from 'vitest'
import { cardDraft, extractRuleSentence, parseCard, transcriptLabel } from '../../../shared/copilot'
import { CopilotScheduler } from '../../../main/assistant/scheduler'
import { streamCompletion } from '../../../main/assistant/transport'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
describe('copilot card validation', () => {
  it('decodes useful text before the card finishes', () => {
    expect(cardDraft('{"c":"Mirek couvne')).toBe('Mirek couvne')
    expect(cardDraft('{"content":"Pou\\u017eij kryt\\u00ed a vyzvi Mirka","category":"now"}')).toBe('Použij krytí a vyzvi Mirka')
    expect(cardDraft('{"k":"now"}')).toBe('')
    expect(parseCard('{"c":"Krátká rada","k":"npc","e":"idea","s":[]}', [])?.content).toBe('Krátká rada')
    expect(cardDraft('Mirek zatají strach a')).toBe('Mirek zatají strach a')
  })
  it('accepts one plain Czech sentence and infers citations conservatively', () => {
    const source = { id: 'S1', file: 'scene.md', text: 'Prsten s liškou je rodinná památka bez známé magie.' }
    const card = parseCard('Prsten s liškou je rodinná památka bez známé magie. Druhá věta navíc.', [source], 'item', 'Co víme o prstenu?')
    expect(card?.content).toBe('Prsten s liškou je rodinná památka bez známé magie.')
    expect(card?.category).toBe('item')
    expect(card?.evidence).toBe('source')
    expect(card?.sources.map(s => s.id)).toEqual(['S1'])
    expect(parseCard('MLČ', [source], 'now')).toBeNull()
    expect(parseCard('Mirek řekne: „Nechci tam jít.“', [source], 'npc')?.content).toBe('Mirek řekne: „Nechci tam jít.“')
    expect(parseCard('Navrhni nenásilnou stopu ke staré věži.', [], 'hook', 'Navrhni hook')?.evidence).toBe('idea')
    const rule = { id: 'S2', file: 'rules.md', text: 'Při dobrovolném opuštění dosahu nepřítele může nepřítel použít reakci na příležitostný útok. Akce Disengage tomu brání.', ruleLike: true }
    expect(parseCard('Při dobrovolném opuštění dosahu nepřítele může nepřítel použít reakci na příležitostný útok.', [rule], 'combat', 'Dej bojovou inspiraci nebo pravidlovou pomoc')?.evidence).toBe('source')
  })
  it('never treats invented citations as evidence', () => {
    const card = parseCard('{"category":"rules","evidence":"source","sources":["fake"],"content":"Pravidlo"}', [])
    expect(card?.evidence).toBe('uncertain')
    expect(card?.sources).toEqual([])
    expect(parseCard('{broken', [])).toBeNull()
  })
  it('extracts the matching bounded rule sentence instead of trusting model paraphrase', () => {
    const source = 'Neužitá věta o boji. Pokud sesíláš jiné kouzlo vyžadující koncentraci, tvoje koncentrace na předchozí kouzlo končí. Další poznámka.'
    expect(extractRuleSentence(source, 'Můžu držet koncentraci na dvou kouzlech?')).toBe('Pokud sesíláš jiné kouzlo vyžadující koncentraci, tvoje koncentrace na předchozí kouzlo končí.')
    expect(extractRuleSentence('Krátký nesouvisející text.', 'opportunity attack')).toBeNull()
  })
  it('does not invent speakers at a shared microphone', () => {
    expect(transcriptLabel('mic', 'table')).not.toContain('DM')
    expect(transcriptLabel('mic', 'online')).toBe('DM')
  })
})
describe('event scheduler', () => {
  it('bounds debounce under sustained chatter', async () => {
    vi.useFakeTimers()
    const work = vi.fn(async () => {})
    const scheduler = new CopilotScheduler(work, vi.fn())
    for (let i = 0; i < 6; i++) { scheduler.enqueue(); await vi.advanceTimersByTimeAsync(300) }
    expect(work).toHaveBeenCalledTimes(1)
    scheduler.dispose()
  })
  it('coalesces in-flight work and cancels on disposal', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    let resolve!: () => void
    const work = vi.fn((s: AbortSignal) => { signal = s; return new Promise<void>(r => { resolve = r }) })
    const scheduler = new CopilotScheduler(work, vi.fn())
    scheduler.enqueue(true)
    await vi.advanceTimersByTimeAsync(1)
    scheduler.enqueue(); scheduler.enqueue()
    expect(work).toHaveBeenCalledTimes(1)
    scheduler.dispose()
    expect(signal?.aborted).toBe(true)
    resolve()
    await vi.advanceTimersByTimeAsync(5000)
    expect(work).toHaveBeenCalledTimes(1)
  })
  it('retries failures only twice', async () => {
    vi.useFakeTimers()
    const work = vi.fn(async () => { throw new Error('offline') })
    const error = vi.fn()
    const scheduler = new CopilotScheduler(work, error)
    scheduler.enqueue(true)
    await vi.advanceTimersByTimeAsync(30000)
    expect(work).toHaveBeenCalledTimes(3)
    scheduler.dispose()
  })
})
describe('stream transport', () => {
  it('decodes split UTF-8 and SSE, including usage and final event', async () => {
    const bytes = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Příšera"}}]}\n\ndata: {"usage":{"prompt_tokens":12,"completion_tokens":3},"choices":[]}\n\ndata: [DONE]\n\n')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close() } }))))
    const tokens: string[] = []
    const result = await streamCompletion([{ role: 'user', content: 'test' }], { baseUrl: 'http://localhost/v1', apiKey: '', model: 'local', onToken: s => tokens.push(s) })
    expect(tokens.join('')).toBe('Příšera')
    expect(result.promptTokens).toBe(12)
    expect(result.estimatedUsage).toBe(false)
  })
  it('rejects interrupted streams without retrying', async () => {
    const fetcher = vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"část"}}]}\n\n'))
    vi.stubGlobal('fetch', fetcher)
    await expect(streamCompletion([], { baseUrl: 'http://localhost/v1', apiKey: '', model: 'local', onToken: () => {} })).rejects.toThrow('před dokončením')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
