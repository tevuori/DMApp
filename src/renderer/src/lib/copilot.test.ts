import { describe, it, expect, vi, afterEach } from 'vitest'
import { cardDraft, completeCopilotSentence, extractDamageFact, extractRuleSentence, isDamageFactQuery, mechanicalClaims, parseCard, transcriptLabel, unsupportedMechanicalClaims } from '../../../shared/copilot'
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
    expect(parseCard('První fakt. Druhý fakt.', [source], 'item')?.content).toBe('První fakt.')
    expect(parseCard('První fakt. Druhý fakt.', [source], 'item', '', true)?.content).toBe('První fakt. Druhý fakt.')
    expect(parseCard('Navrhni nenásilnou stopu ke staré věži.', [], 'hook', 'Navrhni hook')?.evidence).toBe('idea')
    expect(parseCard('Mirek: je opatrný a skrývá strach.', [source], 'npc', 'Jak se může jmenovat hostinský? Vytvoř krátkou osobnost.')?.evidence).toBe('idea')
    expect(parseCard('Zkus otevřít truhlu klíčem, který Mirek tajně má.', [source], 'now', 'Hráči se zasekli u truhly. Dej jednu krátkou radu.')?.evidence).toBe('idea')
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
    const distributed = 'Hostinský Mirek je bývalý hraničář. Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.'
    expect(extractRuleSentence(distributed, 'navazujici mirkuv slib starou vez')).toBe('Ztratil mapu staré věže a nechce, aby hráči věděli o jeho strachu ze sklepa. Družina mu slíbila pomoci.')
    const cellar = 'Ve sklepě je prsten s liškou a zavřená truhla. Prsten je rodinná památka, nemá známé magické schopnosti.'
    expect(extractRuleSentence(cellar, 'hraci zasekli zavrene truhly sklepe radu')).toBe('Ve sklepě je prsten s liškou a zavřená truhla.')
  })
  it('extracts spell and weapon damage facts without inventing numbers', () => {
    const fireball = 'A bright streak flashes from you. Each creature in a 20-foot-radius Sphere centered on that point makes a Dexterity saving throw, taking 8d6 Fire damage on a failed save or half as much damage on a successful one. Flammable objects start burning.\nUsing a Higher-Level Spell Slot. The damage increases by 1d6 for each spell slot level above 3.'
    const fire = extractDamageFact(fireball, 'kolik dmg dává fireball', 'Spells › Fireball')
    expect(isDamageFactQuery('kolik dmg dává fireball')).toBe(true)
    expect(fire?.answer).toBe('Fireball: 8d6 ohnivého poškození při neúspěšném ZH, polovina při úspěchu; vyšší slot +1d6.')
    const row = '| Longsword | 1d8 Slashing | Versatile (1d10) | Sap | 3 lb. | 15 GP |'
    expect(extractDamageFact(row, 'kolik dmg bere longsword', 'Equipment › Weapons')?.answer).toBe('Longsword: 1d8 sečného poškození jednoručně, 1d10 sečného poškození obouručně.')
    expect(extractDamageFact('- Fireball použít jen když je zahnaný do kouta.', 'kolik dmg dává fireball', 'Taktika')).toBeNull()
  })
  it('detects invented dice and numeric damage claims', () => {
    expect(mechanicalClaims('Fireball způsobí 12 bodů škody (1d6 + 10).')).toEqual(['12 bodů škody', '1d6 + 10'])
    expect(unsupportedMechanicalClaims('Fireball způsobí 12 bodů škody (1d6 + 10).', ['Fireball deals 8d6 Fire damage.'])).toHaveLength(2)
    expect(unsupportedMechanicalClaims('Fireball: 8d6 Fire damage; vyšší slot +1d6.', ['taking 8d6 Fire damage; damage increases by 1d6'])).toHaveLength(0)
  })
  it('salvages a bounded sentence instead of dropping a nearly complete answer', () => {
    expect(completeCopilotSentence('Hostinský Mirek se usměje a ukáže na základnu věže: „Zkoušel jsem to s prvním prstenem a pak ještě jednou znovu')).toBe('Hostinský Mirek se usměje a ukáže na základnu věže.')
    expect(completeCopilotSentence('Mirek zaváhá a')).toBe('Mirek zaváhá.')
    expect(completeCopilotSentence('Hotová věta.')).toBe('Hotová věta.')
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
