import { BrowserWindow } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import type { PlayerDisplaySnapshot } from '../shared/playerDisplay'

let playerWindow: BrowserWindow | null = null
let currentSnapshot: PlayerDisplaySnapshot = {
  visible: false,
  title: '',
  imagePath: null,
  characters: []
}

export function getPlayerDisplayWindow(): BrowserWindow | null {
  return playerWindow
}

export function getPlayerDisplaySnapshot(): PlayerDisplaySnapshot {
  return structuredClone(currentSnapshot)
}

export function openPlayerDisplayWindow(): BrowserWindow {
  if (playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.show()
    playerWindow.focus()
    return playerWindow
  }

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: 'DMApp — obrazovka pro hráče',
    autoHideMenuBar: true,
    backgroundColor: '#100e0c',
    webPreferences: {
      preload: join(__dirname, '../preload/player.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  playerWindow = window

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (playerWindow === window) playerWindow = null
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL('player.html', `${process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')}/`)
    void window.loadURL(url.toString())
  } else {
    void window.loadFile(join(__dirname, '../renderer/player.html'))
  }

  return window
}

export function publishPlayerDisplaySnapshot(snapshot: PlayerDisplaySnapshot): void {
  currentSnapshot = structuredClone(snapshot)
  if (playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.webContents.send('player-display:snapshot', getPlayerDisplaySnapshot())
  }
}

export function curtainPlayerDisplay(): void {
  publishPlayerDisplaySnapshot({ ...currentSnapshot, visible: false })
}

export function togglePlayerDisplayFullscreen(): boolean {
  if (!playerWindow || playerWindow.isDestroyed()) return false
  playerWindow.setFullScreen(!playerWindow.isFullScreen())
  return true
}
