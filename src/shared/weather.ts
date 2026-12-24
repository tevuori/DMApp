// Deterministic weather generator — the same (campaign, in-game day) pair always
// produces the same forecast, so the DM can advance/revert time freely and the
// weather stays coherent. No LLM needed; flavour text comes from fixed tables.

export interface WeatherForecast {
  /** short label like 'Zamračeno' */
  sky: string
  /** e.g. 'mírný vítr', 'léhce prší' */
  detail: string
  /** °C-ish number for flavour */
  tempC: number
  icon: string
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** mulberry32 — tiny deterministic PRNG */
function rng(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SKIES: { icon: string; label: string; weight: number }[] = [
  { icon: '☀️', label: 'Jasno', weight: 22 },
  { icon: '🌤️', label: 'Polojasno', weight: 20 },
  { icon: '⛅', label: 'Oblačno', weight: 18 },
  { icon: '☁️', label: 'Zamračeno', weight: 14 },
  { icon: '🌧️', label: 'Déšť', weight: 12 },
  { icon: '⛈️', label: 'Bouřka', weight: 6 },
  { icon: '🌫️', label: 'Mlha', weight: 5 },
  { icon: '❄️', label: 'Sněžení', weight: 3 }
]

const WINDS = ['bezvětří', 'mírný vítr', 'čerstvý vítr', 'silný vítr', 'vichrice']
const RAIN_KINDS = ['mrholení', 'léhce prší', 'ustálený déšť', 'přeháňky', 'průtrž']

/**
 * Weather for one in-game day. `dayIndex` is days since campaign epoch;
 * `seasonBias` shifts temperature (-10..10) for winter/summer scenes.
 */
export function weatherForDay(campaign: string, dayIndex: number, seasonBias = 0): WeatherForecast {
  const rand = rng(hashSeed(`${campaign}::${dayIndex}`))
  let roll = rand() * 100
  let sky = SKIES[0]
  for (const s of SKIES) {
    roll -= s.weight
    if (roll <= 0) {
      sky = s
      break
    }
  }
  const baseTemp = 12 + Math.round(rand() * 14) + seasonBias
  let tempC = baseTemp
  if (sky.icon === '☀️') tempC += 5
  if (sky.icon === '❄️') tempC = Math.min(tempC, -1 - Math.round(rand() * 6))
  if (sky.icon === '⛈️') tempC -= 4

  let detail = WINDS[Math.floor(rand() * WINDS.length)]
  if (sky.icon === '🌧️' || sky.icon === '⛈️') detail = RAIN_KINDS[Math.floor(rand() * RAIN_KINDS.length)]
  if (sky.icon === '❄️') detail = rand() < 0.5 ? 'slabé sněžení' : 'vydatné sněžení'
  if (sky.icon === '🌫️') detail = rand() < 0.5 ? 'hustá mlha do rána' : 'mlhavé opary'

  return { sky: sky.label, detail, tempC, icon: sky.icon }
}
