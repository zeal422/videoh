#!/usr/bin/env node
/**
 * Minimal PNG decoder for the Export Still Frame battery step.
 *
 * Usage: node png-decode.mjs <file> <expected-width> <expected-height>
 *
 * Prints `widthxheight alpha=true|false black=true|false` on one line and
 * exits nonzero when the file is not an 8-bit RGB/RGBA PNG, the dimensions do
 * not match, or the pixel data cannot be decoded. Alpha and black are checked
 * for EVERY pixel and the filter byte is validated, so an edge defect cannot
 * hide between grid samples. RGB images with tRNS transparency are rejected
 * instead of being silently treated as opaque. This keeps the still-frame
 * export proof self-contained, with no image dependency in the app.
 */
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const [file, rawWantW, rawWantH] = process.argv.slice(2)
const wantW = Number(rawWantW)
const wantH = Number(rawWantH)
const f = readFileSync(file)
if (f.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not PNG')

let crcTable = null
function crc32(buffer) {
  if (crcTable === null) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

let offset = 8
let width = 0
let height = 0
let bitDepth = 0
let colorType = 0
let trns = null
let sawIend = false
const idat = []
while (offset < f.length) {
  if (offset + 12 > f.length) throw new Error('truncated PNG chunk header')
  const length = f.readUInt32BE(offset)
  if (length > f.length - offset - 12) throw new Error('truncated PNG chunk body')
  const typeBuffer = f.subarray(offset + 4, offset + 8)
  const type = typeBuffer.toString()
  const data = f.subarray(offset + 8, offset + 8 + length)
  const storedCrc = f.readUInt32BE(offset + 8 + length)
  const actualCrc = crc32(f.subarray(offset + 4, offset + 8 + length))
  if (storedCrc !== actualCrc) throw new Error(`bad PNG CRC in ${type}`)
  if (type === 'IHDR') {
    width = data.readUInt32BE(0)
    height = data.readUInt32BE(4)
    bitDepth = data[8]
    colorType = data[9]
  }
  if (type === 'tRNS') trns = data
  if (type === 'IDAT') idat.push(data)
  if (type === 'IEND') {
    if (length !== 0) throw new Error('PNG IEND chunk is not empty')
    sawIend = true
    break
  }
  offset += 12 + length
}
if (!sawIend) throw new Error('PNG has no IEND chunk')
if (width !== wantW || height !== wantH) {
  throw new Error(`dimensions ${width}x${height} != ${wantW}x${wantH}`)
}
if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`)
const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0
if (!bpp) throw new Error(`unsupported color type ${colorType}`)
if (colorType === 2 && trns !== null) {
  throw new Error('RGB tRNS transparency is not supported')
}

const raw = inflateSync(Buffer.concat(idat))
const stride = width * bpp
const expected = height * (stride + 1)
if (raw.length !== expected) {
  throw new Error(`truncated PNG data: ${raw.length} bytes, expected ${expected}`)
}
const pixels = Buffer.alloc(height * stride)
let p = 0
for (let y = 0; y < height; y += 1) {
  const filter = raw[p++]
  if (filter > 4) throw new Error(`unsupported scanline filter ${filter}`)
  for (let x = 0; x < stride; x += 1) {
    const value = raw[p++]
    const left = x >= bpp ? pixels[y * stride + x - bpp] : 0
    const above = y > 0 ? pixels[(y - 1) * stride + x] : 0
    const aboveLeft = x >= bpp && y > 0 ? pixels[(y - 1) * stride + x - bpp] : 0
    let predictor = 0
    if (filter === 1) predictor = left
    else if (filter === 2) predictor = above
    else if (filter === 3) predictor = Math.floor((left + above) / 2)
    else if (filter === 4) {
      const pa = Math.abs(above - aboveLeft)
      const pb = Math.abs(left - aboveLeft)
      const pc = Math.abs(left + above - 2 * aboveLeft)
      predictor = pa <= pb && pa <= pc ? left : pb <= pc ? above : aboveLeft
    }
    pixels[y * stride + x] = (value + predictor) & 255
  }
}

let alpha = true
let black = true
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const i = y * stride + x * bpp
    if (bpp === 4 && pixels[i + 3] !== 255) alpha = false
    if (pixels[i] !== 0 || pixels[i + 1] !== 0 || pixels[i + 2] !== 0) black = false
  }
}
console.log(`${width}x${height} alpha=${alpha} black=${black}`)
