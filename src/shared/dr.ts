// Shared Dungeon Revealer live-cockpit types. These types intentionally mirror
// the stable REST/GraphQL shapes of dungeon-revealer without exposing passwords
// or absolute server-side paths to the renderer.

export interface DrGridConfig {
  color: string
  offsetX: number
  offsetY: number
  columnWidth: number
  columnHeight: number
}

export interface DrToken {
  id: string
  x: number
  y: number
  radius: number
  rotation: number
  color: string
  label: string
  isVisibleForPlayers: boolean
  isMovableByPlayers: boolean
  isLocked: boolean
  tokenImageId: string | null
  /** flattened REST `reference.id` / GraphQL `referenceId` (currently DR notes only) */
  referenceId: string | null
}

export interface DrMapSummary {
  id: string
  title: string
  isActive: boolean
  tokenCount: number
  grid: DrGridConfig | null
  showGrid: boolean
  showGridToPlayers: boolean
  hasFogProgress: boolean
  hasFogLive: boolean
}

export interface DrMapDetail extends Omit<DrMapSummary, 'tokenCount'> {
  tokens: DrToken[]
}

export interface DrPresenceUser {
  id: string
  name: string
}

export interface DrConnectionStatus {
  /** REST auth + map API are usable with the configured DM password */
  ok: boolean
  baseUrl: string
  playerUrl: string
  dmUrl: string
  role: string | null
  activeMapId: string | null
  mapCount: number
  /** socket.io/GraphQL tunnel used by ping/share/presence */
  socketOk: boolean
  socketError?: string
  users: DrPresenceUser[]
  usersCount: number
  checkedAt: string
  error?: string
}

export type DrIpcResult<T> = { ok: true; data: T } | { ok: false; error: string }

export interface DrTokenPatch {
  x?: number
  y?: number
  label?: string
  color?: string
  radius?: number
  rotation?: number
  isVisibleForPlayers?: boolean
  isLocked?: boolean
  isMovableByPlayers?: boolean
  tokenImageId?: string | null
  /** null unlinks the note; a string links token reference `{type:'note',id}` */
  referenceId?: string | null
}

export type DrMoveUnits = 'grid' | 'pixels'

export type DrFogMode = 'reveal' | 'shroud'
export type DrFogSource = 'progress' | 'live' | 'new'

export interface DrFogOperationResult {
  mapId: string
  mode: DrFogMode | 'send'
  source: DrFogSource
  width: number
  height: number
  /** true only for the explicit publish operation (/send) */
  published: boolean
}

export type DrRectUnits = 'grid' | 'image'

/** Rectangle in grid cells (zero-based x/y internally) or image pixels. */
export interface DrFogRectInput {
  x: number
  y: number
  width: number
  height: number
  units: DrRectUnits
}

export type DrShareMode = 'chat' | 'splash' | 'both'

export interface DrShareImageRequest {
  /** workspace-relative campaign path, or an explicit absolute path typed by the DM */
  path: string
  mode: DrShareMode
  title?: string
}

export interface DrShareImageResult {
  imageId: string
  title: string
  shared: Exclude<DrShareMode, 'both'>[]
}
