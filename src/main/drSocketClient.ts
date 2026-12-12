/** Minimal, dependency-free socket.io/EIO=4 polling client for DR's GraphQL tunnel. */
import { drFetch } from './drHttp'

export class DrSocketError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DrSocketError'
  }
}

interface PacketEvent {
  event: string
  data: Record<string, unknown>
}

class FetchTimeoutError extends Error {}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await drFetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    if (controller.signal.aborted) throw new FetchTimeoutError(`timeout po ${timeoutMs} ms`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

function packetEvents(payload: string): { events: PacketEvent[]; pings: number; closed: boolean; namespaceErrors: string[] } {
  const events: PacketEvent[] = []
  const namespaceErrors: string[] = []
  let pings = 0
  let closed = false
  for (const packet of payload.split('\x1e')) {
    if (!packet) continue
    if (packet === '1') {
      closed = true
      continue
    }
    if (packet === '2') {
      pings++
      continue
    }
    if (packet[0] !== '4') continue

    // Engine.IO message + Socket.IO packet. In the default namespace this is
    // usually 40/41/42/44; be tolerant of explicit namespaces and ack ids.
    let index = 1
    const socketType = packet[index++]
    if (index < packet.length && packet[index] === '/') {
      while (index < packet.length && packet[index] !== ',') index++
      if (packet[index] === ',') index++
    }
    while (index < packet.length && /[0-9]/.test(packet[index])) index++
    const json = packet.slice(index)
    if (socketType === '4') {
      try {
        const decoded = JSON.parse(json) as unknown
        namespaceErrors.push(typeof decoded === 'string' ? decoded : JSON.stringify(decoded))
      } catch {
        namespaceErrors.push(json)
      }
      continue
    }
    if (socketType !== '2' && socketType !== '5') continue
    if (!json.startsWith('[')) continue
    try {
      const arr = JSON.parse(json) as [string, Record<string, unknown>?]
      if (typeof arr[0] === 'string') events.push({ event: arr[0], data: arr[1] ?? {} })
    } catch {
      // malformed server packet — ignore rather than poisoning the whole poll
    }
  }
  return { events, pings, closed, namespaceErrors }
}

function graphQLErrorText(errors: unknown): string {
  if (!Array.isArray(errors)) return 'Neznámá GraphQL chyba'
  const messages = errors.map((err) => {
    if (typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string') {
      return (err as { message: string }).message
    }
    return String(err)
  })
  return messages.join('; ').slice(0, 900) || 'Neznámá GraphQL chyba'
}

export class DrSocketClient {
  private sid = ''
  private sidUrl = ''
  private op = 0
  private connected = false
  private closed = false
  private pingIntervalMs = 5000
  private queue: Promise<unknown> = Promise.resolve()
  private readonly sioUrl: string

  constructor(
    private readonly baseUrl: string,
    private readonly password: string,
    private readonly defaultTimeoutMs = 12_000
  ) {
    this.sioUrl = `${baseUrl.replace(/\/+$/, '')}/api/socket.io/?EIO=4&transport=polling`
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work)
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async postPacket(body: string, timeoutMs = 5000): Promise<void> {
    const res = await fetchWithTimeout(
      this.sidUrl,
      {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }
      },
      timeoutMs
    )
    if (!res.ok) throw new DrSocketError(`socket.io POST HTTP ${res.status}`)
  }

  private async pollOnce(timeoutMs: number): Promise<PacketEvent[]> {
    let res: Response
    try {
      res = await fetchWithTimeout(this.sidUrl, {}, timeoutMs)
    } catch (err) {
      // polling GETs are allowed to sit idle; an idle timeout is not fatal here
      if (err instanceof FetchTimeoutError) return []
      throw new DrSocketError(`socket.io polling selhal: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!res.ok) throw new DrSocketError(`socket.io polling HTTP ${res.status}`)
    const parsed = packetEvents(await res.text())
    if (parsed.pings > 0) await this.postPacket(Array.from({ length: parsed.pings }, () => '3').join('\x1e')).catch(() => undefined)
    if (parsed.namespaceErrors.length) throw new DrSocketError(`socket.io namespace error: ${parsed.namespaceErrors[0]}`)
    if (parsed.closed) {
      this.closed = true
      throw new DrSocketError('Dungeon Revealer uzavřel socket.io spojení')
    }
    return parsed.events
  }

  private async waitForEvent(names: Set<string>, timeoutMs: number): Promise<PacketEvent> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const events = await this.pollOnce(Math.min(Math.max(this.pingIntervalMs + 1500, 3500), 9000))
      for (const event of events) {
        if (names.has(event.event)) return event
      }
    }
    throw new DrSocketError(`Timeout socket.io události (${[...names].join('/')})`)
  }

  async connect(): Promise<void> {
    if (this.connected) return
    const res = await fetchWithTimeout(this.sioUrl, {}, 8000).catch((err) => {
      throw new DrSocketError(`socket.io handshake selhal: ${err instanceof Error ? err.message : String(err)}`)
    })
    if (!res.ok) throw new DrSocketError(`socket.io handshake HTTP ${res.status}`)
    const body = await res.text()
    const first = body.split('\x1e')[0]
    if (!first.startsWith('0')) throw new DrSocketError('Neočekávaná socket.io handshake odpověď')
    let open: { sid?: string; pingInterval?: number }
    try {
      open = JSON.parse(first.slice(1)) as { sid?: string; pingInterval?: number }
    } catch {
      throw new DrSocketError('Socket.io handshake není validní JSON')
    }
    if (!open.sid) throw new DrSocketError('Socket.io handshake neobsahuje sid')
    this.sid = open.sid
    if (typeof open.pingInterval === 'number' && Number.isFinite(open.pingInterval) && open.pingInterval > 500) {
      this.pingIntervalMs = open.pingInterval
    }
    this.sidUrl = `${this.sioUrl}&sid=${encodeURIComponent(this.sid)}`

    await this.postPacket('40')
    await this.postPacket('42' + JSON.stringify(['authenticate', { password: this.password, desiredRole: 'admin' }]))
    try {
      const event = await this.waitForEvent(new Set(['authenticated', 'authentication_error']), 7000)
      if (event.event !== 'authenticated') throw new DrSocketError('Dungeon Revealer odmítl socket autentizaci')
      this.connected = true
    } catch (err) {
      if (err instanceof DrSocketError && err.message.startsWith('Timeout')) {
        throw new DrSocketError('Timeout autentizace Dungeon Revealer socketu')
      }
      throw err
    }
  }

  /** Execute one GraphQL operation and wait for its final result. Calls are serialized per socket. */
  graphql(operation: string, variables: Record<string, unknown> = {}, timeoutMs = this.defaultTimeoutMs): Promise<Record<string, unknown>> {
    return this.enqueue(async () => {
      if (!this.connected || this.closed) throw new DrSocketError('Dungeon Revealer socket není připojený')
      this.op += 1
      const id = this.op
      await this.postPacket(
        '42' +
          JSON.stringify([
            '@graphql/execute',
            { id, operation, variables, operationName: null, extensions: null }
          ])
      )
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const events = await this.pollOnce(Math.min(Math.max(this.pingIntervalMs + 1500, 3500), 9000))
        for (const event of events) {
          if (event.event !== '@graphql/result' || Number(event.data.id) !== id) continue
          if (event.data.errors) throw new DrSocketError(`GraphQL: ${graphQLErrorText(event.data.errors)}`)
          if (event.data.isFinal === false) continue
          return event.data
        }
      }
      throw new DrSocketError('GraphQL timeout')
    })
  }

  async close(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.sid || this.closed) return
      this.closed = true
      await this.postPacket('41', 1500).catch(() => undefined)
    })
  }
}
