import { BrowserWindow } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { registerAssistantWindow } from './events'

let copilotWindow: BrowserWindow | null = null
export function openCopilotWindow(): void {
  if (copilotWindow && !copilotWindow.isDestroyed()) {
    if (copilotWindow.isMinimized()) copilotWindow.restore()
    copilotWindow.show()
    copilotWindow.focus()
    return
  }
  const window = new BrowserWindow({ width: 1180, height: 820, minWidth: 640, minHeight: 480,
    title: 'AI ucho — DM kopilot', autoHideMenuBar: true, backgroundColor: '#14110f', show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: false, nodeIntegration: false }
  })
  copilotWindow = window
  registerAssistantWindow(window)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && window.isFullScreen()) { window.setFullScreen(false); event.preventDefault() }
  })
  window.once('ready-to-show', () => window.show())
  window.once('closed', () => { copilotWindow = null })
  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    url.searchParams.set('view', 'copilot')
    void window.loadURL(url.toString())
  } else void window.loadFile(join(__dirname, '../renderer/index.html'), { query: { view: 'copilot' } })
}
