import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  drApplyFogRectangle,
  drGetStatus,
  drListMaps,
  drMoveToken,
  drPingToken,
  drSendLiveFog,
  drSetActiveMap,
  drSetUniformFog,
  drUpdateToken,
  drUploadAndShareImage
} from '../src/main/drLive.js'
import { decodeRgbaPng, encodeRgbaPng } from '../src/main/drPng.js'
import { DR_USER_AGENT } from '../src/main/drHttp.js'

interface UploadedFile {
  filename: string
  data: Buffer
  title?: string
}

function eventPacket(event: string, data: Record<string, unknown>): string {
  return '42' + JSON.stringify([event, data])
}

function multipartFile(body: Buffer, contentType: string): UploadedFile {
  const boundary = contentType.match(/boundary=([^;]+)/)?.[1]
  assert.ok(boundary, 'multipart boundary')
  const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'))
  assert.notEqual(headerEnd, -1)
  const header = body.subarray(0, headerEnd).toString('latin1')
  const filename = header.match(/filename="([^"]*)"/)?.[1] ?? 'upload.bin'
  const end = body.indexOf(Buffer.from(`\r\n--${boundary}`), headerEnd + 4)
  assert.notEqual(end, -1)
  return { filename, data: Buffer.from(body.subarray(headerEnd + 4, end)) }
}

class MockDrServer {
  server: Server
  baseUrl = ''
  currentMapId: string | null = null
  fogProgress: Buffer | null = null
  fogLive: Buffer | null = null
  images: UploadedFile[] = []
  graphqlOperations: string[] = []
  socketPosts: string[] = []
  patchBodies: Record<string, unknown>[] = []
  requestsWithoutExpectedUserAgent: string[] = []
  private queuedSocketPackets: string[] = []

  readonly mapImage = encodeRgbaPng(40, 30, Buffer.alloc(40 * 30 * 4))
  readonly map: Record<string, unknown> = {
    id: 'm1',
    title: 'C4 — 02 Předzdí Herenovy říše',
    mapPath: 'map.png',
    fogProgressPath: null,
    fogLivePath: null,
    grid: { color: '#fff', offsetX: 0, offsetY: 0, columnWidth: 10, columnHeight: 10 },
    showGrid: true,
    showGridToPlayers: false,
    tokens: [
      {
        id: 't1',
        x: 15,
        y: 15,
        radius: 5,
        rotation: 0,
        color: '#888888',
        label: 'Strážný',
        isVisibleForPlayers: true,
        isMovableByPlayers: false,
        isLocked: false,
        reference: null,
        tokenImageId: null
      }
    ]
  }

