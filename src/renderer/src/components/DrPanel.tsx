import { useEffect, useMemo, useRef, useState } from 'react'
import type { GalleryScan } from '../../../shared/types'
import type {
  DrConnectionStatus,
  DrFogMode,
  DrFogRectInput,
  DrGridConfig,
  DrMapDetail,
  DrMapSummary,
  DrShareMode,
  DrToken,
  DrTokenPatch
} from '../../../shared/dr'
import { bestDrMapMatchesByPath, matchMarkdownToDrMaps } from '../../../shared/drMapMatching'
import { drTokenGridPosition } from '../../../shared/drPayloads'

interface Props {
  campaignId: string | null
  docContent: string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function asHexColor(color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '#888888'
}

function fmtTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function gridPositionLabel(token: DrToken, grid: DrGridConfig | null): string {
  if (!grid) return `${Math.round(token.x)}, ${Math.round(token.y)} px`
  const pos = drTokenGridPosition(token, grid)
  // DR grid offsets are line positions while token x/y is its center. For the
  // DM a 1-based cell address is much less confusing than fractional lines.
  const column = Math.floor(pos.column) + 1
  const row = Math.floor(pos.row) + 1
  return `pole ${column}, ${row}`
}

function normalizeSharePath(input: string, campaignId: string | null): string {
  const trimmed = input.trim()
  if (!trimmed || trimmed.startsWith('/')) return trimmed
  if (!campaignId || campaignId === '.') return trimmed
  return trimmed.startsWith(`${campaignId}/`) ? trimmed : `${campaignId}/${trimmed}`
}

function modeLabel(mode: DrFogMode | 'send'): string {
  if (mode === 'reveal') return 'odkrytí'
  if (mode === 'shroud') return 'zahalení'
  return 'odeslání'
}

export function DrPanel({ campaignId, docContent }: Props): React.JSX.Element {
  const [status, setStatus] = useState<DrConnectionStatus | null>(null)
  const [maps, setMaps] = useState<DrMapSummary[]>([])
  const [selectedMapId, setSelectedMapIdState] = useState<string | null>(null)
  const [detail, setDetail] = useState<DrMapDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [gallery, setGallery] = useState<GalleryScan | null>(null)
  const [sharePath, setSharePath] = useState('')
  const [shareTitle, setShareTitle] = useState('')
  const [shareMode, setShareMode] = useState<DrShareMode>('chat')
  const [labelDrafts, setLabelDrafts] = useState<Record<string, string>>({})
  const [colorDrafts, setColorDrafts] = useState<Record<string, string>>({})
  const [rectUnits, setRectUnits] = useState<'grid' | 'image'>('grid')
  const [rectX, setRectX] = useState('1')
  const [rectY, setRectY] = useState('1')
  const [rectW, setRectW] = useState('4')
  const [rectH, setRectH] = useState('4')
  const [scenesOpen, setScenesOpen] = useState(true)

  const selectedMapIdRef = useRef<string | null>(null)
  const refreshSeq = useRef(0)
  const detailSeq = useRef(0)
  const busyRef = useRef(false)

  const setSelectedMapId = (id: string | null): void => {
    selectedMapIdRef.current = id
    setSelectedMapIdState(id)
  }

  async function loadMapDetail(mapId: string): Promise<void> {
    const seq = ++detailSeq.current
    setDetailLoading(true)
    try {
      const res = await window.api.drGetMap(mapId)
      if (seq !== detailSeq.current) return
      if (res.ok) setDetail(res.data)
      else {
        setDetail(null)
        setError(res.error)
      }
    } catch (err) {
      if (seq === detailSeq.current) {
        setDetail(null)
        setError(errorText(err))
      }
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false)
    }
  }

