import { BrowserWindow } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import type { PlayerViewState } from '../shared/types'

// Player-facing screen — a second, spoiler-free window for projection onto a
// TV / second display. The DM pushes sanitized PlayerViewState; the window
// itself is read-only and never receives document text, HP or notes.

let playerWindow: BrowserWindow | null = null
let currentState: PlayerViewState = { kind: 'idle' }
const listeners = new Set<() => void>()

export function playerWindowOpen(): boolean {
  return playerWindow !== null && !playerWindow.isDestroyed()
}

export function onPlayerWindowChange(cb: () => void): void {
  listeners.add(cb)
}

function notify(): void {
  for (const cb of listeners) cb()
}

export function getPlayerState(): PlayerViewState {
  return currentState
}

export function showPlayerState(state: PlayerViewState): void {
  currentState = state
  if (playerWindowOpen()) playerWindow!.webContents.send('player:state', state)
}

export function openPlayerWindow(): boolean {
  if (playerWindowOpen()) {
    if (playerWindow!.isMinimized()) playerWindow!.restore()
    playerWindow!.show()
    playerWindow!.focus()
    return true
  }
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'DMApp — hráčská obrazovka',
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false
    }
  })
  playerWindow = window
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      window.setFullScreen(!window.isFullScreen())
      event.preventDefault()
    }
    if (input.type === 'keyDown' && input.key === 'Escape' && window.isFullScreen()) {
      window.setFullScreen(false)
      event.preventDefault()
    }
  })
  window.once('ready-to-show', () => {
    window.show()
    window.webContents.send('player:state', currentState)
  })
  window.once('closed', () => {
    playerWindow = null
    notify()
  })
  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    url.searchParams.set('view', 'player')
    void window.loadURL(url.toString())
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { query: { view: 'player' } })
  }
  notify()
  return true
}

export function closePlayerWindow(): void {
  if (playerWindowOpen()) playerWindow!.close()
}
