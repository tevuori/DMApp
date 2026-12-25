import { describe, expect, it } from 'vitest'
import { diceMesh, displayDice, dot, faceNormal, orientToResult } from './diceGeometry'

describe('numbered dice solids', () => {
  for (const [sides, corners] of [[4, 3], [6, 4], [8, 3], [10, 4], [12, 5], [20, 3]]) {
    it(`builds d${sides} with ${sides} numbered faces`, () => {
      const mesh = diceMesh(sides)
      expect(mesh.faces).toHaveLength(sides)
      expect(mesh.faces.every((face) => face.length === corners)).toBe(true)
      for (let value = 1; value <= sides; value++) {
        const vertices = orientToResult(mesh, value)
        expect(dot(faceNormal(vertices, mesh.faces[value - 1]), [0, 0, 1])).toBeCloseTo(1)
      }
    })
  }
  it('splits percentages into tens and units, with 00 + 0 representing 100', () => {
    expect(displayDice([{ sides: 100, value: 42 }])).toEqual([
      { sides: 10, value: 5, percentile: 'tens' }, { sides: 10, value: 3, percentile: 'units' }
    ])
    expect(displayDice([{ sides: 100, value: 100 }]).map((die) => die.value)).toEqual([1, 1])
  })
})