  async function refreshAll(preferredMapId?: string, quiet = false): Promise<void> {
    const seq = ++refreshSeq.current
    if (!quiet) {
      setLoading(true)
      setError('')
    }
    try {
      const statusRes = await window.api.drStatus()
      if (seq !== refreshSeq.current) return
      if (!statusRes.ok) {
        setStatus(null)
        setMaps([])
        setDetail(null)
        setError(statusRes.error)
        return
      }
      setStatus(statusRes.data)

      const listRes = await window.api.drListMaps()
      if (seq !== refreshSeq.current) return
      if (!listRes.ok) {
        setMaps([])
        setDetail(null)
        setError(listRes.error)
        return
      }
      setMaps(listRes.data)

      const current = selectedMapIdRef.current
      const active = statusRes.data.activeMapId
      const target =
        preferredMapId && listRes.data.some((map) => map.id === preferredMapId)
          ? preferredMapId
          : current && listRes.data.some((map) => map.id === current)
            ? current
            : active && listRes.data.some((map) => map.id === active)
              ? active
              : (listRes.data[0]?.id ?? null)
      setSelectedMapId(target)
      if (target) await loadMapDetail(target)
      else setDetail(null)
    } catch (err) {
      if (seq === refreshSeq.current) setError(errorText(err))
    } finally {
      if (seq === refreshSeq.current) setLoading(false)
    }
  }

  useEffect(() => {
    void refreshAll()
    // initial live-cockpit load only; retest is explicit so a flaky network does not loop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setGallery(null)
    if (!campaignId) return
    window.api
      .listGallery(campaignId)
      .then(setGallery)
      .catch(() => setGallery(null))
  }, [campaignId])

