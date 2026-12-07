import { useEffect, useMemo, useRef, useState } from 'react'
import type { AudioFile } from '../../../shared/types'
import { extractSoundtrack, groupSoundtracks } from '../lib/audio'
import { dfileUrl } from '../lib/dfile'

interface Props {
  campaignId: string | null
  docContent: string
}

function fmtSize(bytes: number): string {
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} kB`
}

export function AudioPanel({ campaignId, docContent }: Props): React.JSX.Element {
  const [files, setFiles] = useState<AudioFile[]>([])
  const [selected, setSelected] = useState<AudioFile | null>(null)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const audioRef = useRef<HTMLAudioElement>(null)

  useEffect(() => {
    setSelected(null)
    setFiles([])
    if (campaignId) {
      window.api.listAudio(campaignId).then(setFiles).catch((err) => setError(String(err)))
    }
  }, [campaignId])

  useEffect(() => {
    if (!selected || !audioRef.current) return
    audioRef.current.load()
    void audioRef.current.play().catch(() => {
      // Chromium may require one more explicit user gesture; controls remain usable.
    })
  }, [selected])

  const tracks = useMemo(() => extractSoundtrack(docContent), [docContent])
  const groups = useMemo(() => groupSoundtracks(tracks), [tracks])

  const visibleFiles = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return files
    return files.filter((f) => `${f.dir}/${f.name}`.toLowerCase().includes(q))
  }, [files, filter])

  const byDir = useMemo(() => {
    const m = new Map<string, AudioFile[]>()
    for (const f of visibleFiles) {
      const arr = m.get(f.dir) ?? []
      arr.push(f)
      m.set(f.dir, arr)
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b, 'cs'))
  }, [visibleFiles])

  return (
    <div className="audio-panel">
      <h4 className="panel-h">Soundtrack presetové scény</h4>
      {groups.length > 0 ? (
        groups.map((group) => (
          <div key={group.scene} className="audio-preset">
            <div className="audio-preset-title">♫ {group.scene}</div>
            <div className="audio-preset-links">
              {group.urls.map((url, index) => (
                <a key={url + index} href={url} target="_blank" rel="noreferrer" className="chip">
                  Spotify {group.urls.length > 1 ? index + 1 : '▶'}
                </a>
              ))}
            </div>
          </div>
        ))
      ) : (
        <p className="muted small">V otevřeném dokumentu nejsou Spotify odkazy.</p>
      )}

      <h4 className="panel-h">Lokální ambient / playlist</h4>
      {!campaignId && <p className="muted">Vyber kampaň.</p>}
      {campaignId && (
        <>
          <input
            className="audio-filter"
            placeholder="Filtrovat složku nebo soubor…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {selected && (
            <div className="audio-player">
              <div className="audio-now" title={selected.rel}>♪ {selected.name}</div>
              <audio ref={audioRef} controls preload="metadata" src={dfileUrl(selected.abs)} />
            </div>
          )}
          {byDir.map(([dir, dirFiles]) => (
            <div key={dir || '(root)'} className="audio-dir">
              <div className="audio-dir-name">{dir || 'kořen kampaně'}</div>
              {dirFiles.map((file) => (
                <button
                  key={file.rel}
                  className={`audio-file ${selected?.rel === file.rel ? 'active' : ''}`}
                  title={`${file.rel} · ${fmtSize(file.size)}`}
                  onClick={() => setSelected(file)}
                >
                  ▶ {file.name}
                  <span>{fmtSize(file.size)}</span>
                </button>
              ))}
            </div>
          ))}
          {files.length === 0 && (
            <p className="muted small">
              Žádné lokální audio (.mp3, .ogg, .wav, .m4a, .flac, .opus) v adresáři kampaně.
            </p>
          )}
          {files.length > 0 && visibleFiles.length === 0 && (
            <p className="muted small">Filtru nic neodpovídá.</p>
          )}
        </>
      )}
      {error && <p className="error small">⚠ {error}</p>}
    </div>
  )
}
