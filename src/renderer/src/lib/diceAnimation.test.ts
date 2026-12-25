import { describe, expect, it } from 'vitest'
import { animationDice } from './diceAnimation'

describe('animation dice from recorded rolls', () => {
  it('keeps actual faces without rolling again', () => {
    expect(animationDice('2d6+3', '[2, 5] +3')).toEqual([{ sides: 6, value: 2 }, { sides: 6, value: 5 }])
  })
  it('shows both advantage and disadvantage rolls', () => {
    expect(animationDice('1d20+4', 'ADV: [3] +4 vs [18] +4')).toEqual([{ sides: 20, value: 3 }, { sides: 20, value: 18 }])
    expect(animationDice('1d20', 'DIS: [17] vs [2]')).toEqual([{ sides: 20, value: 17 }, { sides: 20, value: 2 }])
  })
  it('does not animate flat damage or invalid faces', () => {
    expect(animationDice('3', '3')).toEqual([])
    expect(animationDice('1d6', '[9]')).toEqual([])
    expect(animationDice('bad', '[2]')).toEqual([])
  })
})
