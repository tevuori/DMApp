import { describe, expect, it } from 'vitest'
import { formatRecapForDiscord, playerRecapMarkdown, stripSpoilers } from './recapExport'

describe('player recap export', () => {
  it('strips DM-only sections but keeps following public sections', () => {
    const md = [
      '## Recap',
      'Party šla do lesa.',
      '## Tajné poznámky pro DM',
      'Strážný je ve skutečnosti upír.',
      '### Detail',
      'Hráči to nevědí.',
      '## Hooky',
      '- Najít upíra'
    ].join('\n')
    const clean = stripSpoilers(md)
    expect(clean).toContain('Party šla do lesa.')
    expect(clean).toContain('Najít upíra')
    expect(clean).not.toContain('upír je')
    expect(clean).not.toContain('Hráči to nevědí')
  })

  it('removes read-aloud blocks, comments and mechanics macros', () => {
    const md = '> Les šumí.\n> Druhý řádek.\n\n<!-- DM secret -->\n<ChatMacro message="[1d20]">Hod</ChatMacro>\nFakt.'
    const clean = stripSpoilers(md)
    expect(clean).toBe('Fakt.')
  })

  it('wraps markdown as a player recap', () => {
    expect(playerRecapMarkdown('c1', '- Něco se stalo')).toContain('# Recap pro hráče — c1')
  })

  it('formats headings and bullets for Discord', () => {
    const out = formatRecapForDiscord('c1', '## Výsledek\n- Vyhráli')
    expect(out).toContain('**Výsledek**')
    expect(out).toContain('• Vyhráli')
    expect(out).not.toContain('## Výsledek')
  })

  it('redacts Discord webhook secrets even in manual export/copy paths', () => {
    const webhook = 'https://discord.com/api/webhooks/123456789012345678/super-secret-token'
    const draft = `## Recap\nParty přežila. ${webhook}`
    expect(formatRecapForDiscord('c1', draft)).not.toContain('super-secret-token')
    expect(playerRecapMarkdown('c1', draft)).not.toContain('super-secret-token')
  })
})

describe('live spoiler hiding', () => {
  it('hides DM sections but preserves read-aloud', async () => {
    const { stripDmOnlySections } = await import('./recapExport')
    const out = stripDmOnlySections('> Text pro hráče\n\n## Secret DM\nTajné\n\n## Veřejné\nFakt')
    expect(out).toContain('> Text pro hráče')
    expect(out).toContain('## Veřejné')
    expect(out).not.toContain('Tajné')
  })
})

describe('player export source selection', () => {
  it('uses only the Recap section from the DM debrief draft', async () => {
    const { playerRecapMarkdown, formatRecapForDiscord } = await import('./recapExport')
    const draft = '## Recap\nParty přežila.\n\n## Canon návrhy\n- Strážný je upír\n\n## Hooky na příště\n- Upír se vrátí'
    const md = playerRecapMarkdown('c1', draft)
    expect(md).toContain('Party přežila.')
    expect(md).not.toContain('Strážný je upír')
    expect(md).not.toContain('Upír se vrátí')
    expect(formatRecapForDiscord('c1', draft)).not.toContain('Canon')
  })
})
