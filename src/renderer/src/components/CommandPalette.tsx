import { useEffect, useMemo, useRef, useState } from 'react'
import { fuzzyFilter } from '../lib/fuzzy'

export interface PaletteEntry {
  id: string
  kind: 'file' | 'scene' | 'npc' | 'monster' | 'action'
  title: string
  subtitle?: string
  keywords?: string
  action: () => void
}

interface Props {
  entries: PaletteEntry[]
  loading?: boolean
  onClose: () => void
}

const KIND_LABEL: Record<PaletteEntry['kind'], string> = {
  file: 'Soubor',
  scene: 'Scéna',
  npc: 'NPC',
  monster: 'Monstrum',
  action: 'Akce'
}

const KIND_ICON: Record<PaletteEntry['kind'], string> = {
  file: '📄',
  scene: '🎬',
  npc: '👤',
  monster: '👹',
  action: '⚡'
}

export function CommandPalette({ entries, loading, onClose }: Props): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const ranked = useMemo(
    () =>
      fuzzyFilter(entries, query, (entry) => [entry.title, entry.subtitle ?? '', entry.keywords ?? ''], 40),
    [entries, query]
  )

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    setSelected(0)
  }, [query, entries.length])

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-palette-index="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const run = (index: number): void => {
    const entry = ranked[index]?.item
    if (!entry) return
    onClose()
    // close first, then navigate/roll/focus — keeps focus behavior predictable
    setTimeout(() => entry.action(), 0)
  }

  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Hledat soubory, scény, NPC, monstra nebo akce…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              onClose()
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSelected((i) => Math.min(Math.max(0, ranked.length - 1), i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSelected((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              run(selected)
            }
          }}
        />
        <div className="palette-results" ref={listRef}>
          {ranked.map(({ item }, index) => (
            <button
              key={item.id}
              data-palette-index={index}
              className={`palette-item ${index === selected ? 'selected' : ''}`}
              onMouseEnter={() => setSelected(index)}
              onClick={() => run(index)}
            >
              <span className="palette-icon">{KIND_ICON[item.kind]}</span>
              <span className="palette-text">
                <span className="palette-title">{item.title}</span>
                {item.subtitle && <span className="palette-subtitle">{item.subtitle}</span>}
              </span>
              <span className="palette-kind">{KIND_LABEL[item.kind]}</span>
            </button>
          ))}
          {ranked.length === 0 && (
            <p className="muted palette-empty">
              Nic nenalezeno. Zkus kratší dotaz{loading ? ' — index se ještě načítá.' : '.'}
            </p>
          )}
          {loading && ranked.length > 0 && (
            <p className="muted small palette-loading">Načítám index NPC, scén a monster…</p>
          )}
        </div>
        <div className="palette-footer muted small">↑↓ výběr · Enter otevřít/spustit · Esc zavřít</div>
      </div>
    </div>
  )
}
