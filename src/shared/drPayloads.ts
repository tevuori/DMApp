import type {
  DrFogRectInput,
  DrGridConfig,
  DrMapDetail,
  DrMapSummary,
  DrToken,
  DrTokenPatch
} from './dr'

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function normalizeDrGrid(value: unknown): DrGridConfig | null {
  const obj = asObject(value)
  if (!obj) return null
  const offsetX = asFiniteNumber(obj.offsetX)
  const offsetY = asFiniteNumber(obj.offsetY)
  const columnWidth = asFiniteNumber(obj.columnWidth)
  const columnHeight = asFiniteNumber(obj.columnHeight)
  if (offsetX === null || offsetY === null || columnWidth === null || columnHeight === null) return null
  if (columnWidth <= 0 || columnHeight <= 0) return null
  return {
    color: asString(obj.color) ?? 'red',
    offsetX,
    offsetY,
    columnWidth,
    columnHeight
  }
}

export function normalizeDrToken(value: unknown): DrToken | null {
  const obj = asObject(value)
  if (!obj) return null
  const id = asString(obj.id)
  const x = asFiniteNumber(obj.x)
  const y = asFiniteNumber(obj.y)
  if (!id || x === null || y === null) return null
  const reference = asObject(obj.reference)
  const tokenImage = asObject(obj.tokenImage)
  return {
    id,
    x,
    y,
    radius: asFiniteNumber(obj.radius) ?? 32,
    rotation: asFiniteNumber(obj.rotation) ?? 0,
    color: asString(obj.color) ?? '#888888',
    label: asString(obj.label) ?? '',
    isVisibleForPlayers: asBoolean(obj.isVisibleForPlayers, false),
    isMovableByPlayers: asBoolean(obj.isMovableByPlayers, false),
    isLocked: asBoolean(obj.isLocked, false),
    tokenImageId: asString(obj.tokenImageId) ?? asString(obj.token_image_id) ?? asString(tokenImage?.id),
    referenceId: asString(reference?.id) ?? asString(obj.referenceId) ?? asString(obj.reference_id)
  }
}

/**
 * Normalize both REST shapes used by DR: GET /map/:id returns the entity
 * directly in `data`, while PATCH token returns `{ data: { map } }`.
 */
export function normalizeDrMap(value: unknown, currentMapId?: string | null): DrMapDetail | null {
  let obj = asObject(value)
  if (!obj) return null
  const data = asObject(obj.data)
  if (data) obj = data
  const nested = asObject(obj.map)
  if (nested) obj = nested

  const id = asString(obj.id)
  const title = asString(obj.title)
  if (!id || title === null) return null
  const tokens = Array.isArray(obj.tokens)
    ? obj.tokens.map(normalizeDrToken).filter((token): token is DrToken => token !== null)
    : []
  return {
    id,
    title,
    isActive: currentMapId != null && id === currentMapId,
    grid: normalizeDrGrid(obj.grid),
    showGrid: asBoolean(obj.showGrid, false),
    showGridToPlayers: asBoolean(obj.showGridToPlayers, false),
    hasFogProgress: typeof obj.fogProgressPath === 'string' && obj.fogProgressPath.length > 0,
    hasFogLive: typeof obj.fogLivePath === 'string' && obj.fogLivePath.length > 0,
    tokens
  }
}

export function summarizeDrMap(map: DrMapDetail): DrMapSummary {
  return {
    id: map.id,
    title: map.title,
    isActive: map.isActive,
    tokenCount: map.tokens.length,
    grid: map.grid,
    showGrid: map.showGrid,
    showGridToPlayers: map.showGridToPlayers,
    hasFogProgress: map.hasFogProgress,
    hasFogLive: map.hasFogLive
  }
}

export function normalizeDrMapLibrary(value: unknown): { currentMapId: string | null; maps: DrMapSummary[] } {
  const root = asObject(value)
  const data = asObject(root?.data) ?? root
  const currentMapId = asString(data?.currentMapId)
  const rawMaps = Array.isArray(data?.maps) ? data.maps : []
  const maps = rawMaps
    .map((item) => normalizeDrMap(item, currentMapId))
    .filter((map): map is DrMapDetail => map !== null)
    .map(summarizeDrMap)
  return { currentMapId, maps }
}

function fail(message: string): never {
  throw new Error(message)
}

