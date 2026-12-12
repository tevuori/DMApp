import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import {
  crc32,
  decodeRgbaPng,
  DR_PNG_MAX_PIXELS,
  DrPngError,
  encodeRgbaPng,
  readImageDimensions,
  readPngDimensions
} from '../src/main/drPng.js'
import { applyFogRectangleToRgba, createUniformFog } from '../src/main/drFog.js'

function chunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  typeBuffer.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length)
  return out
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function makeRgbaPattern(width: number, height: number): Buffer {
  const out = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      out[i] = (x * 37 + y * 11) & 0xff
      out[i + 1] = (x * 13 + y * 53) & 0xff
      out[i + 2] = (x * 71 + y * 7) & 0xff
      out[i + 3] = (255 - x * 17 - y * 3) & 0xff
    }
  }
  return out
}

function filteredScanlines(data: Buffer, width: number, height: number, filter: number): Buffer {
  const bpp = 4
  const stride = width * bpp
  const out = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1)
    out[outRow] = filter
    for (let x = 0; x < stride; x++) {
      const raw = data[y * stride + x]
      const left = x >= bpp ? data[y * stride + x - bpp] : 0
      const up = y > 0 ? data[(y - 1) * stride + x] : 0
      const upLeft = y > 0 && x >= bpp ? data[(y - 1) * stride + x - bpp] : 0
      const predictor =
        filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upLeft)
      out[outRow + 1 + x] = (raw - predictor) & 0xff
    }
  }
  return out
}

function pngWithFilter(width: number, height: number, data: Buffer, filter: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(filteredScanlines(data, width, height, filter))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

describe('dependency-free PNG codec', () => {
  it('round-trips RGBA pixels exactly', () => {
    const width = 7
    const height = 5
    const pixels = makeRgbaPattern(width, height)
    const png = encodeRgbaPng(width, height, pixels)
    assert.deepEqual(readPngDimensions(png), { width, height })
    const decoded = decodeRgbaPng(png)
    assert.equal(decoded.width, width)
    assert.equal(decoded.height, height)
    assert.equal(decoded.data.equals(pixels), true)
  })

  it('decodes all PNG filter types 0-4 correctly', () => {
    const width = 5
    const height = 4
    const pixels = makeRgbaPattern(width, height)
    for (const filter of [0, 1, 2, 3, 4]) {
      const decoded = decodeRgbaPng(pngWithFilter(width, height, pixels, filter))
      assert.equal(decoded.data.equals(pixels), true, `filter ${filter}`)
    }
  })

  it('decodes indexed palette PNG including tRNS alpha', () => {
    const width = 2
    const height = 1
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = 8
    ihdr[9] = 3
    const scanline = Buffer.from([0, 0, 1]) // filter 0, palette indexes 0/1
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0])),
      chunk('tRNS', Buffer.from([255, 128])),
      chunk('IDAT', deflateSync(scanline)),
      chunk('IEND', Buffer.alloc(0))
    ])
    assert.deepEqual(Array.from(decodeRgbaPng(png).data), [255, 0, 0, 255, 0, 255, 0, 128])
  })

  it('rejects corrupt CRC and impossible byte lengths with typed errors', () => {
    const png = Buffer.from(encodeRgbaPng(2, 2, Buffer.alloc(16)))
    png[png.length - 5] ^= 0xff // IEND CRC
    assert.throws(() => decodeRgbaPng(png), DrPngError)
    assert.throws(() => encodeRgbaPng(2, 2, Buffer.alloc(15)), DrPngError)
    assert.throws(() => decodeRgbaPng(Buffer.from('not a png')), DrPngError)
  })

  it('rejects oversized dimensions, inconsistent fog buffers and deflate bombs before allocation', () => {
    assert.throws(() => encodeRgbaPng(DR_PNG_MAX_PIXELS + 1, 1, Buffer.alloc(0)), DrPngError)
    assert.throws(() => createUniformFog(DR_PNG_MAX_PIXELS + 1, 1, 'reveal'), DrPngError)
    assert.throws(
      () => applyFogRectangleToRgba({ width: 2, height: 2, data: Buffer.alloc(15) }, { x: 0, y: 0, width: 1, height: 1 }, 'reveal'),
      /RGBA fog data/
    )

    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(1, 0)
    ihdr.writeUInt32BE(1, 4)
    ihdr[8] = 8
    ihdr[9] = 6
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Buffer.alloc(4096))),
      chunk('IEND', Buffer.alloc(0))
    ])
    assert.throws(() => decodeRgbaPng(bomb), DrPngError)
  })

  it('models DR fog alpha semantics for reveal and shroud rectangles', () => {
    const shrouded = decodeRgbaPng(createUniformFog(4, 3, 'shroud'))
    assert.equal(shrouded.data[3], 255)
    const revealedPart = applyFogRectangleToRgba(shrouded, { x: 1, y: 1, width: 2, height: 1 }, 'reveal')
    for (const [x, alpha] of [
      [0, 255],
      [1, 0],
      [2, 0],
      [3, 255]
    ] as const) {
      assert.equal(revealedPart.data[(1 * 4 + x) * 4 + 3], alpha)
    }
    const reshrouded = applyFogRectangleToRgba(revealedPart, { x: 2, y: 1, width: 1, height: 1 }, 'shroud')
    assert.equal(reshrouded.data[(1 * 4 + 2) * 4 + 3], 255)
  })
})

describe('map image dimension sniffing', () => {
  it('reads JPEG, GIF and extended/lossless WebP dimensions without dependencies', () => {
    const jpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x40, 0x00, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9
    ])
    assert.deepEqual(readImageDimensions(jpeg), { width: 128, height: 64, format: 'jpeg' })

    const gif = Buffer.alloc(20)
    gif.write('GIF89a', 0, 'ascii')
    gif.writeUInt16LE(320, 6)
    gif.writeUInt16LE(200, 8)
    assert.deepEqual(readImageDimensions(gif), { width: 320, height: 200, format: 'gif' })

    const vp8xPayload = Buffer.alloc(10)
    vp8xPayload.writeUIntLE(255, 4, 3) // width 256
    vp8xPayload.writeUIntLE(127, 7, 3) // height 128
    const vp8x = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([22, 0, 0, 0]),
      Buffer.from('WEBPVP8X', 'ascii'),
      Buffer.from([10, 0, 0, 0]),
      vp8xPayload
    ])
    assert.deepEqual(readImageDimensions(vp8x), { width: 256, height: 128, format: 'webp' })

    const width = 123
    const height = 45
    const bits = (width - 1) | ((height - 1) << 14)
    const vp8lPayload = Buffer.alloc(5)
    vp8lPayload[0] = 0x2f
    vp8lPayload.writeUInt32LE(bits, 1)
    const vp8l = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([20, 0, 0, 0]),
      Buffer.from('WEBPVP8L', 'ascii'),
      Buffer.from([5, 0, 0, 0]),
      vp8lPayload,
      Buffer.from([0])
    ])
    assert.deepEqual(readImageDimensions(vp8l), { width, height, format: 'webp' })
  })
})
