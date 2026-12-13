import { describe, expect, it } from 'vitest'
import { diceMacroLabel, normalizeDiceExpression, validateDiceMacroDraft } from './diceMacros'

describe('custom dice macros', () => {
  it('normalizes valid expressions', () => {
    expect(normalizeDiceExpression(' 2D6 + 3 ')).toBe('2d6+3')
    expect(normalizeDiceExpression('d20')).toBe('1d20')
    expect(normalizeDiceExpression(' 3 ')).toBe('3')
  })

  it('rejects invalid expressions with Czech error', () => {
    expect(validateDiceMacroDraft({ name: 'Útok', expression: '1d20 + 2d6' })).toContain('Neplatný')
    expect(validateDiceMacroDraft({ name: '', expression: '1d20' })).toContain('název')
  })

  it('uses attached creature/NPC in labels', () => {
    expect(diceMacroLabel('Zásah rázným mávnutím', 'Kostěný drak')).toBe('Kostěný drak: Zásah rázným mávnutím')
    expect(diceMacroLabel('Iniciativa')).toBe('Iniciativa')
  })
})
