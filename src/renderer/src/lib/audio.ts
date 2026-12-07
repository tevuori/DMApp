export interface SoundtrackLink {
  scene: string
  url: string
}

/** Extract Spotify links from markdown table rows and label them by scene/track cell. */
export function extractSoundtrack(md: string): SoundtrackLink[] {
  const out: SoundtrackLink[] = []
  for (const line of md.split('\n')) {
    const m = line.match(/https:\/\/open\.spotify\.com\/\S+/)
    if (!m) continue
    const cells = line
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean)
    const scene = cells.find((c) => !c.includes('spotify.com') && !c.match(/^:?-+:?$/)) ?? 'Stopa'
    out.push({ scene, url: m[0].replace(/[)\]]+$/, '') })
  }
  return out
}

/** Merge duplicate labels while preserving all links in document order. */
export function groupSoundtracks(links: SoundtrackLink[]): { scene: string; urls: string[] }[] {
  const groups: { scene: string; urls: string[] }[] = []
  for (const link of links) {
    const existing = groups.find((g) => g.scene === link.scene)
    if (existing) existing.urls.push(link.url)
    else groups.push({ scene: link.scene, urls: [link.url] })
  }
  return groups
}
