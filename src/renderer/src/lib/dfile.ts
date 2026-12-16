/**
 * Absolute filesystem path → dfile:// URL served by the main-process protocol
 * handler. Each path segment is encoded separately so '/' stays a separator
 * (encodeURIComponent on the whole path would put everything into the host
 * part of the URL and break the handler).
 */
export function dfileUrl(absPath: string): string {
  const normalized = /^[A-Za-z]:[\\/]/.test(absPath) ? '/' + absPath.replace(/\\/g, '/') : absPath
  const encoded = normalized.split('/').map(encodeURIComponent).join('/')
  return `dfile://local${encoded}`
}