/** Validate and strip a token patch before it is sent to PATCH /map/:id/token/:tokenId. */
export function buildDrTokenPatch(patch: DrTokenPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const numberField = (key: 'x' | 'y' | 'rotation', min = -1_000_000, max = 1_000_000): void => {
    const value = patch[key]
    if (value === undefined) return
    if (!Number.isFinite(value) || value < min || value > max) fail(`Neplatná hodnota ${key} tokenu`)
    out[key] = value
  }
  numberField('x')
  numberField('y')
  numberField('rotation', -100_000, 100_000)

  if (patch.radius !== undefined) {
    if (!Number.isFinite(patch.radius) || patch.radius <= 0 || patch.radius > 100_000) {
      fail('Radius tokenu musí být kladné číslo')
    }
    out.radius = patch.radius
  }
  if (patch.label !== undefined) {
    if (typeof patch.label !== 'string' || patch.label.length > 120 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(patch.label)) {
      fail('Neplatný popisek tokenu')
    }
    out.label = patch.label
  }
  if (patch.color !== undefined) {
    if (typeof patch.color !== 'string' || patch.color.length > 80 || /[\x00-\x1f]/.test(patch.color)) {
      fail('Neplatná barva tokenu')
    }
    out.color = patch.color
  }
  for (const key of ['isVisibleForPlayers', 'isLocked', 'isMovableByPlayers'] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== 'boolean') fail(`Neplatná hodnota ${key}`)
      out[key] = patch[key]
    }
  }
  if (patch.tokenImageId !== undefined) {
    if (patch.tokenImageId !== null && typeof patch.tokenImageId !== 'string') fail('Neplatné tokenImageId')
    out.tokenImageId = patch.tokenImageId
  }
  if (patch.referenceId !== undefined) {
    if (patch.referenceId === null) {
      out.reference = null
    } else {
      if (typeof patch.referenceId !== 'string') fail('Neplatné referenceId tokenu')
      const id = patch.referenceId.trim()
      if (!id || id.length > 200 || /[\x00-\x1f]/.test(id)) fail('Neplatné referenceId tokenu')
      // Dungeon Revealer currently supports note references only; keep the
      // nested REST shape here instead of leaking flattened UI terminology.
      out.reference = { type: 'note', id }
    }
  }
  return out
}

/** Token positions are stored in original image pixels; grid steps are therefore exact column widths. */
export function moveDrTokenByGrid(token: DrToken, grid: DrGridConfig, dx: number, dy: number): { x: number; y: number } {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) fail('Neplatný posun tokenu')
  return {
    x: token.x + dx * grid.columnWidth,
    y: token.y + dy * grid.columnHeight
  }
}

/** Approximate fractional grid cell of a token center, useful for compact DM UI. */
export function drTokenGridPosition(token: DrToken, grid: DrGridConfig): { column: number; row: number } {
  return {
    column: (token.x - grid.offsetX) / grid.columnWidth,
    row: (token.y - grid.offsetY) / grid.columnHeight
  }
}

function normalizedPositiveRect(rect: DrFogRectInput): { x: number; y: number; width: number; height: number } {
  for (const [key, value] of Object.entries(rect)) {
    if (key !== 'units' && !Number.isFinite(value as number)) fail('Neplatný obdélník fogu')
  }
  let { x, y, width, height } = rect
  if (width < 0) {
    x += width
    width = -width
  }
  if (height < 0) {
    y += height
    height = -height
  }
  if (width <= 0 || height <= 0) fail('Obdélník fogu musí mít nenulovou velikost')
  return { x, y, width, height }
}

/** Convert a zero-based grid-cell rectangle into original image pixel coordinates. */
export function drGridRectToImageRect(rect: DrFogRectInput, grid: DrGridConfig): { x: number; y: number; width: number; height: number } {
  const r = normalizedPositiveRect(rect)
  return {
    x: grid.offsetX + r.x * grid.columnWidth,
    y: grid.offsetY + r.y * grid.columnHeight,
    width: r.width * grid.columnWidth,
    height: r.height * grid.columnHeight
  }
}

/**
 * Scale image-space rectangle into the actual fog bitmap and clamp it to its
 * bounds. DR downscales fog canvases on large maps depending on client texture
 * capabilities, so using the map/fog ratio here is load-bearing.
 */
export function scaleDrRectToFog(
  rect: { x: number; y: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
  fogWidth: number,
  fogHeight: number
): { x: number; y: number; width: number; height: number } {
  if (![imageWidth, imageHeight, fogWidth, fogHeight].every((n) => Number.isFinite(n) && n > 0)) {
    fail('Neplatné rozměry mapy nebo fogu')
  }
  const sx = fogWidth / imageWidth
  const sy = fogHeight / imageHeight
  const x1 = rect.x * sx
  const y1 = rect.y * sy
  const x2 = (rect.x + rect.width) * sx
  const y2 = (rect.y + rect.height) * sy
  if (x2 <= 0 || y2 <= 0 || x1 >= fogWidth || y1 >= fogHeight) {
    fail('Zadaný obdélník leží mimo mapu')
  }
  const left = Math.max(0, Math.floor(x1))
  const top = Math.max(0, Math.floor(y1))
  const right = Math.min(fogWidth, Math.ceil(x2))
  const bottom = Math.min(fogHeight, Math.ceil(y2))
  const width = right - left
  const height = bottom - top
  if (width <= 0 || height <= 0) fail('Zadaný obdélník je příliš malý')
  return { x: left, y: top, width, height }
}

export function normalizeDrFogRect(rect: DrFogRectInput): { x: number; y: number; width: number; height: number } {
  return normalizedPositiveRect(rect)
}
