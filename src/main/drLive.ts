import { existsSync, readFileSync } from 'fs'
import { basename, extname, isAbsolute } from 'path'
import { getSettings } from './settings'
import { resolveInWorkspace } from './campaigns'
import { DrSocketClient, DrSocketError } from './drSocketClient'
import { drFetch } from './drHttp'
import { decodeRgbaPng, DrPngError, readImageDimensions, readPngDimensions } from './drPng'
import { applyFogRectangleToRgba, createUniformFog, encodeFogImage } from './drFog'
import type {
  DrConnectionStatus,
  DrFogMode,
  DrFogOperationResult,
  DrFogRectInput,
  DrFogSource,
  DrMapDetail,
  DrMapSummary,
  DrMoveUnits,
  DrPresenceUser,
  DrShareImageRequest,
  DrShareImageResult,
  DrTokenPatch
} from '../shared/dr'
import {
  buildDrTokenPatch,
  drGridRectToImageRect,
  moveDrTokenByGrid,
  normalizeDrFogRect,
  normalizeDrMap,
  normalizeDrMapLibrary,
  scaleDrRectToFog
} from '../shared/drPayloads'

class DrHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'DrHttpError'
  }
}

function drConfig(): { baseUrl: string; passwordFile: string } {
  const cfg = getSettings().dungeonRevealer
  const baseUrl = cfg.baseUrl.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('Dungeon Revealer baseUrl musí začínat http:// nebo https://')
  return { baseUrl, passwordFile: cfg.passwordFile }
}

