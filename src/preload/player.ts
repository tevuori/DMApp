import { contextBridge, ipcRenderer } from 'electron'
import type { PlayerDisplaySnapshot } from '../shared/playerDisplay'

const playerScreen = {
  getSnapshot: (): Promise<PlayerDisplaySnapshot> =>
    ipcRenderer.invoke('player-display:getSnapshot'),
  onSnapshot: (callback: (snapshot: PlayerDisplaySnapshot) => void): (() => void) => {
    const handler = (_event: unknown, snapshot: PlayerDisplaySnapshot): void => callback(snapshot)
    ipcRenderer.on('player-display:snapshot', handler)
    return () => ipcRenderer.removeListener('player-display:snapshot', handler)
  }
}

contextBridge.exposeInMainWorld('playerScreen', playerScreen)
