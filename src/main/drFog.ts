import type { DrFogMode } from '../shared/dr'
import { encodeRgbaPng, validatePngDimensions, type RgbaImage } from './drPng'

function validateRgbaImage(image: RgbaImage): void {
  validatePngDimensions(image.width, image.height)
  const expected = image.width * image.height * 4
  if (image.data.length !== expected) throw new Error(`RGBA fog data mají délku ${image.data.length}, čekáno ${expected}`)
}

/** Create a uniform DR fog bitmap: transparent = revealed, opaque black = shrouded. */
export function createUniformFog(width: number, height: number, mode: DrFogMode): Buffer {
  validatePngDimensions(width, height)
  const data = Buffer.alloc(width * height * 4)
  if (mode === 'shroud') {
    for (let i = 3; i < data.length; i += 4) data[i] = 255
  }
  return encodeRgbaPng(width, height, data)
}

/**
 * Apply a rectangle in fog-bitmap pixels. Matches DR canvas semantics:
 * destination-out erase becomes alpha=0, shroud source-over black becomes alpha=255.
 */
export function applyFogRectangleToRgba(
  image: RgbaImage,
  rect: { x: number; y: number; width: number; height: number },
  mode: DrFogMode
): RgbaImage {
  validateRgbaImage(image)
  const left = Math.max(0, Math.floor(rect.x))
  const top = Math.max(0, Math.floor(rect.y))
  const right = Math.min(image.width, Math.ceil(rect.x + rect.width))
  const bottom = Math.min(image.height, Math.ceil(rect.y + rect.height))
  if (right <= left || bottom <= top) throw new Error('Obdélník fogu je mimo bitmapu')
  const data = Buffer.from(image.data)
  const alpha = mode === 'shroud' ? 255 : 0
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * image.width + x) * 4
      data[i] = 0
      data[i + 1] = 0
      data[i + 2] = 0
      data[i + 3] = alpha
    }
  }
  return { width: image.width, height: image.height, data }
}

export function encodeFogImage(image: RgbaImage): Buffer {
  return encodeRgbaPng(image.width, image.height, image.data)
}
