import type { BrowserWindow } from 'electron'
import type { AssistantHint } from '../../shared/types'
import { assistantHintCreatedPayload } from '../../shared/assistantEvents'

type GetWindow = () => BrowserWindow | null

/** Emit both hint push channels for a freshly inserted hint:
 * - assistant:hintNew      full row for the assistant panel state
 * - assistant:hint-created compact payload for unread badges/toasts elsewhere
 * Keeping this in one place prevents manual and autonomous paths from diverging. */
export function emitAssistantHintCreated(getWindow: GetWindow, hint: AssistantHint): void {
  const win = getWindow()
  if (!win) return
  win.webContents.send('assistant:hintNew', hint)
  win.webContents.send('assistant:hint-created', assistantHintCreatedPayload(hint))
}