  async function run<T>(
    key: string,
    action: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>,
    onSuccess?: (data: T) => void
  ): Promise<T | null> {
    if (busyRef.current) return null
    busyRef.current = true
    setBusy(key)
    setError('')
    setNotice('')
    try {
      const res = await action()
      if (!res.ok) {
        setError(res.error)
        return null
      }
      onSuccess?.(res.data)
      return res.data
    } catch (err) {
      setError(errorText(err))
      return null
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function selectMap(mapId: string): Promise<void> {
    setSelectedMapId(mapId)
    if (detail?.id !== mapId) await loadMapDetail(mapId)
  }

  async function activateMap(mapId: string): Promise<void> {
    const result = await run(`activate:${mapId}`, () => window.api.drSetActiveMap(mapId))
    if (result) {
      setNotice('Mapa je aktivní pro hráče.')
      await refreshAll(mapId, true)
    }
  }

  async function hideActiveMap(): Promise<void> {
    const result = await run('hide-map', () => window.api.drSetActiveMap(null))
    if (result) {
      setNotice('Aktivní mapa je skrytá.')
      await refreshAll(selectedMapIdRef.current ?? undefined, true)
    }
  }

  async function patchToken(token: DrToken, patch: DrTokenPatch): Promise<void> {
    if (!detail) return
    const updated = await run(`token:${token.id}`, () => window.api.drUpdateToken(detail.id, token.id, patch))
    if (updated) {
      if (selectedMapIdRef.current === detail.id) setDetail(updated)
      setLabelDrafts((prev) => {
        const next = { ...prev }
        delete next[token.id]
        return next
      })
      setColorDrafts((prev) => {
        const next = { ...prev }
        delete next[token.id]
        return next
      })
    }
  }

  async function saveTokenLabel(token: DrToken): Promise<void> {
    const label = labelDrafts[token.id]
    if (label === undefined || label === token.label) return
    await patchToken(token, { label })
  }

  async function saveTokenColor(token: DrToken): Promise<void> {
    const color = colorDrafts[token.id]
    if (!color || color.toLowerCase() === token.color.toLowerCase()) return
    await patchToken(token, { color })
  }

  async function nudgeToken(token: DrToken, dx: number, dy: number): Promise<void> {
    if (!detail?.grid) return
    const updated = await run(`move:${token.id}`, () => window.api.drMoveToken(detail.id, token.id, dx, dy, 'grid'))
    if (updated && selectedMapIdRef.current === detail.id) setDetail(updated)
  }

  async function pingToken(token: DrToken): Promise<void> {
    if (!detail) return
    const sent = await run(`ping:${token.id}`, () => window.api.drPingToken(detail.id, token.id))
    if (sent) setNotice(`Ping odeslán na token ${token.label || token.id}.`)
  }

  const sceneMatches = useMemo(() => {
    if (!docContent.trim() || !maps.length) return []
    const matches = matchMarkdownToDrMaps(
      docContent,
      maps.map((map) => ({ id: map.id, title: map.title }))
    )
    return bestDrMapMatchesByPath(matches).slice(0, 12)
  }, [docContent, maps])

  const shareAssets = useMemo(() => {
    return (gallery?.images ?? []).filter((image) => !image.name.toLowerCase().endsWith('.svg'))
  }, [gallery])

  async function uploadShareImage(): Promise<void> {
    const path = normalizeSharePath(sharePath, campaignId)
    if (!path) {
      setError('Zadej cestu k obrázku nebo vyber asset kampaně.')
      return
    }
    const result = await run('share-image', () =>
      window.api.drUploadShareImage({
        path,
        mode: shareMode,
        title: shareTitle.trim() || undefined
      })
    )
    if (result) {
      const target = result.shared.includes('chat') && result.shared.includes('splash') ? 'do chatu i na splash' : result.shared.includes('chat') ? 'do chatu' : 'na splash'
      setNotice(`Obrázek „${result.title}“ byl nahrán a sdílen ${target}.`)
    }
  }

  async function uniformFog(mode: DrFogMode): Promise<void> {
    if (!detail) return
    const result = await run(`fog:${mode}`, () => window.api.drFogUniform(detail.id, mode))
    if (result) {
      setNotice(`Pracovní fog: ${modeLabel(mode)}. Hráčům se změna projeví až po odeslání.`)
      await refreshAll(detail.id, true)
    }
  }

  async function sendFog(): Promise<void> {
    if (!detail) return
    const result = await run('fog:send', () => window.api.drFogSend(detail.id))
    if (result) {
      setNotice('Fog byl odeslán hráčům. Dungeon Revealer zároveň aktivoval tuto mapu.')
      await refreshAll(detail.id, true)
    }
  }

  function parseRectangle(): DrFogRectInput | null {
    const x = Number(rectX.replace(',', '.'))
    const y = Number(rectY.replace(',', '.'))
    const width = Number(rectW.replace(',', '.'))
    const height = Number(rectH.replace(',', '.'))
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      setError('Obdélník musí mít platné souřadnice a kladnou velikost.')
      return null
    }
    if (rectUnits === 'grid' && (x < 1 || y < 1)) {
      setError('U gridu se sloupce a řádky zadávají od 1.')
      return null
    }
    if (rectUnits === 'image' && (x < 0 || y < 0)) {
      setError('Pixelové souřadnice začínají od 0.')
      return null
    }
    return {
      x: rectUnits === 'grid' ? x - 1 : x,
      y: rectUnits === 'grid' ? y - 1 : y,
      width,
      height,
      units: rectUnits
    }
  }

  async function rectangleFog(mode: DrFogMode): Promise<void> {
    if (!detail) return
    const rect = parseRectangle()
    if (!rect) return
    const result = await run(`fog-rect:${mode}`, () => window.api.drFogRect(detail.id, rect, mode))
    if (result) {
      setNotice(`Obdélníkové ${modeLabel(mode)} je uložené v pracovním fogu. Hráčům ho pošle tlačítko Odeslat.`)
      await refreshAll(detail.id, true)
    }
  }

  const activeMap = maps.find((map) => map.isActive) ?? null
  const isBusy = busy !== null
  const statusTone = status?.ok && status.socketOk ? 'ok' : status?.ok ? 'warn' : 'bad'

  return (
    <div className="dr-panel">
      <div className={`dr-status-card ${statusTone}`}>
        <div className="dr-status-head">
          <strong>Dungeon Revealer</strong>
          <span className={`dr-pill ${statusTone}`}>{status?.ok ? 'připojeno' : loading ? 'testuji…' : 'není připojeno'}</span>
          <button className="small-btn" type="button" onClick={() => void refreshAll()} disabled={loading || isBusy}>
            {loading ? 'Testuji…' : 'Retest'}
          </button>
        </div>
        {status ? (
          <div className="dr-status-grid">
            <span>URL</span>
            <a href={status.baseUrl} target="_blank" rel="noreferrer">{status.baseUrl}</a>
            <span>Hráči</span>
            <span className="dr-copy-line">
              <a href={status.playerUrl} target="_blank" rel="noreferrer">{status.playerUrl}</a>
              <button
                className="small-btn"
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(status.playerUrl)
                    .then(() => setNotice('URL pro hráče zkopírovaná.'))
                    .catch(() => setError('Nepodařilo se zkopírovat URL pro hráče.'))
                }}
              >
                Kopírovat
              </button>
            </span>
            <span>Role</span>
            <span>{status.role ?? 'neznámá'}</span>
            <span>Socket</span>
            <span>
              {status.socketOk ? `OK · ${status.usersCount} připojených` : 'nedostupný'}
              {status.socketError ? ` — ${status.socketError}` : ''}
            </span>
            <span>Test</span>
            <span>{fmtTime(status.checkedAt)}</span>
          </div>
        ) : (
          <p className="muted small">Zatím neproběhl úspěšný test připojení.</p>
        )}
      </div>