function unquoteSecret(value: string): string {
  const trimmed = value.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Read the DM password without ever logging/persisting it. Supports the original
 * DMApp convention (one secret-like token per line, longest wins) plus explicit
 * `DM_PASSWORD=...` / `dm: ...` files.
 */
export function readDrPassword(): string {
  const file = drConfig().passwordFile
  const lines = readFileSync(file, 'utf-8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  for (const line of lines) {
    const explicit = line.match(/^(?:export\s+)?(?:DM[_ -]?PASSWORD|dm\s*password|dm)\s*[:=]\s*(.+)$/i)
    if (explicit?.[1]) return unquoteSecret(explicit[1])
  }
  if (lines.length === 1) return unquoteSecret(lines[0])

  // Backwards-compatible heuristic used by the original one-shot exporter.
  const candidates = lines.filter((line) => line.length >= 12 && !line.includes('/') && line.split(/\s+/).length === 1)
  candidates.sort((a, b) => b.length - a.length)
  if (!candidates.length) throw new Error(`V ${file} není kandidát na DM heslo`)
  return unquoteSecret(candidates[0])
}

function authHeaders(password: string): Record<string, string> {
  return { Authorization: `Bearer ${password}` }
}

async function fetchRaw(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response> {
  const { baseUrl } = drConfig()
  const password = readDrPassword()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await drFetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...authHeaders(password), ...(init.headers as Record<string, string> | undefined) },
      signal: controller.signal
    })
  } catch (err) {
    if (controller.signal.aborted) throw new Error(`Dungeon Revealer timeout po ${timeoutMs / 1000} s`)
    throw new Error(`Dungeon Revealer je nedosažitelný: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    clearTimeout(timer)
  }
}

async function httpError(res: Response, path: string): Promise<DrHttpError> {
  const body = await res.text().catch(() => '')
  const detail = body.replace(/\s+/g, ' ').slice(0, 180)
  return new DrHttpError(`DR ${path} HTTP ${res.status}${detail ? ` — ${detail}` : ''}`, res.status)
}

async function restJson(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<unknown> {
  const res = await fetchRaw(path, init, timeoutMs)
  if (!res.ok) throw await httpError(res, path)
  return res.json() as Promise<unknown>
}

async function restBuffer(path: string, timeoutMs?: number): Promise<Buffer> {
  const res = await fetchRaw(path, {}, timeoutMs ?? 20_000)
  if (!res.ok) throw await httpError(res, path)
  return Buffer.from(await res.arrayBuffer())
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function displayUrl(raw: string): string {
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return raw.replace(/\/$/, '')
  }
}

async function authRole(): Promise<string | null> {
  const payload = asObject(await restJson('/api/auth'))
  const data = asObject(payload?.data)
  return typeof data?.role === 'string' ? data.role : null
}

async function requireDmRole(): Promise<void> {
  const role = await authRole()
  if (role !== 'DM') {
    throw new Error(role ? `Přihlášená role je ${role}, ne DM` : 'Neplatné DM heslo pro Dungeon Revealer')
  }
}

async function readLibrary(): Promise<{ currentMapId: string | null; maps: DrMapSummary[] }> {
  const library = normalizeDrMapLibrary(await restJson('/api/map'))
  return {
    currentMapId: library.currentMapId,
    maps: [...library.maps].sort((a, b) => a.title.localeCompare(b.title, 'cs'))
  }
}

async function activeMapId(): Promise<string | null> {
  const payload = asObject(await restJson('/api/active-map'))
  const data = asObject(payload?.data)
  const active = asObject(data?.activeMap)
  return typeof active?.id === 'string' ? active.id : null
}

async function getMapDetail(mapId: string): Promise<DrMapDetail> {
  if (!mapId.trim()) throw new Error('Chybí mapId')
  const encoded = encodeURIComponent(mapId)
  const [rawMap, currentMapId] = await Promise.all([restJson(`/api/map/${encoded}`), activeMapId()])
  const map = normalizeDrMap(rawMap, currentMapId)
  if (!map) throw new Error('Dungeon Revealer vrátil nečitelný detail mapy')
  return map
}

function parseUsers(payload: Record<string, unknown>): { users: DrPresenceUser[]; usersCount: number } {
  const data = asObject(payload.data)
  const connection = asObject(data?.users)
  const edges = Array.isArray(connection?.edges) ? connection.edges : []
  const users = edges
    .map((edge) => asObject(asObject(edge)?.node))
    .filter((node): node is Record<string, unknown> => !!node)
    .filter((node) => typeof node.id === 'string' && typeof node.name === 'string')
    .map((node) => ({ id: node.id as string, name: node.name as string }))
  return {
    users,
    usersCount: typeof data?.usersCount === 'number' ? data.usersCount : users.length
  }
}

async function withDrSocket<T>(work: (client: DrSocketClient) => Promise<T>): Promise<T> {
  await requireDmRole()
  const { baseUrl } = drConfig()
  const client = new DrSocketClient(baseUrl, readDrPassword())
  try {
    await client.connect()
    return await work(client)
  } finally {
    await client.close()
  }
}

async function listPresence(): Promise<{ users: DrPresenceUser[]; usersCount: number }> {
  return withDrSocket(async (client) => {
    const result = await client.graphql('query { users(first: 100) { edges { node { id name } } } usersCount }')
    return parseUsers(result)
  })
}

/** Non-destructive connection/auth/socket status for the cockpit header. */
export async function drGetStatus(): Promise<DrConnectionStatus> {
  const { baseUrl } = drConfig()
  const publicBase = displayUrl(baseUrl)
  const base: DrConnectionStatus = {
    ok: false,
    baseUrl: publicBase,
    playerUrl: publicBase,
    dmUrl: `${publicBase}/dm`,
    role: null,
    activeMapId: null,
    mapCount: 0,
    socketOk: false,
    users: [],
    usersCount: 0,
    checkedAt: new Date().toISOString()
  }
  try {
    const role = await authRole()
    base.role = role
    if (role !== 'DM') throw new Error(role ? `Přihlášená role je ${role}, ne DM` : 'Neplatné DM heslo')
    const library = await readLibrary()
    base.ok = true
    base.activeMapId = library.currentMapId
    base.mapCount = library.maps.length
    try {
      const presence = await listPresence()
      base.socketOk = true
      base.users = presence.users
      base.usersCount = presence.usersCount
    } catch (err) {
      base.socketError = err instanceof Error ? err.message : String(err)
    }
  } catch (err) {
    base.error = err instanceof Error ? err.message : String(err)
  }
  base.checkedAt = new Date().toISOString()
  return base
}

export async function drListMaps(): Promise<DrMapSummary[]> {
  await requireDmRole()
  return (await readLibrary()).maps
}

export async function drGetMap(mapId: string): Promise<DrMapDetail> {
  await requireDmRole()
  return getMapDetail(mapId)
}

export async function drGetActiveMap(): Promise<DrMapDetail | null> {
  await requireDmRole()
  const id = await activeMapId()
  return id ? getMapDetail(id) : null
}

/** Activate a validated existing map, or hide it with null. Idempotent by design. */
export async function drSetActiveMap(mapId: string | null): Promise<{ activeMapId: string | null }> {
  await requireDmRole()
  if (mapId !== null) await getMapDetail(mapId)
  await restJson('/api/active-map', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mapId })
  })
  return { activeMapId: mapId }
}

export async function drUpdateToken(mapId: string, tokenId: string, patch: DrTokenPatch): Promise<DrMapDetail> {
  await requireDmRole()
  if (!tokenId.trim()) throw new Error('Chybí tokenId')
  const before = await getMapDetail(mapId)
  if (!before.tokens.some((token) => token.id === tokenId)) throw new Error('Token na mapě neexistuje')
  const body = buildDrTokenPatch(patch)
  if (Object.keys(body).length > 0) {
    await restJson(`/api/map/${encodeURIComponent(mapId)}/token/${encodeURIComponent(tokenId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  }
  return getMapDetail(mapId)
}

/** Move a token by whole/fractional grid cells; pixel movement is available as an explicit fallback. */
export async function drMoveToken(
  mapId: string,
  tokenId: string,
  dx: number,
  dy: number,
  units: DrMoveUnits = 'grid'
): Promise<DrMapDetail> {
  await requireDmRole()
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('Neplatný posun tokenu')
  const detail = await getMapDetail(mapId)
  const token = detail.tokens.find((item) => item.id === tokenId)
  if (!token) throw new Error('Token na mapě neexistuje')
  if (dx === 0 && dy === 0) return detail
  let x = token.x + dx
  let y = token.y + dy
  if (units === 'grid') {
    if (!detail.grid) throw new Error('Mapa nemá nakonfigurovaný grid; posun po políčkách není možný')
    ;({ x, y } = moveDrTokenByGrid(token, detail.grid, dx, dy))
  } else if (units !== 'pixels') {
    throw new Error('Neznámé jednotky posunu tokenu')
  }
  const body = buildDrTokenPatch({ x, y })
  await restJson(`/api/map/${encodeURIComponent(mapId)}/token/${encodeURIComponent(tokenId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return getMapDetail(mapId)
}

export async function drPing(mapId: string, x: number, y: number): Promise<boolean> {
  if (!mapId.trim()) throw new Error('Chybí mapId')
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Neplatné souřadnice pingu')
  await withDrSocket(async (client) => {
    await client.graphql('mutation($input: MapPingInput!) { mapPing(input: $input) }', {
      input: { mapId, x, y }
    })
  })
  return true
}

export async function drPingToken(mapId: string, tokenId: string): Promise<boolean> {
  const detail = await drGetMap(mapId)
  const token = detail.tokens.find((item) => item.id === tokenId)
  if (!token) throw new Error('Token na mapě neexistuje')
  return drPing(mapId, token.x, token.y)
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}

function resolveImageInput(pathInput: string): string {
  if (typeof pathInput !== 'string') throw new Error('Neplatná cesta k obrázku')
  const trimmed = pathInput.trim()
  if (!trimmed) throw new Error('Zadej cestu k obrázku')
  const abs = isAbsolute(trimmed) ? trimmed : resolveInWorkspace(trimmed)
  if (!abs || !existsSync(abs)) {
    throw new Error(isAbsolute(trimmed) ? 'Absolutní cesta k obrázku neexistuje' : 'Obrázek ve workspace neexistuje')
  }
  const ext = extname(abs).toLowerCase()
  if (!IMAGE_MIME[ext]) throw new Error('Podporované jsou bitmapové obrázky PNG/JPEG/GIF/WebP')
  return abs
}

function multipartImageBody(data: Buffer, filename: string, mime = 'image/png'): FormData {
  const fd = new FormData()
  fd.set('image', new Blob([new Uint8Array(data)], { type: mime }), filename)
  return fd
}

async function postMultipartImage(path: string, data: Buffer, filename: string, mime = 'image/png'): Promise<unknown> {
  return restJson(path, { method: 'POST', body: multipartImageBody(data, filename, mime) }, 30_000)
}

let shareQueue: Promise<unknown> = Promise.resolve()

function enqueueShare<T>(work: () => Promise<T>): Promise<T> {
  const result = shareQueue.then(work)
  shareQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

/**
 * Upload a local/campaign image to the DR media library and explicitly share it
 * in chat, as splash, or both. No deletion/replacement of existing media occurs.
 */
export async function drUploadAndShareImage(request: DrShareImageRequest): Promise<DrShareImageResult> {
  return enqueueShare(async () => {
    await requireDmRole()
    const modes = request.mode === 'both' ? (['chat', 'splash'] as const) : ([request.mode] as const)
    if (!modes.length || modes.some((mode) => mode !== 'chat' && mode !== 'splash')) {
      throw new Error('Neznámý režim sdílení obrázku')
    }
    if (request.title !== undefined && (typeof request.title !== 'string' || request.title.length > 200 || /[\x00-\x1f]/.test(request.title))) {
      throw new Error('Neplatný název sdíleného obrázku')
    }
    const abs = resolveImageInput(request.path)
    const ext = extname(abs).toLowerCase()
    const data = readFileSync(abs)
    const upload = asObject(
      await postMultipartImage('/api/images', data, basename(abs), IMAGE_MIME[ext])
    )
    const uploadData = asObject(upload?.data)
    const item = asObject(uploadData?.item)
    if (typeof item?.id !== 'string') throw new Error('Dungeon Revealer nevrátil id nahraného obrázku')
    const imageId = item.id
    let title = typeof item.title === 'string' ? item.title : basename(abs)
    if (request.title?.trim() && request.title.trim() !== title) {
      const renamed = asObject(
        await restJson(`/api/images/${encodeURIComponent(imageId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: request.title.trim() })
        })
      )
      const image = asObject(asObject(renamed?.data)?.image)
      if (typeof image?.title === 'string') title = image.title
    }

    await withDrSocket(async (client) => {
      // DR requires a logged-in user for share mutations. A stable id prevents
      // duplicate presence rows when cockpit actions happen in quick succession.
      const login = await client.graphql('mutation($input: LogInInput!) { logIn(input: $input) { user { id name } } }', {
        input: { id: 'dmapp-live-cockpit', name: 'DM cockpit' }
      })
      const loginUser = asObject(asObject(asObject(login.data)?.logIn)?.user)
      if (loginUser?.id !== 'dmapp-live-cockpit') throw new Error('Dungeon Revealer nepřihlásil DM cockpit pro sdílení')
      for (const mode of modes) {
        if (mode === 'chat') {
          await client.graphql('mutation($input: ShareImageInput!) { shareImage(input: $input) }', {
            input: { imageId }
          })
        } else {
          await client.graphql('mutation($input: SplashShareImageInput!) { splashShareImage(input: $input) }', {
            input: { imageId }
          })
        }
      }
    })
    return { imageId, title, shared: [...modes] }
  })
}

