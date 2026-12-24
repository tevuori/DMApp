import { useCallback, useEffect, useRef, useState } from 'react'
import type { StickyNote } from '../../../shared/types'

interface Props {
  campaignId: string | null
  fileRel: string | null
}

const COLORS = ['yellow', 'pink', 'blue', 'green'] as const

/**
 * Free-form sticky notes pinned over the document. Campaign-wide notes
 * (fileRel '') follow the DM across documents of the same campaign.
 */
export function StickyNotes({ campaignId, fileRel }: Props): React.JSX.Element | null {
  const [notes, setNotes] = useState<StickyNote[]>([])
  const [collapsed, setCollapsed] = useState(true)
  const [draft, setDraft] = useState('')
  const [color, setColor] = useState<string>('yellow')
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const reload = useCallback(() => {
    if (!campaignId || !fileRel) {
      setNotes([])
      return
    }
    void window.api.stickyList(campaignId, fileRel).then(setNotes)
  }, [campaignId, fileRel])

  useEffect(reload, [reload])

  // Ctrl+Shift+S-note hotkey arrives as a DOM event from App so the shortcut
  // works regardless of which panel has focus
  useEffect(() => {
    const open = (): void => {
      setCollapsed(false)
      setTimeout(() => inputRef.current?.focus(), 60)
    }
    window.addEventListener('dmapp:sticky-new', open)
    return () => window.removeEventListener('dmapp:sticky-new', open)
  }, [])

  if (!campaignId || !fileRel) return null

  const add = async (): Promise<void> => {
    if (!draft.trim()) return
    await window.api.stickyAdd(campaignId, fileRel, draft, color)
    setDraft('')
    reload()
  }

  return (
    <div className="sticky-board" aria-label="Nálepky">
      <div className="sticky-head">
        <button
          type="button"
          className="ghost small-btn"
          title="Nálepky — rychlé poznámky připnuté nad dokumentem (Ctrl+Shift+L)"
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? '▸' : '▾'} 🗒 {notes.length > 0 && `(${notes.length})`}
        </button>
      </div>
      {!collapsed && (
        <>
          {notes.map((n) => (
            <div key={n.id} className={`sticky-note sticky-${n.color}`}>
              <button
                type="button"
                className="sticky-del"
                title="Smazat nálepku"
                onClick={() => void window.api.stickyDelete(n.id).then(reload)}
              >
                ✕
              </button>
              <span className="sticky-text">{n.text}</span>
              {n.fileRel === '' && <span className="sticky-scope" title="celá kampaň">☰</span>}
            </div>
          ))}
          <div className="sticky-add">
            <textarea
              ref={inputRef}
              rows={2}
              placeholder="nová nálepka… (Enter = přidat)"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void add()
                }
              }}
            />
            <div className="sticky-add-row">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`sticky-color sticky-${c} ${color === c ? 'active' : ''}`}
                  title={c}
                  onClick={() => setColor(c)}
                />
              ))}
              <button type="button" className="small-btn" disabled={!draft.trim()} onClick={() => void add()}>
                +
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