  constructor() {
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((err) => {
        res.statusCode = 500
        res.end(String(err))
      })
    })
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => this.server.close((err) => (err ? reject(err) : resolve())))
  }

  private json(res: import('node:http').ServerResponse, status: number, payload: unknown): void {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(payload))
  }

  private async body(req: import('node:http').IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    return Buffer.concat(chunks)
  }

  private graphQlResult(id: number, operation: string): void {
    let data: Record<string, unknown>
    if (operation.includes('usersCount')) data = { users: { edges: [{ node: { id: 'u1', name: 'Hráč' } }] }, usersCount: 1 }
    else if (operation.includes('logIn')) data = { logIn: { user: { id: 'dmapp-live-cockpit', name: 'DM cockpit' } } }
    else if (operation.includes('shareImage')) data = { shareImage: null }
    else if (operation.includes('splashShareImage')) data = { splashShareImage: null }
    else if (operation.includes('mapPing')) data = { mapPing: null }
    else data = {}
    this.queuedSocketPackets.push(eventPacket('@graphql/result', { id, data, isFinal: true }))
  }

  private async handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    if (req.headers['user-agent'] !== DR_USER_AGENT) {
      this.requestsWithoutExpectedUserAgent.push(`${req.method} ${path}: ${String(req.headers['user-agent'])}`)
    }

    if (path.endsWith('/api/socket.io/')) {
      if (req.method === 'GET') {
        if (!url.searchParams.get('sid')) {
          res.end('0' + JSON.stringify({ sid: 'mock-sid', pingInterval: 1000, pingTimeout: 2000 }))
          return
        }
        res.end(this.queuedSocketPackets.shift() ?? '')
        return
      }
      if (req.method === 'POST') {
        const text = (await this.body(req)).toString('utf8')
        this.socketPosts.push(text)
        if (text.startsWith('42["authenticate"')) {
          this.queuedSocketPackets.push(eventPacket('authenticated', {}))
        } else if (text.startsWith('42["@graphql/execute"')) {
          const payload = JSON.parse(text.slice(2)) as [string, { id: number; operation: string }]
          this.graphqlOperations.push(payload[1].operation)
          this.graphQlResult(payload[1].id, payload[1].operation)
        }
        res.end('ok')
        return
      }
    }

    const authorized = req.headers.authorization === 'Bearer integration-secret'
    if (path === '/api/auth') {
      this.json(res, 200, { data: { role: authorized ? 'DM' : null } })
      return
    }
    if (!authorized) {
      this.json(res, 401, { data: null, error: { message: 'Unauthenticated Access' } })
      return
    }

    if (path === '/api/map' && req.method === 'GET') {
      this.json(res, 200, { data: { currentMapId: this.currentMapId, maps: [this.map] } })
      return
    }
    if (path === '/api/active-map') {
      if (req.method === 'GET') {
        this.json(res, 200, { data: { activeMap: this.currentMapId ? this.map : null } })
        return
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await this.body(req)).toString('utf8')) as { mapId: string | null }
        this.currentMapId = body.mapId
        this.json(res, 200, { data: { activeMapId: body.mapId } })
        return
      }
    }
    if (path === '/api/map/m1' && req.method === 'GET') {
      this.json(res, 200, { data: this.map })
      return
    }
    if (path === '/api/map/m1/map' && req.method === 'GET') {
      res.setHeader('content-type', 'image/png')
      res.end(this.mapImage)
      return
    }
    if ((path === '/api/map/m1/fog' || path === '/api/map/m1/fog-live') && req.method === 'GET') {
      const fog = path.endsWith('fog-live') ? this.fogLive : this.fogProgress
      if (!fog) {
        this.json(res, 404, { data: null, error: { message: 'no fog' } })
        return
      }
      res.setHeader('content-type', 'image/png')
      res.end(fog)
      return
    }
    if ((path === '/api/map/m1/fog' || path === '/api/map/m1/send') && req.method === 'POST') {
      const upload = multipartFile(await this.body(req), String(req.headers['content-type']))
      if (path.endsWith('/fog')) {
        this.fogProgress = upload.data
        this.map.fogProgressPath = 'fog.progress.png'
      } else {
        this.fogLive = upload.data
        this.map.fogLivePath = 'fog.live.png'
        this.currentMapId = 'm1'
      }
      this.json(res, 200, { data: this.map })
      return
    }
    if (path === '/api/map/m1/token/t1' && req.method === 'PATCH') {
      const patch = JSON.parse((await this.body(req)).toString('utf8')) as Record<string, unknown>
      this.patchBodies.push(patch)
      const tokens = this.map.tokens as Record<string, unknown>[]
      Object.assign(tokens[0], patch)
      this.json(res, 200, { data: { map: this.map } })
      return
    }
    if (path === '/api/images' && req.method === 'POST') {
      const upload = multipartFile(await this.body(req), String(req.headers['content-type']))
      this.images.push({ ...upload, title: upload.filename })
      this.json(res, 200, {
        data: {
          item: { id: `img${this.images.length}`, title: upload.filename, path: `files/img${this.images.length}.png`, createdAt: 1 }
        }
      })
      return
    }
    if (path === '/api/images/img1' && req.method === 'PATCH') {
      const patch = JSON.parse((await this.body(req)).toString('utf8')) as { title?: string }
      if (patch.title) this.images[0].title = patch.title
      this.json(res, 200, { data: { image: { id: 'img1', title: this.images[0].title, path: 'files/img1.png', createdAt: 1 } } })
      return
    }

    this.json(res, 404, { data: null, error: { message: `unhandled ${req.method} ${path}` } })
  }
}

