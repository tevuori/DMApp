import { describe, expect, it } from 'vitest'
import {
  buildDrTokenPatch,
  drGridRectToImageRect,
  moveDrTokenByGrid,
  normalizeDrFogRect,
  normalizeDrMap,
  normalizeDrMapLibrary,
  scaleDrRectToFog
} from '../../../shared/drPayloads'

describe('DR payload helpers', () => {
  it('builds only defined token patch fields and validates numbers', () => {
    expect(
      buildDrTokenPatch({
        x: 20,
        y: 30,
        label: '  Strážný  ',
        color: '#ff0000',
        radius: 0.5,
        rotation: 90,
        isVisibleForPlayers: true,
        isMovableByPlayers: false,
        isLocked: true,
        referenceId: '  npc-1 ',
        tokenImageId: null
      })
    ).toEqual({
      x: 20,
      y: 30,
      label: '  Strážný  ',
      color: '#ff0000',
      radius: 0.5,
      rotation: 90,
      isVisibleForPlayers: true,
      isMovableByPlayers: false,
      isLocked: true,
      reference: { type: 'note', id: 'npc-1' },
      tokenImageId: null
    })
    expect(() => buildDrTokenPatch({ x: Number.NaN })).toThrow(/x/)
    expect(() => buildDrTokenPatch({ radius: -1 })).toThrow(/Radius/)
    expect(buildDrTokenPatch({ referenceId: null })).toEqual({ reference: null })
  })

  it('moves tokens by whole or fractional grid cells', () => {
    const grid = { color: '#fff', offsetX: 100, offsetY: 40, columnWidth: 70, columnHeight: 50 }
    const token = {
      id: 't',
      x: 135,
      y: 65,
      rotation: 0,
      radius: 0.5,
      color: '#888888',
      label: '',
      isVisibleForPlayers: true,
      isMovableByPlayers: false,
      isLocked: false,
      referenceId: null,
      tokenImageId: null
    }
    expect(moveDrTokenByGrid(token, grid, 1, -0.5)).toEqual({ x: 205, y: 40 })
    expect(moveDrTokenByGrid(token, grid, -2, 2)).toEqual({ x: -5, y: 165 })
  })

  it('converts grid rectangles into inclusive image-space pixel rectangles', () => {
    const rect = drGridRectToImageRect(
      { x: 2, y: 3, width: 2, height: 2, units: 'grid' },
      { color: '#fff', offsetX: 100, offsetY: 40, columnWidth: 70, columnHeight: 50 }
    )
    expect(rect).toEqual({ x: 240, y: 190, width: 140, height: 100 })
    // jiný levý horní roh a záporné směry se normalizují
    expect(
      drGridRectToImageRect(
        { x: 4, y: 5, width: -2, height: -2, units: 'grid' },
        { color: '#fff', offsetX: 0, offsetY: 0, columnWidth: 10, columnHeight: 10 }
      )
    ).toEqual({ x: 20, y: 30, width: 20, height: 20 })
  })

  it('normalizes, clamps and scales fog rectangles', () => {
    expect(normalizeDrFogRect({ x: 30, y: 40, width: -20, height: -20, units: 'image' })).toEqual({
      x: 10,
      y: 20,
      width: 20,
      height: 20
    })
    expect(
      scaleDrRectToFog({ x: 100, y: 50, width: 100, height: 50 }, 400, 200, 200, 100)
    ).toEqual({ x: 50, y: 25, width: 50, height: 25 })
  })

  it('normalizes REST map detail including both reference id spellings', () => {
    const detail = normalizeDrMap(
      {
        data: {
          map: {
            id: 'm1',
            title: 'C4 — 02 Předzdí',
            grid: { color: '#fff', offsetX: 10, offsetY: 20, columnWidth: 70, columnHeight: 70 },
            showGrid: true,
            showGridToPlayers: false,
            tokens: [
              {
                id: 'a',
                x: 1,
                y: 2,
                rotation: 0,
                radius: 1,
                color: 'red',
                label: 'A',
                isVisibleForPlayers: true,
                isMovableByPlayers: false,
                isLocked: false,
                reference: { type: 'note', id: 'legacy' },
                tokenImageId: null
              },
              {
                id: 'b',
                x: 3,
                y: 4,
                rotation: 0,
                radius: 1,
                color: null,
                label: '',
                isVisibleForPlayers: true,
                isMovableByPlayers: false,
                isLocked: false,
                reference_id: 'snake',
                token_image_id: 'img'
              }
            ]
          }
        }
      },
      'm1'
    )
    expect(detail?.isActive).toBe(true)
    expect(detail?.tokens[0].referenceId).toBe('legacy')
    expect(detail?.tokens[1].referenceId).toBe('snake')
    expect(detail?.tokens[1].tokenImageId).toBe('img')
  })

  it('normalizes the map library and drops malformed records', () => {
    const library = normalizeDrMapLibrary({
      data: {
        currentMapId: 'm2',
        maps: [
          { id: 'm1', title: 'One' },
          { id: 'm2', title: 'Two' },
          { id: 3, title: 'Broken' }
        ]
      }
    })
    expect(library.currentMapId).toBe('m2')
    expect(library.maps.map((m) => m.id)).toEqual(['m1', 'm2'])
  })
})
