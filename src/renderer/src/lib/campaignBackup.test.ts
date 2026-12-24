import { describe, expect, it } from 'vitest'
import {
  CAMPAIGN_BACKUP_COLUMNS,
  CAMPAIGN_BACKUP_FORMAT,
  parseCampaignBackup
} from '../../../shared/campaignBackup'

function emptyData(): Record<string, unknown[]> {
  return Object.fromEntries(Object.keys(CAMPAIGN_BACKUP_COLUMNS).map((table) => [table, []]))
}

function validBackup(): Record<string, unknown> {
  return {
    format: CAMPAIGN_BACKUP_FORMAT,
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    campaign: { id: 'c1', name: 'C1' },
    files: [{ path: 'session.md', contentBase64: 'SGVsbG8=' }],
    data: emptyData()
  }
}

describe('parseCampaignBackup', () => {
  it('accepts a versioned campaign archive with safe file paths', () => {
    const result = parseCampaignBackup(validBackup())

    expect(result.ok).toBe(true)
    expect(result.backup?.files).toEqual([{ path: 'session.md', contentBase64: 'SGVsbG8=' }])
  })

  it.each(['../escape.md', '/absolute.md', 'folder\\escape.md', 'folder/../escape.md'])(
    'rejects unsafe archive path %s',
    (path) => {
      const backup = validBackup()
      backup.files = [{ path, contentBase64: '' }]

      expect(parseCampaignBackup(backup)).toMatchObject({ ok: false })
    }
  )

  it('rejects unknown columns and malformed base64 before import', () => {
    const backup = validBackup()
    backup.files = [{ path: 'session.md', contentBase64: 'not base64' }]
    ;(backup.data as Record<string, unknown[]>).npc = [
      { id: 1, campaign: 'c1', name: 'NPC', extra: 'unexpected' }
    ]

    expect(parseCampaignBackup(backup)).toMatchObject({ ok: false })
  })
})