const fogLocks = new Map<string, Promise<unknown>>()

async function withFogLock<T>(mapId: string, work: () => Promise<T>): Promise<T> {
  const previous = fogLocks.get(mapId) ?? Promise.resolve()
  const result = previous.then(work, work)
  const stored = result.then(
    () => undefined,
    () => undefined
  )
  fogLocks.set(mapId, stored)
  try {
    return await result
  } finally {
    if (fogLocks.get(mapId) === stored) fogLocks.delete(mapId)
  }
}

async function optionalFog(mapId: string, kind: 'progress' | 'live'): Promise<Buffer | null> {
  const suffix = kind === 'progress' ? 'fog' : 'fog-live'
  try {
    return await restBuffer(`/api/map/${encodeURIComponent(mapId)}/${suffix}`, 20_000)
  } catch (err) {
    if (err instanceof DrHttpError && err.status === 404) return null
    throw err
  }
}

async function currentFog(mapId: string): Promise<{ data: Buffer; source: Exclude<DrFogSource, 'new'> } | null> {
  const progress = await optionalFog(mapId, 'progress')
  if (progress) return { data: progress, source: 'progress' }
  const live = await optionalFog(mapId, 'live')
  if (live) return { data: live, source: 'live' }
  return null
}

async function uploadFogProgress(mapId: string, png: Buffer): Promise<void> {
  await postMultipartImage(`/api/map/${encodeURIComponent(mapId)}/fog`, png, 'fog.png')
}

