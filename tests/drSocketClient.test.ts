import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DrSocketClient } from '../src/main/drSocketClient.js'

interface MockSio {
  server: Server
  baseUrl: string
  posts: string[]
  close: () => Promise<void>
}

function eventPacket(event: string, data: Record<string, unknown>): string {
  return '42' + JSON.stringify([event, data])
}

async function startMockSocketIo(): Promise<MockSio> {
  const posts: string[] = []
  const queued: string[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.endsWith('/api/socket.io/')) {
      res.statusCode = 404
      res.end()
      return
    }
    if (req.method === 'GET') {
      if (!url.searchParams.get('sid')) {
        res.end('0' + JSON.stringify({ sid: 'mock-sid', pingInterval: 1000, pingTimeout: 2000 }))
        return
      }
      res.end(queued.shift() ?? '')
      return
    }
    if (req.method === 'POST') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (part) => {
        body += part
      })
      req.on('end', () => {
        posts.push(body)
        if (body.startsWith('42["authenticate"')) {
          queued.push(eventPacket('authenticated', {}))
        } else if (body.startsWith('42["@graphql/execute"')) {
          const payload = JSON.parse(body.slice(2)) as [string, { id: number }]
          queued.push(
            eventPacket('@graphql/result', { id: payload[1].id, data: { partial: true }, isFinal: false }),
            eventPacket('@graphql/result', { id: payload[1].id, data: { ok: true }, isFinal: true })
          )
        }
        res.end('ok')
      })
      return
    }
    res.statusCode = 405
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    posts,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
  }
}

test('socket.io polling client authenticates, executes final GraphQL result and closes cleanly', async () => {
  const mock = await startMockSocketIo()
  try {
    const client = new DrSocketClient(mock.baseUrl, 'secret', 2500)
    await client.connect()
    const result = await client.graphql('query { ok }')
    assert.deepEqual(result.data, { ok: true })
    await client.close()

    assert.equal(mock.posts[0], '40')
    assert.match(mock.posts[1], /^42\["authenticate",\{"password":"secret","desiredRole":"admin"\}\]$/)
    assert.ok(mock.posts.some((body) => body.includes('"@graphql/execute"')))
    assert.equal(mock.posts.at(-1), '41')
  } finally {
    await mock.close()
  }
})
