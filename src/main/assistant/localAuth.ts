import { randomBytes } from 'crypto'

let credential = ''
export function localRuntimeCredential(): string { return credential }
export function createRuntimeCredential(): string { credential = randomBytes(32).toString('hex'); return credential }
export function clearRuntimeCredential(): void { credential = '' }