test('DR live client integration: status/maps/tokens/fog/upload-share against a protocol mock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dmapp-dr-live-test-'))
  const mock = new MockDrServer()
  await mock.listen()
  try {
    const workspace = join(root, 'workspace')
    mkdirSync(join(workspace, 'c4', 'maps'), { recursive: true })
    const passwordFile = join(root, 'dmpass.txt')
    writeFileSync(passwordFile, 'integration-secret\n')
    writeFileSync(
      join(root, 'settings.json'),
      JSON.stringify({ workspaceRoot: workspace, dungeonRevealer: { baseUrl: mock.baseUrl, passwordFile } })
    )
    process.env.DMAPP_TEST_USERDATA = root

    const status = await drGetStatus()
    assert.equal(status.ok, true)
    assert.equal(status.socketOk, true)
    assert.equal(status.usersCount, 1)

    const maps = await drListMaps()
    assert.equal(maps[0]?.id, 'm1')
    assert.equal(maps[0]?.tokenCount, 1)

    await drSetActiveMap('m1')
    assert.equal(mock.currentMapId, 'm1')
    await drSetActiveMap(null)
    assert.equal(mock.currentMapId, null)

    const moved = await drMoveToken('m1', 't1', 1, 0, 'grid')
    assert.equal(moved.tokens[0].x, 25)
    const renamed = await drUpdateToken('m1', 't1', { label: 'Nový popisek', isVisibleForPlayers: false })
    assert.equal(renamed.tokens[0].label, 'Nový popisek')
    assert.equal(renamed.tokens[0].isVisibleForPlayers, false)
    assert.equal(await drPingToken('m1', 't1'), true)
    assert.ok(mock.graphqlOperations.some((operation) => operation.includes('mapPing')))

    await drSetUniformFog('m1', 'shroud')
    assert.ok(mock.fogProgress)
    const shrouded = decodeRgbaPng(mock.fogProgress!)
    assert.equal(shrouded.width, 40)
    assert.equal(shrouded.height, 30)
    assert.equal(shrouded.data[3], 255)

    await drApplyFogRectangle('m1', { x: 0, y: 0, width: 1, height: 1, units: 'grid' }, 'reveal')
    const edited = decodeRgbaPng(mock.fogProgress!)
    assert.equal(edited.data[(5 * 40 + 5) * 4 + 3], 0)
    assert.equal(edited.data[(5 * 40 + 15) * 4 + 3], 255)

    await drSendLiveFog('m1')
    assert.ok(mock.fogLive)
    assert.equal(mock.currentMapId, 'm1')
    assert.equal(mock.fogLive!.equals(mock.fogProgress!), true)

    const handout = encodeRgbaPng(2, 1, Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]))
    writeFileSync(join(workspace, 'c4', 'maps', 'handout.png'), handout)
    const shared = await drUploadAndShareImage({ path: 'c4/maps/handout.png', mode: 'both', title: 'Handout pro hráče' })
    assert.equal(shared.imageId, 'img1')
    assert.deepEqual(shared.shared, ['chat', 'splash'])
    assert.equal(mock.images[0].title, 'Handout pro hráče')
    assert.equal(mock.images[0].data.equals(handout), true)
    assert.ok(mock.graphqlOperations.some((operation) => operation.includes('logIn')))
    assert.ok(mock.graphqlOperations.some((operation) => operation.includes('shareImage')))
    assert.ok(mock.graphqlOperations.some((operation) => operation.includes('splashShareImage')))
    assert.deepEqual(mock.requestsWithoutExpectedUserAgent, [])
  } finally {
    await mock.close()
    rmSync(root, { recursive: true, force: true })
    delete process.env.DMAPP_TEST_USERDATA
  }
})
