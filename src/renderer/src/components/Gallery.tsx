import { useEffect, useMemo, useState } from 'react'
import type { GalleryImage, GalleryScan } from '../../../shared/types'
import { dfileUrl } from '../lib/dfile'
import { slugify } from '../lib/markdown'

interface Props {
  campaignId: string
  /** open a file; optional anchor scrolls to a heading inside markdown docs */
  onOpenFile: (campId: string, rel: string, anchor?: string) => void
  onShowPlayer: (campId: string, rel: string, title: string) => void
}

function fmtSize(bytes: number): string {
  if (bytes > 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes > 1000) return `${Math.round(bytes / 1000)} kB`
  return `${bytes} B`
}

export function Gallery({ campaignId, onOpenFile, onShowPlayer }: Props): React.JSX.Element {
  const [scan, setScan] = useState<GalleryScan | null>(null)
  const [filter, setFilter] = useState<string>('all')
  const [sel, setSel] = useState<GalleryImage | null>(null)

  useEffect(() => {
    setScan(null)
    setSel(null)
    window.api.listGallery(campaignId).then(setScan)
  }, [campaignId])

  const dirs = useMemo(
    () => [...new Set((scan?.images ?? []).map((i) => i.dir))].sort(),
    [scan]
  )
  const visible = useMemo(() => {
    const imgs = scan?.images ?? []
    if (filter === 'all') return imgs
    if (filter === 'orphan') return imgs.filter((i) => i.refs.length === 0)
    return imgs.filter((i) => i.dir === filter)
  }, [scan, filter])
  const orphans = scan?.images.filter((i) => i.refs.length === 0).length ?? 0

  if (!scan) return <p className="muted" style={{ padding: 24 }}>Načítám galerii…</p>
  if (scan.images.length === 0)
    return <p className="muted" style={{ padding: 24 }}>Kampaň nemá žádné obrázky.</p>

  return (
    <div className="gallery">
      <div className="gallery-filters">
        <button className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
          Vše ({scan.images.length})
        </button>
        {dirs.map((d) => (
          <button
            key={d}
            className={`chip ${filter === d ? 'active' : ''}`}
            onClick={() => setFilter(d)}
          >
            {d || '(root)'} ({scan.images.filter((i) => i.dir === d).length})
          </button>
        ))}
        {orphans > 0 && (
          <button
            className={`chip ${filter === 'orphan' ? 'active' : ''}`}
            onClick={() => setFilter('orphan')}
            title="Obrázky, na které neodkazuje žádný markdown dokument"
          >
            Bez reference ({orphans})
          </button>
        )}
      </div>
      <div className="gallery-grid">
        {visible.map((img) => (
          <div
            key={img.rel}
            className={`gallery-card ${sel?.rel === img.rel ? 'active' : ''}`}
            onClick={() => setSel(sel?.rel === img.rel ? null : img)}
          >
            <img src={dfileUrl(img.abs)} alt={img.name} loading="lazy" />
            <div className="gallery-card-body">
              <div className="gallery-name" title={img.rel}>
                {img.name}
              </div>
              <div className="muted small">
                {img.dir || '(root)'} · {fmtSize(img.size)}
              </div>
              {img.refs.length === 0 ? (
                <div className="gallery-orphan muted small">bez reference v dokumentech</div>
              ) : (
                <div className="gallery-refs">
                  {img.refs.map((r, i) => (
                    <button
                      key={i}
                      className="ghost small-btn"
                      title={r.file}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenFile(campaignId, r.file, r.heading ? slugify(r.heading) : undefined)
                      }}
                    >
                      → {r.file.split('/').pop()}
                      {r.heading ? ` — ${r.heading}` : ''}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="gallery-card-actions">
              {!img.name.toLowerCase().endsWith('.svg') && (
                <button
                  className="small-btn"
                  onClick={(e) => {
                    e.stopPropagation()
                    onShowPlayer(campaignId, img.rel, img.name)
                  }}
                  title="Zobrazit tento obrázek na oddělené obrazovce pro hráče"
                >
                  Zobrazit hráčům
                </button>
              )}
              <button
                className="ghost small-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenFile(campaignId, img.rel)
                }}
              >
                Otevřít
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
