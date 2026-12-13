import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { basename } from 'path'
import { getSettings } from './settings'
import { drFetch } from './drHttp'

export interface DrTokenSpec {
  x: number
  y: number
  label: string
  color?: string
  radius?: number
  visible?: boolean
  movable?: boolean
  imageTitle?: string
}

interface PacketEvent { event: string; data: Record<string, unknown> }

function sha256(data: Buffer): string { return createHash('sha256').update(data).digest('hex') }

function readPassword(): string {
  const file = getSettings().dungeonRevealer.passwordFile
  const lines = readFileSync(file, 'utf-8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const candidates = lines.filter((x) => x.length >= 12 && !x.includes('/') && x.split(/\s+/).length === 1)
  candidates.sort((a, b) => b.length - a.length)
  if (!candidates.length) throw new Error(`V ${file} není kandidát na DM heslo`)
  return candidates[0]
}

class DrClient {
  private sid = ''
  private sidUrl = ''
  private op = 100
  constructor(private baseUrl: string, private password: string) {}

  private async postPacket(body: string): Promise<void> {
    const res = await drFetch(this.sidUrl, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } })
    if (!res.ok) throw new Error(`socket.io POST HTTP ${res.status}`)
  }

  private async poll(): Promise<PacketEvent[]> {
    const out: PacketEvent[] = []
    try {
      const res = await drFetch(this.sidUrl)
      if (!res.ok) return out
      for (const packet of (await res.text()).split('\x1e')) {
        if (!packet) continue
        if (packet[0] === '2') { await this.postPacket('3').catch(() => undefined); continue }
        if (packet.startsWith('42')) {
          const arr = JSON.parse(packet.slice(2)) as [string, Record<string, unknown>?]
          out.push({ event: arr[0], data: arr[1] ?? {} })
        }
      }
    } catch { /* polling is retry-based */ }
    return out
  }

  async connect(): Promise<void> {
    const sio = `${this.baseUrl}/api/socket.io/?EIO=4&transport=polling`
    const res = await drFetch(sio)
    if (!res.ok) throw new Error(`Dungeon Revealer socket HTTP ${res.status}`)
    const body = await res.text()
    this.sid = JSON.parse(body.slice(body.indexOf('{'))).sid
    this.sidUrl = `${sio}&sid=${this.sid}`
    await this.postPacket('40')
    await this.postPacket('42' + JSON.stringify(['authenticate', { password: this.password, desiredRole: 'admin' }]))
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      for (const evt of await this.poll()) {
        if (evt.event === 'authenticated') return
        if (evt.event === 'authentication_error') throw new Error('Špatné DM heslo')
      }
    }
    throw new Error('Timeout autentizace Dungeon Revealeru')
  }

  async close(): Promise<void> { if (this.sid) await this.postPacket('41').catch(() => undefined) }

  async graphql(operation: string, variables: Record<string, unknown> = {}, timeoutMs = 15000): Promise<Record<string, unknown>> {
    this.op += 1
    const id = this.op
    await this.postPacket('42' + JSON.stringify(['@graphql/execute', { id, operation, variables }]))
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      for (const evt of await this.poll()) {
        if (evt.event === '@graphql/result' && Number(evt.data.id) === id) {
          if (evt.data.errors) throw new Error(`GraphQL: ${JSON.stringify(evt.data.errors).slice(0, 800)}`)
          return evt.data
        }
      }
    }
    throw new Error('GraphQL timeout')
  }

  headers(): Record<string, string> { return { Authorization: `Bearer ${this.password}` } }

  async listMaps(): Promise<Record<string, unknown>[]> {
    const res = await drFetch(`${this.baseUrl}/api/map`, { headers: this.headers() })
    if (!res.ok) throw new Error(`DR /api/map HTTP ${res.status}`)
    return ((await res.json()) as { data: { maps: Record<string, unknown>[] } }).data.maps
  }
  async getMap(id: string): Promise<Record<string, unknown>> {
    const res = await drFetch(`${this.baseUrl}/api/map/${id}`, { headers: this.headers() })
    if (!res.ok) throw new Error(`DR get map HTTP ${res.status}`)
    return ((await res.json()) as { data: Record<string, unknown> }).data
  }
  async patchMap(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await drFetch(`${this.baseUrl}/api/map/${id}`, { method: 'PATCH', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    if (!res.ok) throw new Error(`DR patch map HTTP ${res.status}`)
  }
  async putUpload(url: string, data: Buffer): Promise<void> {
    const full = url.startsWith('/') ? this.baseUrl + url : url
    const res = await drFetch(full, { method: 'PUT', body: new Uint8Array(data), headers: { 'Content-Type': 'image/png' } })
    if (!res.ok) throw new Error(`DR upload HTTP ${res.status}`)
  }
  async replaceMapImage(mapId: string, data: Buffer): Promise<void> {
    const fd = new FormData()
    fd.set('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), 'map.png')
    const res = await drFetch(`${this.baseUrl}/api/map/${mapId}/map`, { method: 'POST', headers: this.headers(), body: fd })
    if (!res.ok) throw new Error(`DR map image upload HTTP ${res.status}`)
  }
}

async function uploadTokenImage(client: DrClient, path: string, title: string): Promise<string> {
  const data = readFileSync(path)
  const hash = sha256(data)
  const reqQ = 'mutation($input: RequestTokenImageUploadInput!) { requestTokenImageUpload(input: $input) { __typename ... on RequestTokenImageUploadUrl { uploadUrl } ... on RequestTokenImageUploadDuplicate { tokenImage { id title } } } }'
  const req = ((await client.graphql(reqQ, { input: { sha256: hash, extension: 'png' } })).data as Record<string, unknown>).requestTokenImageUpload as Record<string, unknown>
  if (req.__typename === 'RequestTokenImageUploadDuplicate') return String((req.tokenImage as Record<string, unknown>).id)
  if (req.__typename !== 'RequestTokenImageUploadUrl') throw new Error('Neočekávaný token upload result')
  await client.putUpload(String(req.uploadUrl), data)
  const createQ = 'mutation($input: TokenImageCreateInput!) { tokenImageCreate(input: $input) { __typename ... on TokenImageCreateSuccess { createdTokenImage { id title } } ... on TokenImageCreateError { reason } } }'
  const created = ((await client.graphql(createQ, { input: { title, sha256: hash } })).data as Record<string, unknown>).tokenImageCreate as Record<string, unknown>
  if (created.__typename !== 'TokenImageCreateSuccess') throw new Error(`tokenImageCreate: ${JSON.stringify(created).slice(0, 500)}`)
  return String((created.createdTokenImage as Record<string, unknown>).id)
}

async function tokenImageIds(client: DrClient): Promise<Map<string, string>> {
  const q = 'query { tokenImages(first: 100) { edges { node { id title } } } }'
  const data = ((await client.graphql(q)).data as Record<string, unknown>).tokenImages as { edges: { node: { id: string; title: string } }[] }
  return new Map(data.edges.map((e) => [e.node.title, e.node.id]))
}

function tokenPayload(t: DrTokenSpec, images: Map<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    x: Number(t.x), y: Number(t.y), radius: Number(t.radius ?? 32), color: t.color ?? '#888888',
    label: t.label, isVisibleForPlayers: t.visible !== false, isMovableByPlayers: t.movable === true,
    isLocked: false, rotation: 0
  }
  if (t.imageTitle && images.has(t.imageTitle)) out.tokenImageId = images.get(t.imageTitle)
  return out
}

/** Upload/update a map image and optionally replace its tokens. */
export async function exportMapToDungeonRevealer(options: {
  imagePath: string
  title: string
  grid?: boolean
  tokens?: DrTokenSpec[]
  tokenImagePath?: string
  tokenImageTitle?: string
}): Promise<{ mapId: string; action: 'created' | 'updated'; tokens: number }> {
  const settings = getSettings().dungeonRevealer
  const client = new DrClient(settings.baseUrl.replace(/\/$/, ''), readPassword())
  await client.connect()
  try {
    if (options.tokenImagePath) {
      await uploadTokenImage(client, options.tokenImagePath, options.tokenImageTitle || basename(options.tokenImagePath, '.png'))
    }
    const data = readFileSync(options.imagePath)
    const maps = await client.listMaps()
    const existing = maps.find((m) => m.title === options.title)
    let mapId: string
    let action: 'created' | 'updated'
    if (existing) {
      mapId = String(existing.id)
      await client.replaceMapImage(mapId, data)
      action = 'updated'
    } else {
      const hash = sha256(data)
      const reqQ = 'mutation($input: MapImageRequestUploadInput!) { mapImageRequestUpload(input: $input) { id uploadUrl } }'
      const req = ((await client.graphql(reqQ, { input: { sha256: hash, extension: 'png' } })).data as Record<string, unknown>).mapImageRequestUpload as Record<string, unknown>
      await client.putUpload(String(req.uploadUrl), data)
      const createQ = 'mutation($input: MapCreateInput!) { mapCreate(input: $input) { __typename ... on MapCreateSuccess { createdMap { id } } ... on MapCreateError { reason } } }'
      const created = ((await client.graphql(createQ, { input: { title: options.title, mapImageUploadId: req.id } })).data as Record<string, unknown>).mapCreate as Record<string, unknown>
      if (created.__typename !== 'MapCreateSuccess') throw new Error(`mapCreate: ${JSON.stringify(created).slice(0, 500)}`)
      mapId = String((created.createdMap as Record<string, unknown>).id)
      action = 'created'
    }
    await client.patchMap(mapId, options.grid === false
      ? { showGrid: false, showGridToPlayers: false }
      : { grid: { color: '#ffffff', offsetX: 0, offsetY: 0, columnWidth: 64, columnHeight: 64 }, showGrid: true, showGridToPlayers: false })
    if (options.tokens) await setDungeonRevealerTokens(client, mapId, options.tokens, 'replace')
    return { mapId, action, tokens: options.tokens?.length ?? 0 }
  } finally { await client.close() }
}

/** Replace or append tokens on a Dungeon Revealer map. */
export async function updateDungeonRevealerTokens(options: {
  mapTitle: string
  tokens: DrTokenSpec[]
  mode?: 'replace' | 'append'
}): Promise<{ mapId: string; tokens: number }> {
  const settings = getSettings().dungeonRevealer
  const client = new DrClient(settings.baseUrl.replace(/\/$/, ''), readPassword())
  await client.connect()
  try {
    const map = (await client.listMaps()).find((m) => m.title === options.mapTitle)
    if (!map) throw new Error(`Mapa "${options.mapTitle}" v Dungeon Revealeru neexistuje`)
    const id = String(map.id)
    await setDungeonRevealerTokens(client, id, options.tokens, options.mode ?? 'replace')
    return { mapId: id, tokens: options.tokens.length }
  } finally { await client.close() }
}

async function setDungeonRevealerTokens(client: DrClient, mapId: string, specs: DrTokenSpec[], mode: 'replace' | 'append'): Promise<void> {
  if (mode === 'replace') {
    const current = await client.getMap(mapId)
    const oldIds = ((current.tokens as { id: string }[] | undefined) ?? []).map((t) => t.id)
    if (oldIds.length) {
      await client.graphql('mutation($input: MapTokenRemoveManyInput!) { mapTokenRemoveMany(input: $input) }', { input: { mapId, tokenIds: oldIds } })
    }
  }
  if (!specs.length) return
  const images = await tokenImageIds(client)
  await client.graphql('mutation($input: MapTokenAddManyInput!) { mapTokenAddMany(input: $input) }', {
    input: { mapId, tokens: specs.map((t) => tokenPayload(t, images)) }
  })
}