      {error && <p className="error small">{error}</p>}
      {notice && <p className="dr-notice small">{notice}</p>}

      {sceneMatches.length > 0 && (
        <details className="dr-scenes" open={scenesOpen} onToggle={(event) => setScenesOpen(event.currentTarget.open)}>
          <summary>Mapy scén z dokumentu ({sceneMatches.length})</summary>
          {sceneMatches.map((match) => {
            const scene = match.reference.sceneNumber
              ? `${match.reference.sceneNumber}. ${match.reference.sceneTitle ?? ''}`
              : (match.reference.heading ?? match.reference.fileName)
            return (
              <div key={`${match.reference.path}:${match.reference.line}`} className="dr-scene-row">
                <div className="dr-scene-text" title={match.reference.path}>
                  <strong>{scene}</strong>
                  <span className="muted">{match.reference.fileName}</span>
                </div>
                {match.mapId ? (
                  <>
                    <span className="dr-confidence" title={match.mapTitle ?? ''}>{Math.round(match.confidence * 100)} %</span>
                    <button className="small-btn" type="button" onClick={() => void selectMap(match.mapId!)} disabled={isBusy}>
                      Vybrat
                    </button>
                    <button className="small-btn" type="button" onClick={() => void activateMap(match.mapId!)} disabled={isBusy}>
                      Aktivovat
                    </button>
                  </>
                ) : (
                  <span className="muted small">{match.ambiguous ? 'nejednoznačné' : 'bez shody'}</span>
                )}
              </div>
            )
          })}
        </details>
      )}

      <div className="dr-section-head">
        <h4 className="panel-h">Mapy</h4>
        {activeMap && (
          <button className="small-btn danger" type="button" onClick={() => void hideActiveMap()} disabled={isBusy}>
            Skrýt aktivní
          </button>
        )}
      </div>
      <div className="dr-map-list">
        {maps.map((map) => (
          <div key={map.id} className={`dr-map-row ${selectedMapId === map.id ? 'selected' : ''}`}>
            <button className="dr-map-main" type="button" onClick={() => void selectMap(map.id)} title={map.title} disabled={isBusy}>
              <span className={`dr-active-dot ${map.isActive ? 'on' : ''}`} aria-label={map.isActive ? 'aktivní' : 'neaktivní'} />
              <span className="dr-map-title">{map.title}</span>
              <span className="muted small">{map.tokenCount} tok.</span>
            </button>
            {!map.isActive && (
              <button className="small-btn" type="button" onClick={() => void activateMap(map.id)} disabled={isBusy}>
                Aktivovat
              </button>
            )}
          </div>
        ))}
        {!loading && maps.length === 0 && <p className="muted small">Žádné mapy nebo server není dostupný.</p>}
      </div>

