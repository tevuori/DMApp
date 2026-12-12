/**
 * Cloudflare in front of some Dungeon Revealer deployments rejects requests
 * without a browser-like User-Agent (error 1010). DR has no browser-only API,
 * so every REST and socket.io polling request uses this explicit identification.
 * It contains no credentials and must never be combined with password logging.
 */
export const DR_USER_AGENT = 'Mozilla/5.0 DMApp'

export function drHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init)
  headers.set('User-Agent', DR_USER_AGENT)
  return headers
}

export async function drFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, headers: drHeaders(init.headers) })
}
