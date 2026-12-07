import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import type { AiApprovalRequest } from '../shared/types'

const pending = new Map<string, (approved: boolean) => void>()
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

/** Ask the renderer to approve/reject one AI document mutation. */
export function requestAiApproval(
  request: Omit<AiApprovalRequest, 'id'>,
  getWindow: () => BrowserWindow | null
): Promise<boolean> {
  const win = getWindow()
  if (!win || win.isDestroyed()) return Promise.resolve(false)
  const id = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve(false)
    }, APPROVAL_TIMEOUT_MS)
    pending.set(id, (approved) => {
      clearTimeout(timer)
      resolve(approved)
    })
    win.webContents.send('ai:approval-request', { ...request, id })
  })
}

export function resolveAiApproval(id: string, approved: boolean): boolean {
  const resolve = pending.get(id)
  if (!resolve) return false
  pending.delete(id)
  resolve(approved)
  return true
}
