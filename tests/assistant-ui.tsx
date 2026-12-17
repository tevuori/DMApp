import React from 'react'
import '../src/renderer/src/styles.css'
import { createRoot } from 'react-dom/client'
import { AssistantPanel } from '../src/renderer/src/components/AssistantPanel'

const listeners: Record<string, (value: any) => void> = {}
const segment = (id: number) => ({ id, source: 'mic', t0: id, t1: id + 1, text: `Věta číslo ${id}`, wall: new Date().toISOString() })
let rows = Array.from({ length: 30 }, (_, i) => segment(i + 1))
const subscribe = (name: string) => (cb: (value: any) => void) => { listeners[name] = cb; return () => { delete listeners[name] } }
Object.assign(window, { api: {
  assistantStatus: async () => ({ state: 'ready', sources: { mic: 'up', sys: 'off' } }),
  listPcs: async () => [],
  assistantSegments: async () => rows,
  assistantHints: async () => [],
  assistantContinuous: async () => null,
  onAssistantSegment: subscribe('segment'),
  onAssistantStatus: subscribe('status'),
  onAssistantHint: subscribe('hint'),
  onAssistantHintBusy: subscribe('busy'),
  onAssistantContinuous: subscribe('continuous'),
  assistantClearTranscript: async (_campaign: string, throughId: number) => { rows = rows.filter((r) => r.id > throughId); return true },
  assistantHint: async () => {
    listeners.busy(true)
    listeners.hint({ id: Date.now(), campaign: 'test', session_id: 1, kind: 'advice', content: 'Další nápověda', created_at: new Date().toISOString(), status: 'new', actions: '[]', suggestions_json: '[]' })
    listeners.busy(false)
    return { ok: true }
  }
}, emitSegment: (id: number) => { const row = segment(id); rows.push(row); listeners.segment(row) } })
createRoot(document.getElementById('root')!).render(<AssistantPanel campaignId="test" fileRel={null} />)
