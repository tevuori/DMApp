import { describe, expect, it } from 'vitest'
import { dfileUrl } from './dfile'

describe('workspace file URLs', () => {
  it('preserves Linux absolute paths and encodes special characters', () => {
    expect(dfileUrl('/home/test/mapa #1.png')).toBe('dfile://local/home/test/mapa%20%231.png')
  })
  it('normalizes Windows drive paths without putting the drive into the host', () => {
    const url = new URL(dfileUrl('C:\\DMApp\\workspace\\c1\\mapa #1.png'))
    expect(url.hostname).toBe('local')
    expect(decodeURIComponent(url.pathname)).toBe('/C:/DMApp/workspace/c1/mapa #1.png')
  })
})
