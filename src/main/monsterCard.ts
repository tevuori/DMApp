import type { MonsterStatblock } from '../shared/types'

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function wrap(text: string, width: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ')
  const lines: string[] = []
  let cur = ''
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word
    if (next.length > width && cur) {
      lines.push(cur)
      cur = word
    } else cur = next
  }
  if (cur) lines.push(cur)
  return lines
}

function fmtMod(n: number): string { return n >= 0 ? `+${n}` : `${n}` }

/**
 * Build a self-contained, print-like SVG statblock card: AideDD illustration
 * on the right, complete structured statblock text on the left. SVG keeps the
 * asset scalable in markdown while still behaving like one embeddable image.
 */
export function monsterStatblockSvg(m: MonsterStatblock, imageDataUrl?: string): string {
  const width = 1200
  const leftX = 34
  const leftW = 650
  let y = 42
  const parts: string[] = []
  const text = (x: number, yy: number, value: string, size = 18, weight = 400, fill = '#2b1b12', style = ''): void => {
    parts.push(`<text x="${x}" y="${yy}" font-size="${size}" font-weight="${weight}" fill="${fill}" style="${style}">${esc(value)}</text>`)
  }
  const rule = (yy: number): void => {
    parts.push(`<line x1="${leftX}" y1="${yy}" x2="${leftX + leftW}" y2="${yy}" stroke="#8f1f16" stroke-width="3"/>`)
  }
  const paragraph = (label: string, body: string, widthChars = 78): void => {
    const combined = label ? `${label} ${body}` : body
    const lines = wrap(combined, widthChars)
    lines.forEach((line, i) => {
      if (label && i === 0 && line.startsWith(label)) {
        const rest = line.slice(label.length)
        parts.push(`<text x="${leftX}" y="${y}" font-size="17" fill="#2b1b12"><tspan font-weight="700" font-style="italic" fill="#58180d">${esc(label)}\u00a0</tspan><tspan dx="4">${esc(rest.trimStart())}</tspan></text>`)
      } else {
        text(leftX, y, line, 17)
      }
      y += 22
    })
    y += 7
  }

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="HEIGHT" viewBox="0 0 ${width} HEIGHT" font-family="Georgia, 'Times New Roman', serif">`)
  parts.push(`<rect width="100%" height="100%" fill="#e6e9df"/>`)
  parts.push(`<rect x="16" y="12" width="${leftW + 36}" height="CALCH" rx="4" fill="#f4ead2" stroke="#201814" stroke-width="2"/>`)
  text(leftX, y, m.name.toUpperCase(), 32, 700, '#7a1c12')
  y += 30
  text(leftX, y, m.typeLine, 19, 400, '#1e1712', 'font-style:italic')
  y += 17
  rule(y)
  y += 31
  text(leftX, y, `Armor Class ${m.ac}`, 18, 700, '#58180d'); y += 24
  text(leftX, y, `Hit Points ${m.hp}${m.hpFormula ? ` (${m.hpFormula})` : ''}`, 18, 700, '#58180d'); y += 24
  text(leftX, y, `Speed ${m.speed}`, 18, 700, '#58180d'); y += 14
  rule(y)
  y += 30
  const abilities = ['str','dex','con','int','wis','cha']
  abilities.forEach((k, i) => {
    const x = leftX + i * 104
    text(x, y, k.toUpperCase(), 17, 700, '#7a1c12')
    const a = m.abilities[k]
    if (a) text(x, y + 24, `${a.score} (${fmtMod(a.mod)})`, 17, 400, '#6a2418')
  })
  y += 48
  rule(y)
  y += 28
  for (const extra of m.extras) {
    paragraph(`${extra.label}:`, extra.value, 82)
    y -= 7
  }
  y += 4
  rule(y)
  y += 26
  for (const section of m.sections) {
    text(leftX, y, section.title.toUpperCase(), 20, 500, '#7a1c12')
    y += 12
    parts.push(`<line x1="${leftX}" y1="${y}" x2="${leftX + leftW}" y2="${y}" stroke="#8f1f16" stroke-width="1.4"/>`)
    y += 26
    for (const item of section.items) {
      const body = item.text.startsWith(`${item.name}.`) ? item.text.slice(item.name.length + 1).trim() : item.text
      paragraph(`${item.name}.`, body, 80)
    }
  }
  if (m.description) {
    text(leftX, y, 'DESCRIPTION', 20, 500, '#7a1c12'); y += 26
    paragraph('', m.description, 82)
  }
  text(leftX, y + 8, `Source: ${m.sourceUrl}`, 12, 400, '#5d574d')
  y += 34

  const imageX = 716
  const imageY = 12
  const imageW = 468
  const imageH = Math.max(560, Math.min(860, y - 24))
  parts.push(`<rect x="${imageX}" y="${imageY}" width="${imageW}" height="${imageH}" rx="18" fill="#fbf7e8" stroke="#c49b55" stroke-width="5"/>`)
  if (imageDataUrl) {
    parts.push(`<image href="${imageDataUrl}" x="${imageX + 10}" y="${imageY + 10}" width="${imageW - 20}" height="${imageH - 20}" preserveAspectRatio="xMidYMid meet"/>`)
  } else {
    text(imageX + 34, imageY + 52, 'No illustration available', 20, 400, '#766b5d')
  }
  const height = Math.max(y + 24, imageY + imageH + 18, 720)
  return `${parts.join('\n')}\n</svg>`.replace(/HEIGHT/g, String(height)).replace(/CALCH/g, String(height - 24))
}
