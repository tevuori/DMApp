import { describe, expect, it } from 'vitest'
import { parsePlayerDisplayRequest, projectPartyForPlayers } from '../../../shared/playerDisplay'

describe('parsePlayerDisplayRequest', () => {
  it('keeps only explicit public display settings and bounds the title', () => {
    const result = parsePlayerDisplayRequest({
      campaignId: 'c1',
      title: ' Scene\nOne ',
      imageRel: 'c1/maps/ruins.png',
      showParty: true,
      notes: 'must not be forwarded'
    })

    expect(result).toEqual({
      ok: true,
      request: {
        campaignId: 'c1',
        title: 'Scene One',
        imageRel: 'c1/maps/ruins.png',
        showParty: true
      }
    })
  })

  it.each(['/etc/passwd', 'c1/../secret.png', 'c1\\secret.png', 'c1/./secret.png'])(
    'rejects unsafe image path %s',
    (imageRel) => {
      expect(
        parsePlayerDisplayRequest({ campaignId: 'c1', title: 'Map', imageRel, showParty: false }).ok
      ).toBe(false)
    }
  )

  it('rejects empty titles and non-boolean party flags', () => {
    expect(parsePlayerDisplayRequest({ campaignId: 'c1', title: '  ' }).ok).toBe(false)
    expect(
      parsePlayerDisplayRequest({ campaignId: 'c1', title: 'Map', showParty: 'yes' }).ok
    ).toBe(false)
  })

  it('projects only public character names and bounded hit points', () => {
    const projected = projectPartyForPlayers([
      {
        id: 1,
        campaign: 'c1',
        name: '<img src=x onerror=alert(1)>',
        player: 'private player name',
        className: 'secret class',
        level: 4,
        ac: 18,
        maxHp: 30,
        hp: 80,
        dexMod: 2,
        dataJson: '{"private":"payload"}',
        percBonus: 4,
        insBonus: 3,
        invBonus: 2,
        languages: 'secret',
        conditions: '["secret condition"]',
        notes: 'DM-only notes'
      }
    ])

    expect(projected).toEqual([
      { name: '<img src=x onerror=alert(1)>', hp: 30, maxHp: 30 }
    ])
    expect(Object.keys(projected[0])).toEqual(['name', 'hp', 'maxHp'])
  })
})
