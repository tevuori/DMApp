import { EventEmitter } from 'events'
import type { BrowserWindow } from 'electron'
import type { TranscriptSegment } from '../../shared/types'

const bus = new EventEmitter()
const windows = new Set<BrowserWindow>()
export function registerAssistantWindow(window: BrowserWindow): void {
  windows.add(window)
  window.once('closed', () => windows.delete(window))
}
export function isAssistantWindow(id: number): boolean {
  return [...windows].some(w => !w.isDestroyed() && w.webContents.id === id)
}
export function broadcastAssistant(channel: string, value: unknown): void {
  for (const window of windows) if (!window.isDestroyed()) window.webContents.send(channel, value)
}
export function publishTranscript(segment: TranscriptSegment): void {
  broadcastAssistant('assistant:segment', segment)
  bus.emit('segment', segment)
}
export function onTranscript(listener: (segment: TranscriptSegment) => void): () => void {
  bus.on('segment', listener)
  return () => { bus.off('segment', listener) }
}