      <h4 className="panel-h">Detail mapy</h4>
      {detailLoading && <p className="muted small">Načítám detail…</p>}
      {!detail && !detailLoading && <p className="muted small">Vyber mapu.</p>}
      {detail && (
        <div className="dr-detail">
          <div className="dr-detail-head">
            <div>
              <strong>{detail.title}</strong>
              <div className="muted small">
                {detail.isActive ? 'aktivní' : 'neaktivní'} · grid {detail.grid ? `${detail.grid.columnWidth}×${detail.grid.columnHeight}px` : 'bez gridu'} · fog {detail.hasFogProgress ? 'pracovní' : 'žádný'}/{detail.hasFogLive ? 'live' : 'bez live'}
              </div>
            </div>
            {!detail.isActive && (
              <button className="small-btn" type="button" onClick={() => void activateMap(detail.id)} disabled={isBusy}>
                Aktivovat
              </button>
            )}
          </div>

          <h4 className="panel-h">Tokeny ({detail.tokens.length})</h4>
          <div className="dr-token-list">
            {detail.tokens.length === 0 && <p className="muted small">Mapa nemá žádné tokeny.</p>}
            {detail.tokens.map((token) => {
              const tokenBusy = busy === `token:${token.id}` || busy === `move:${token.id}` || busy === `ping:${token.id}`
              const label = labelDrafts[token.id] ?? token.label
              const color = colorDrafts[token.id] ?? asHexColor(token.color)
              return (
                <div key={token.id} className="dr-token">
                  <div className="dr-token-top">
                    <input
                      className="dr-token-label"
                      value={label}
                      maxLength={120}
                      placeholder="bez popisku"
                      disabled={tokenBusy || isBusy}
                      onChange={(event) => setLabelDrafts((prev) => ({ ...prev, [token.id]: event.target.value }))}
                      onBlur={() => void saveTokenLabel(token)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                    />
                    <input
                      className="dr-token-color"
                      type="color"
                      value={color}
                      title="Barva tokenu"
                      disabled={tokenBusy || isBusy}
                      onChange={(event) => setColorDrafts((prev) => ({ ...prev, [token.id]: event.target.value }))}
                      onBlur={() => void saveTokenColor(token)}
                    />
                  </div>
                  <div className="muted small dr-token-pos" title={`${token.x}, ${token.y} px`}>
                    {gridPositionLabel(token, detail.grid)}
                  </div>
                  <div className="dr-token-actions">
                    <button
                      type="button"
                      className={`small-btn ${token.isVisibleForPlayers ? 'active' : ''}`}
                      disabled={tokenBusy || isBusy}
                      onClick={() => void patchToken(token, { isVisibleForPlayers: !token.isVisibleForPlayers })}
                    >
                      {token.isVisibleForPlayers ? 'Viditelný' : 'Skrytý'}
                    </button>
                    <button
                      type="button"
                      className={`small-btn ${token.isLocked ? 'active' : ''}`}
                      disabled={tokenBusy || isBusy}
                      onClick={() => void patchToken(token, { isLocked: !token.isLocked })}
                    >
                      {token.isLocked ? 'Zamčený' : 'Odemčený'}
                    </button>
                    <button
                      type="button"
                      className={`small-btn ${token.isMovableByPlayers ? 'active' : ''}`}
                      disabled={tokenBusy || isBusy}
                      onClick={() => void patchToken(token, { isMovableByPlayers: !token.isMovableByPlayers })}
                    >
                      Pohyb hráči
                    </button>
                    <button type="button" className="small-btn" disabled={tokenBusy || isBusy} onClick={() => void pingToken(token)}>
                      Ping
                    </button>
                  </div>
                  <div className="dr-nudge" aria-label="Posun tokenu o jedno políčko">
                    <button type="button" className="small-btn" disabled={!detail.grid || tokenBusy || isBusy} onClick={() => void nudgeToken(token, -1, 0)}>←</button>
                    <button type="button" className="small-btn" disabled={!detail.grid || tokenBusy || isBusy} onClick={() => void nudgeToken(token, 0, -1)}>↑</button>
                    <button type="button" className="small-btn" disabled={!detail.grid || tokenBusy || isBusy} onClick={() => void nudgeToken(token, 0, 1)}>↓</button>
                    <button type="button" className="small-btn" disabled={!detail.grid || tokenBusy || isBusy} onClick={() => void nudgeToken(token, 1, 0)}>→</button>
                    {!detail.grid && <span className="muted small">posun vyžaduje grid</span>}
                  </div>
                </div>
              )
            })}
          </div>

          <h4 className="panel-h">Fog of war</h4>
          <div className="dr-fog-actions">
            <button type="button" onClick={() => void uniformFog('reveal')} disabled={isBusy}>Odkrýt vše</button>
            <button type="button" onClick={() => void uniformFog('shroud')} disabled={isBusy}>Zahalit vše</button>
            <button type="button" className="dr-send" onClick={() => void sendFog()} disabled={isBusy}>Odeslat hráčům</button>
          </div>
          <p className="muted small">Odkrytí/zahalení upravuje pracovní fog DM. Teprve „Odeslat hráčům“ publikuje live fog a aktivuje mapu.</p>

          <div className="dr-rect-box">
            <div className="dr-rect-head">
              <span>Obdélníková oblast</span>
              <span className="dr-unit-switch">
                <button type="button" className={`chip ${rectUnits === 'grid' ? 'active' : ''}`} onClick={() => setRectUnits('grid')}>grid</button>
                <button type="button" className={`chip ${rectUnits === 'image' ? 'active' : ''}`} onClick={() => setRectUnits('image')}>px</button>
              </span>
            </div>
            <div className="dr-rect-grid">
              <label>{rectUnits === 'grid' ? 'sloupec od 1' : 'x px'}
                <input value={rectX} inputMode="decimal" onChange={(event) => setRectX(event.target.value)} />
              </label>
              <label>{rectUnits === 'grid' ? 'řádek od 1' : 'y px'}
                <input value={rectY} inputMode="decimal" onChange={(event) => setRectY(event.target.value)} />
              </label>
              <label>{rectUnits === 'grid' ? 'šířka polí' : 'šířka px'}
                <input value={rectW} inputMode="decimal" onChange={(event) => setRectW(event.target.value)} />
              </label>
              <label>{rectUnits === 'grid' ? 'výška polí' : 'výška px'}
                <input value={rectH} inputMode="decimal" onChange={(event) => setRectH(event.target.value)} />
              </label>
            </div>
            <div className="dr-fog-actions">
              <button type="button" className="small-btn" onClick={() => void rectangleFog('reveal')} disabled={isBusy}>Odkrýt oblast</button>
              <button type="button" className="small-btn" onClick={() => void rectangleFog('shroud')} disabled={isBusy}>Zahalit oblast</button>
            </div>
          </div>
        </div>
      )}

      <h4 className="panel-h">Handout / obrázek</h4>
      <div className="dr-share-box">
        <select
          value=""
          onChange={(event) => {
            if (event.target.value) setSharePath(event.target.value)
          }}
        >
          <option value="">Vyber asset kampaně…</option>
          {shareAssets.map((image) => (
            <option key={image.rel} value={image.rel}>
              {image.rel}
            </option>
          ))}
        </select>
        <input
          placeholder={campaignId && campaignId !== '.' ? `${campaignId}/maps/handout.png nebo /abs/cesta.png` : 'maps/handout.png nebo /abs/cesta.png'}
          value={sharePath}
          onChange={(event) => setSharePath(event.target.value)}
        />
        <input
          placeholder="Název v knihovně DR (nepovinný)"
          value={shareTitle}
          maxLength={120}
          onChange={(event) => setShareTitle(event.target.value)}
        />
        <div className="dr-share-modes">
          {(['chat', 'splash', 'both'] as const).map((mode) => (
            <button key={mode} type="button" className={`chip ${shareMode === mode ? 'active' : ''}`} onClick={() => setShareMode(mode)}>
              {mode === 'chat' ? 'chat' : mode === 'splash' ? 'splash' : 'oba'}
            </button>
          ))}
          <button type="button" className="small-btn" onClick={() => void uploadShareImage()} disabled={isBusy || !sharePath.trim()}>
            Nahrát a sdílet
          </button>
        </div>
        <p className="muted small">Relativní cesta se bere vůči vybrané kampani. SVG se z bezpečnostních důvodů nenahrává.</p>
      </div>
    </div>
  )
}