async function fogOrMapDimensions(mapId: string, fog: Buffer | null): Promise<{ width: number; height: number; source: DrFogSource }> {
  if (fog) {
    const dims = readPngDimensions(fog)
    return { ...dims, source: 'progress' }
  }
  const mapImage = await restBuffer(`/api/map/${encodeURIComponent(mapId)}/map`, 30_000)
  const dims = readImageDimensions(mapImage)
  return { width: dims.width, height: dims.height, source: 'new' }
}

/** Replace the DM working fog with a uniform reveal/shroud bitmap. Players are not affected until drSendLiveFog. */
export async function drSetUniformFog(mapId: string, mode: DrFogMode): Promise<DrFogOperationResult> {
  await requireDmRole()
  if (mode !== 'reveal' && mode !== 'shroud') throw new Error('Neznámý režim fogu')
  return withFogLock(mapId, async () => {
    await getMapDetail(mapId) // validate map id before replacing fog
    const existing = await currentFog(mapId)
    const dims = await fogOrMapDimensions(mapId, existing?.data ?? null)
    const png = createUniformFog(dims.width, dims.height, mode)
    await uploadFogProgress(mapId, png)
    return {
      mapId,
      mode,
      source: existing?.source ?? dims.source,
      width: dims.width,
      height: dims.height,
      published: false
    }
  })
}

