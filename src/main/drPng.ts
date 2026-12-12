import { deflateSync, inflateSync } from 'node:zlib'

/**
 * Minimal dependency-free PNG codec for Dungeon Revealer fog bitmaps.
 * Decoder: non-interlaced 8-bit PNG, color types 0/2/3/4/6, filters 0–4.
 * Encoder: non-interlaced 8-bit RGBA PNG with filter type 0.
 */

export class DrPngError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DrPngError'
  }
}

export interface RgbaImage {
  width: number
  height: number
  /** tightly packed RGBA bytes, length = width * height * 4 */
  data: Buffer
}

// DR itself downsizes fog canvases to client texture limits (typically well
// below this). The cap prevents a malformed/malicious bitmap from turning one
// IPC call into a multi-hundred-MB allocation or deflate bomb.
export const DR_PNG_MAX_PIXELS = 32_000_000

export function validatePngDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new DrPngError('PNG má neplatné rozměry')
  }
  if (width * height > DR_PNG_MAX_PIXELS) {
    throw new DrPngError(`PNG bitmapa je příliš velká (maximum ${DR_PNG_MAX_PIXELS} pixelů)`)
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  if (!/^[A-Za-z]{4}$/.test(type)) throw new DrPngError(`Neplatný PNG chunk ${type}`)
  const typeBuffer = Buffer.from(type, 'ascii')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  typeBuffer.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length)
  return out
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

interface PngHeader {
  width: number
  height: number
  bitDepth: number
  colorType: number
  compression: number
  filter: number
  interlace: number
}

function validateSignature(input: Buffer): void {
  if (input.length < PNG_SIGNATURE.length || !input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new DrPngError('Soubor není platné PNG')
  }
}

function readHeader(input: Buffer): PngHeader {
  validateSignature(input)
  if (input.length < 33 || input.readUInt32BE(8) !== 13 || input.toString('ascii', 12, 16) !== 'IHDR') {
    throw new DrPngError('PNG nemá platnou IHDR hlavičku')
  }
  return {
    width: input.readUInt32BE(16),
    height: input.readUInt32BE(20),
    bitDepth: input[24],
    colorType: input[25],
    compression: input[26],
    filter: input[27],
    interlace: input[28]
  }
}

export function readPngDimensions(input: Buffer): { width: number; height: number } {
  const ihdr = readHeader(input)
  if (!Number.isSafeInteger(ihdr.width) || !Number.isSafeInteger(ihdr.height) || ihdr.width <= 0 || ihdr.height <= 0) {
    throw new DrPngError('PNG má neplatné rozměry')
  }
  return { width: ihdr.width, height: ihdr.height }
}

function samplesPerPixel(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1 // grayscale
    case 2:
      return 3 // RGB
    case 3:
      return 1 // palette index
    case 4:
      return 2 // grayscale + alpha
    case 6:
      return 4 // RGBA
    default:
      throw new DrPngError(`Nepodporovaný PNG color type ${colorType}; podporované jsou 8-bit RGBA/RGB/grayscale/paleta`)
  }
}

function unfilterScanlines(raw: Buffer, width: number, height: number, bpp: number): Buffer {
  const stride = width * bpp
  const expected = height * (stride + 1)
  if (raw.length !== expected) {
    throw new DrPngError(`PNG data mají neočekávanou délku (${raw.length}, čekáno ${expected})`)
  }
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (stride + 1)]
    if (filterType > 4) throw new DrPngError(`Nepodporovaný PNG filter type ${filterType}`)
    const rawRow = y * (stride + 1) + 1
    const outRow = y * stride
    const prevRow = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[rawRow + x]
      const left = x >= bpp ? out[outRow + x - bpp] : 0
      const up = y > 0 ? out[prevRow + x] : 0
      const upLeft = y > 0 && x >= bpp ? out[prevRow + x - bpp] : 0
      let reconstructed: number
      switch (filterType) {
        case 0:
          reconstructed = value
          break
        case 1:
          reconstructed = value + left
          break
        case 2:
          reconstructed = value + up
          break
        case 3:
          reconstructed = value + Math.floor((left + up) / 2)
          break
        default:
          reconstructed = value + paethPredictor(left, up, upLeft)
          break
      }
      out[outRow + x] = reconstructed & 0xff
    }
  }
  return out
}

