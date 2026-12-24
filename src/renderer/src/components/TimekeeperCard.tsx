import { useEffect, useState } from 'react'
import type { CampaignClock } from '../../../shared/types'
import { weatherForDay } from '../../../shared/weather'

interface Props {
  campaignId: string | null
  /** weather reseeds itself per in-game day; bias posune teplotu (zima/léto) */
  seasonBias?: number
}

function fmtClock(minutes: number): { day: number; time: string } {
  const day = Math.floor(minutes / 1440) + 1
  const rest = minutes % 1440
  const hh = String(Math.floor(rest / 60)).padStart(2, '0')
  const mm = String(rest % 60).padStart(2, '0')
  return { day, time: `${hh}:${mm}` }
}

const ADVANCES: { label: string; minutes: number; title: string }[] = [
  { label: '+10 min', minutes: 10, title: 'průzkum, krátký odpočinek' },
  { label: '+1 h', minutes: 60, title: 'hodina herního času' },
  { label: '+8 h', minutes: 480, title: 'dlouhý odpočinek / cesta' },
  { label: '+1 den', minutes: 1440, title: 'další den' }
]

/** In-game clock + deterministic weather. Advances log into the live session log. */
export function TimekeeperCard({ campaignId, seasonBias = 0 }: Props): React.JSX.Element | null {
  const [clock, setClock] = useState<CampaignClock | null>(null)
  const [custom, setCustom] = useState('')
  const [editingLabel, setEditingLabel] = useState(false)
  const [labelDraft, setLabelDraft] = useState('')

  useEffect(() => {
    setClock(null)
    if (campaignId) void window.api.clockGet(campaignId).then(setClock)
  }, [campaignId])

  if (!campaignId || !clock) return null

  const { day, time } = fmtClock(clock.minutes)
  const weather = weatherForDay(campaignId, day, seasonBias)

  const advance = (minutes: number, label?: string): void => {
    void window.api.clockAdvance(campaignId, minutes, label).then((next) => next && setClock(next))
  }

  const applyCustom = (): void => {
    const parsed = Number(custom)
    if (!Number.isFinite(parsed) || parsed === 0) return
    advance(Math.round(parsed), `Herní čas ${parsed > 0 ? '+' : ''}${Math.round(parsed)} min`)
    setCustom('')
  }

  return (
    <section className="timekeeper" aria-label="Herní čas a počasí">
      <div className="timekeeper-row">
        <span className="timekeeper-clock" title="herní čas kampaně">
          ⏳ Den {day} · {time}
          {clock.epochLabel && <em className="timekeeper-epoch"> {clock.epochLabel}</em>}
        </span>
        <button
          type="button"
          className="ghost small-btn"
          title="Upravit název epoše/období"
          onClick={() => {
            setLabelDraft(clock.epochLabel)
            setEditingLabel((v) => !v)
          }}
        >
          ✎
        </button>
      </div>
      {editingLabel && (
        <div className="timekeeper-row">
          <input
            value={labelDraft}
            placeholder="např. Rok 1024, léto"
            onChange={(e) => setLabelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void window.api.clockSet(campaignId, clock.minutes, labelDraft.trim()).then((n) => n && setClock(n))
                setEditingLabel(false)
              }
            }}
          />
          <button
            type="button"
            className="small-btn"
            onClick={() => {
              void window.api.clockSet(campaignId, clock.minutes, labelDraft.trim()).then((n) => n && setClock(n))
              setEditingLabel(false)
            }}
          >
            uložit
          </button>
        </div>
      )}
      <div className="timekeeper-row timekeeper-advances">
        {ADVANCES.map((a) => (
          <button key={a.minutes} type="button" className="small-btn" title={a.title} onClick={() => advance(a.minutes)}>
            {a.label}
          </button>
        ))}
        <input
          className="timekeeper-custom"
          type="number"
          placeholder="±min"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && applyCustom()}
        />
        <button type="button" className="ghost small-btn" disabled={!custom} onClick={applyCustom}>
          posunout
        </button>
      </div>
      <div className="timekeeper-row timekeeper-weather" title="Deterministické počasí — stejný den = stejné počasí">
        <span className="weather-icon">{weather.icon}</span>
        <span>
          {weather.sky}, {weather.detail} · {weather.tempC} °C
        </span>
      </div>
    </section>
  )
}