/** Publish current DM fog progress to players. DR /send also activates the map. */
export async function drSendLiveFog(mapId: string): Promise<DrFogOperationResult> {
  await requireDmRole()
  return withFogLock(mapId, async () => {
    await getMapDetail(mapId)
    const fog = await currentFog(mapId)
    if (!fog) throw new Error('Mapa zatím nemá žádný fog, který by šlo odeslat')
    const dims = readPngDimensions(fog.data)
    await postMultipartImage(`/api/map/${encodeURIComponent(mapId)}/send`, fog.data, 'fog.png')
    return {
      mapId,
      mode: 'send',
      source: fog.source,
      width: dims.width,
      height: dims.height,
      published: true
    }
  })
}

/** Apply one explicit rectangle over current fog-progress (fallback fog-live, then a fresh transparent bitmap). */
export async function drApplyFogRectangle(
  mapId: string,
  input: DrFogRectInput,
  mode: DrFogMode
): Promise<DrFogOperationResult> {
  await requireDmRole()
  if (mode !== 'reveal' && mode !== 'shroud') throw new Error('Neznámý režim fogu')
  if (input.units !== 'grid' && input.units !== 'image') throw new Error('Neznámé jednotky obdélníku fogu')
  return withFogLock(mapId, async () => {
    const detail = await getMapDetail(mapId)
    const normalized = normalizeDrFogRect(input)
    let imageRect = normalized
    if (input.units === 'grid') {
      if (!detail.grid) throw new Error('Mapa nemá nakonfigurovaný grid; obdélník v políčkách není možný')
      imageRect = drGridRectToImageRect({ ...normalized, units: 'grid' }, detail.grid)
    }

    const fog = await currentFog(mapId)
    const mapImage = await restBuffer(`/api/map/${encodeURIComponent(mapId)}/map`, 30_000)
    const mapDims = readImageDimensions(mapImage)
    let rgba
    let source: DrFogSource
    if (fog) {
      try {
        rgba = decodeRgbaPng(fog.data)
      } catch (err) {
        if (err instanceof DrPngError) {
          throw new Error(`Fog bitmapa má nepodporovaný formát: ${err.message}`)
        }
        throw err
      }
      source = fog.source
    } else {
      // A missing DR fog is semantically fully revealed. Start from that exact state.
      const empty = createUniformFog(mapDims.width, mapDims.height, 'reveal')
      rgba = decodeRgbaPng(empty)
      source = 'new'
    }

    const fogRect = scaleDrRectToFog(imageRect, mapDims.width, mapDims.height, rgba.width, rgba.height)
    const next = applyFogRectangleToRgba(rgba, fogRect, mode)
    await uploadFogProgress(mapId, encodeFogImage(next))
    return {
      mapId,
      mode,
      source,
      width: rgba.width,
      height: rgba.height,
      published: false
    }
  })
}