function expandToRgba(
  pixels: Buffer,
  width: number,
  height: number,
  colorType: number,
  palette: Buffer | null,
  transparency: Buffer | null
): Buffer {
  const count = width * height
  const out = Buffer.alloc(count * 4)
  const spp = samplesPerPixel(colorType)
  for (let i = 0; i < count; i++) {
    const src = i * spp
    const dst = i * 4
    switch (colorType) {
      case 0: {
        const gray = pixels[src]
        out[dst] = gray
        out[dst + 1] = gray
        out[dst + 2] = gray
        out[dst + 3] = 255
        break
      }
      case 2:
        out[dst] = pixels[src]
        out[dst + 1] = pixels[src + 1]
        out[dst + 2] = pixels[src + 2]
        out[dst + 3] = 255
        break
      case 3: {
        const index = pixels[src]
        const p = index * 3
        if (!palette || p + 2 >= palette.length) throw new DrPngError('PNG paleta je neplatná nebo neúplná')
        out[dst] = palette[p]
        out[dst + 1] = palette[p + 1]
        out[dst + 2] = palette[p + 2]
        out[dst + 3] = transparency && index < transparency.length ? transparency[index] : 255
        break
      }
      case 4: {
        const gray = pixels[src]
        out[dst] = gray
        out[dst + 1] = gray
        out[dst + 2] = gray
        out[dst + 3] = pixels[src + 1]
        break
      }
      case 6:
        out[dst] = pixels[src]
        out[dst + 1] = pixels[src + 1]
        out[dst + 2] = pixels[src + 2]
        out[dst + 3] = pixels[src + 3]
        break
    }
  }
  return out
}

export function decodeRgbaPng(input: Buffer): RgbaImage {
  const ihdr = readHeader(input)
  validatePngDimensions(ihdr.width, ihdr.height)
  if (ihdr.bitDepth !== 8) throw new DrPngError(`Nepodporovaná bitová hloubka PNG ${ihdr.bitDepth}; podporovaná je 8-bit`)
  if (ihdr.compression !== 0 || ihdr.filter !== 0) throw new DrPngError('Nepodporovaná PNG komprese/filter metoda')
  if (ihdr.interlace !== 0) throw new DrPngError('Interlaced PNG není podporované')
  const spp = samplesPerPixel(ihdr.colorType)
  const idat: Buffer[] = []
  let palette: Buffer | null = null
  let transparency: Buffer | null = null
  let sawIend = false

  let offset = 8
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset)
    const type = input.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const crcEnd = dataEnd + 4
    if (crcEnd > input.length) throw new DrPngError('PNG je zkrácené nebo poškozené')
    const data = input.subarray(dataStart, dataEnd)
    const expectedCrc = input.readUInt32BE(dataEnd)
    const actualCrc = crc32(Buffer.concat([Buffer.from(type, 'ascii'), data]))
    if (actualCrc !== expectedCrc) throw new DrPngError(`PNG chunk ${type} má neplatné CRC`)

    if (type === 'IDAT') idat.push(Buffer.from(data))
    else if (type === 'PLTE') palette = Buffer.from(data)
    else if (type === 'tRNS') transparency = Buffer.from(data)
    else if (type === 'IEND') {
      sawIend = true
      break
    }
    offset = crcEnd
  }
  if (!sawIend) throw new DrPngError('PNG neobsahuje IEND')
  if (!idat.length) throw new DrPngError('PNG neobsahuje IDAT data')
  if (ihdr.colorType === 3 && !palette) throw new DrPngError('Palettové PNG neobsahuje PLTE')

  let inflated: Buffer
  const expectedInflated = ihdr.height * (ihdr.width * spp + 1)
  try {
    inflated = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedInflated })
  } catch (err) {
    throw new DrPngError(`PNG compression data nejdou dekódovat: ${err instanceof Error ? err.message : String(err)}`)
  }
  const pixels = unfilterScanlines(inflated, ihdr.width, ihdr.height, spp)
  return {
    width: ihdr.width,
    height: ihdr.height,
    data: expandToRgba(pixels, ihdr.width, ihdr.height, ihdr.colorType, palette, transparency)
  }
}

