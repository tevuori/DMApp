import { describe, expect, it } from 'vitest'
import {
  computeUnifiedDiff,
  formatAiOperationLog,
  idsOutsideSnapshotRotation
} from '../../../shared/aiSafety'

describe('computeUnifiedDiff', () => {
  it('returns an empty diff for identical documents', () => {
    expect(computeUnifiedDiff('a\nb\n', 'a\nb\n')).toBe('')
  })

  it('shows inserted lines with surrounding context', () => {
    const diff = computeUnifiedDiff('první\ndruhý\nposlední\n', 'první\nnová AI řádka\ndruhý\nposlední\n')
    expect(diff).toContain('--- před AI změnou')
    expect(diff).toContain('+++ po AI změně')
    expect(diff).toContain('+nová AI řádka')
    expect(diff).toContain(' první')
    expect(diff).toContain(' druhý')
    expect(diff).not.toContain('-druhý')
  })

  it('marks replacements as removals followed by additions', () => {
    const diff = computeUnifiedDiff('start\nstarý text\nkonec\n', 'start\nnový text\nkonec\n')
    expect(diff).toContain('-starý text')
    expect(diff).toContain('+nový text')
  })
})

describe('idsOutsideSnapshotRotation', () => {
  it('keeps the newest N entries independently for each file', () => {
    const doomed = idsOutsideSnapshotRotation(
      [
        { id: 8, fileRel: 'c1/a.md' },
        { id: 7, fileRel: 'c2/b.md' },
        { id: 6, fileRel: 'c1/a.md' },
        { id: 5, fileRel: 'c1/a.md' },
        { id: 4, fileRel: 'c2/b.md' },
        { id: 3, fileRel: 'c1/a.md' }
      ],
      2
    )
    expect(doomed).toEqual([5, 3])
  })

  it('normalizes invalid keep values to at least one snapshot', () => {
    expect(idsOutsideSnapshotRotation([{ id: 2, fileRel: 'x' }, { id: 1, fileRel: 'x' }], 0)).toEqual([1])
  })
})

describe('formatAiOperationLog', () => {
  it('formats a compact Czech operation log line', () => {
    expect(
      formatAiOperationLog({
        ts: '2026-01-01 10:00:00',
        tool: 'append_to_document',
        fileRel: 'c1/session.md',
        summary: 'připnutí read-aloud',
        status: 'dry-run'
      })
    ).toBe('[2026-01-01 10:00:00] append_to_document — c1/session.md: připnutí read-aloud (dry-run)')
  })
})