export function encodeRgbaPng(width: number, height: number, data: Buffer | Uint8Array): Buffer {
  validatePngDimensions(width, height)
  if (width > 0x7fffffff || height > 0x7fffffff) throw new DrPngError('PNG rozměry jsou příliš velké')
  const expected = width * height * 4
  if (data.length !== expected) throw new DrPngError(`RGBA data mají délku ${data.length}, čekáno ${expected}`)

  const stride = width * 4
  const scanlines = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    scanlines[y * (stride + 1)] = 0 // filter type 0 — deterministic and simple
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(scanlines, y * (stride + 1) + 1)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp'

function readWebpDimensions(input: Buffer): { width: number; height: number } {
  if (input.length < 20 || input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WEBP') {
    throw new DrPngError('Soubor není platný WebP')
  }
  let offset = 12
  while (offset + 8 <= input.length) {
    const type = input.toString('ascii', offset, offset + 4)
    const size = input.readUInt32LE(offset + 4)
    const payload = offset + 8
    if (payload + size > input.length) break
    if (type === 'VP8X' && size >= 10) {
      const width = 1 + input.readUIntLE(payload + 4, 3)
      const height = 1 + input.readUIntLE(payload + 7, 3)
      return { width, height }
    }
    if (type === 'VP8 ' && size >= 10) {
      // Lossy bitstream frame header: 3-byte tag, 0x9d012a start code,
      // then 14-bit little-endian dimensions.
      if (input[payload + 3] === 0x9d && input[payload + 4] === 0x01 && input[payload + 5] === 0x2a) {
        return {
          width: input.readUInt16LE(payload + 6) & 0x3fff,
          height: input.readUInt16LE(payload + 8) & 0x3fff
        }
      }
    }
    if (type === 'VP8L' && size >= 5 && input[payload] === 0x2f) {
      // Lossless bitstream packs width-1 in bits 0..13 and height-1 in bits 14..27.
      const bits = input.readUInt32LE(payload + 1)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    offset = payload + size + (size % 2)
  }
  throw new DrPngError('Nejdou přečíst rozměry WebP obrázku')
}

/** Dimensions-only reader for map backing images; full decode is intentionally PNG-only. */
export function readImageDimensions(input: Buffer): { width: number; height: number; format: ImageFormat } {
  if (input.length >= 8 && input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ...readPngDimensions(input), format: 'png' }
  }
  if (input.length >= 10 && input[0] === 0xff && input[1] === 0xd8) {
    let offset = 2
    while (offset + 3 < input.length) {
      while (offset < input.length && input[offset] === 0xff) offset++
      if (offset >= input.length) break
      const marker = input[offset++]
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) continue
      if (offset + 2 > input.length) break
      const length = input.readUInt16BE(offset)
      if (length < 2 || offset + length > input.length) break
      const isSof =
        (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      if (isSof && length >= 7) {
        return {
          height: input.readUInt16BE(offset + 3),
          width: input.readUInt16BE(offset + 5),
          format: 'jpeg'
        }
      }
      if (marker === 0xda) break // start of scan: metadata ended
      offset += length
    }
    throw new DrPngError('Nejdou přečíst rozměry JPEG obrázku')
  }
  if (input.length >= 10 && (input.toString('ascii', 0, 6) === 'GIF87a' || input.toString('ascii', 0, 6) === 'GIF89a')) {
    return { width: input.readUInt16LE(6), height: input.readUInt16LE(8), format: 'gif' }
  }
  if (input.length >= 20 && input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP') {
    return { ...readWebpDimensions(input), format: 'webp' }
  }
  throw new DrPngError('Nepodporovaný formát obrázku mapy; rozměry umím přečíst z PNG/JPEG/GIF/WebP')
}
