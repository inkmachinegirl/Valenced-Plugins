import { unzlibSync, zlibSync } from 'fflate'

/**
 * Just enough PNG to read an avatar decoration and write one back: 8-bit (and palette 1/2/4/8-bit)
 * images without interlacing, turned into RGBA and back. fflate (MIT) does the zlib part.
 */

export interface Bitmap {
	width: number
	height: number
	/** RGBA, 4 bytes a pixel, rows top to bottom. */
	data: Uint8Array
}

export function blank(width: number, height: number): Bitmap {
	return { width, height, data: new Uint8Array(width * height * 4) }
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

let crcTable: Uint32Array | undefined
function crc32(bytes: Uint8Array, start: number, end: number): number {
	if (!crcTable) {
		crcTable = new Uint32Array(256)
		for (let n = 0; n < 256; n++) {
			let c = n
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
			crcTable[n] = c >>> 0
		}
	}
	let c = 0xffffffff
	for (let i = start; i < end; i++)
		c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}

const u32 = (b: Uint8Array, i: number) =>
	((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0

/** Decodes a PNG (the first frame, for an animated one). Throws on anything it can't read. */
export function decodePng(bytes: Uint8Array): Bitmap {
	for (let i = 0; i < 8; i++)
		if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG')
	let width = 0
	let height = 0
	let depth = 0
	let type = 0
	let palette: Uint8Array | undefined
	let trns: Uint8Array | undefined
	const idat: Uint8Array[] = []
	let p = 8
	while (p + 8 <= bytes.length) {
		const len = u32(bytes, p)
		const name = String.fromCharCode(
			bytes[p + 4],
			bytes[p + 5],
			bytes[p + 6],
			bytes[p + 7],
		)
		const body = bytes.subarray(p + 8, p + 8 + len)
		if (name === 'IHDR') {
			width = u32(body, 0)
			height = u32(body, 4)
			depth = body[8]
			type = body[9]
			if (body[12] !== 0) throw new Error('interlaced PNG')
		} else if (name === 'PLTE') palette = body
		else if (name === 'tRNS') trns = body
		else if (name === 'IDAT') idat.push(body)
		else if (name === 'IEND') break
		p += 12 + len
	}
	if (!width || !height || !idat.length) throw new Error('empty PNG')
	const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6]
	if (!channels) throw new Error(`PNG colour type ${type}`)
	if (depth !== 8 && !(type === 3 && [1, 2, 4].includes(depth)))
		throw new Error(`PNG depth ${depth}`)

	let total = 0
	for (const c of idat) total += c.length
	const packed = new Uint8Array(total)
	let o = 0
	for (const c of idat) {
		packed.set(c, o)
		o += c.length
	}
	const raw = unzlibSync(packed)

	const bpp = Math.max(1, (channels * depth) >> 3) // bytes per pixel for filtering
	const stride = Math.ceil((width * channels * depth) / 8)
	const lines = new Uint8Array(stride * height)
	let prev = new Uint8Array(stride)
	for (let y = 0; y < height; y++) {
		const f = raw[y * (stride + 1)]
		const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
		const line = lines.subarray(y * stride, (y + 1) * stride)
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? line[x - bpp] : 0
			const b = prev[x]
			const c = x >= bpp ? prev[x - bpp] : 0
			let v = src[x]
			if (f === 1) v += a
			else if (f === 2) v += b
			else if (f === 3) v += (a + b) >> 1
			else if (f === 4) {
				const pa = Math.abs(b - c)
				const pb = Math.abs(a - c)
				const pc = Math.abs(a + b - 2 * c)
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
			}
			line[x] = v & 0xff
		}
		prev = line
	}

	const out = blank(width, height)
	const d = out.data
	for (let y = 0; y < height; y++) {
		const line = lines.subarray(y * stride, (y + 1) * stride)
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4
			if (type === 6) {
				d[i] = line[x * 4]
				d[i + 1] = line[x * 4 + 1]
				d[i + 2] = line[x * 4 + 2]
				d[i + 3] = line[x * 4 + 3]
			} else if (type === 2) {
				d[i] = line[x * 3]
				d[i + 1] = line[x * 3 + 1]
				d[i + 2] = line[x * 3 + 2]
				const opaque =
					!trns ||
					trns.length < 6 ||
					line[x * 3] !== trns[1] ||
					line[x * 3 + 1] !== trns[3] ||
					line[x * 3 + 2] !== trns[5]
				d[i + 3] = opaque ? 255 : 0
			} else if (type === 0) {
				d[i] = d[i + 1] = d[i + 2] = line[x]
				d[i + 3] = trns && trns.length >= 2 && line[x] === trns[1] ? 0 : 255
			} else if (type === 4) {
				d[i] = d[i + 1] = d[i + 2] = line[x * 2]
				d[i + 3] = line[x * 2 + 1]
			} else {
				const bit = x * depth
				const index =
					(line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
				d[i] = palette?.[index * 3] ?? 0
				d[i + 1] = palette?.[index * 3 + 1] ?? 0
				d[i + 2] = palette?.[index * 3 + 2] ?? 0
				d[i + 3] = trns && index < trns.length ? trns[index] : 255
			}
		}
	}
	return out
}

function chunk(name: string, body: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + body.length)
	const len = body.length
	out[0] = len >>> 24
	out[1] = (len >>> 16) & 0xff
	out[2] = (len >>> 8) & 0xff
	out[3] = len & 0xff
	for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i)
	out.set(body, 8)
	const c = crc32(out, 4, 8 + len)
	out[8 + len] = c >>> 24
	out[9 + len] = (c >>> 16) & 0xff
	out[10 + len] = (c >>> 8) & 0xff
	out[11 + len] = c & 0xff
	return out
}

/** An RGBA PNG of [bmp]. */
export function encodePng(bmp: Bitmap): Uint8Array {
	const { width, height, data } = bmp
	const stride = width * 4
	const raw = new Uint8Array((stride + 1) * height)
	for (let y = 0; y < height; y++) {
		// Filter "sub": smaller output for the mostly empty, flat areas around a dot.
		const at = y * (stride + 1)
		raw[at] = 1
		for (let x = 0; x < stride; x++) {
			const v = data[y * stride + x]
			raw[at + 1 + x] = (v - (x >= 4 ? data[y * stride + x - 4] : 0)) & 0xff
		}
	}
	const ihdr = new Uint8Array(13)
	ihdr.set([
		width >>> 24,
		(width >>> 16) & 255,
		(width >>> 8) & 255,
		width & 255,
		height >>> 24,
		(height >>> 16) & 255,
		(height >>> 8) & 255,
		height & 255,
		8,
		6,
		0,
		0,
		0,
	])
	const parts = [
		Uint8Array.from(SIGNATURE),
		chunk('IHDR', ihdr),
		chunk('IDAT', zlibSync(raw, { level: 6 })),
		chunk('IEND', new Uint8Array(0)),
	]
	let total = 0
	for (const c of parts) total += c.length
	const out = new Uint8Array(total)
	let o = 0
	for (const c of parts) {
		out.set(c, o)
		o += c.length
	}
	return out
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export function base64(bytes: Uint8Array): string {
	let s = ''
	let i = 0
	for (; i + 2 < bytes.length; i += 3) {
		const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
		s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]
	}
	if (i < bytes.length) {
		const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8)
		s +=
			B64[n >> 18] +
			B64[(n >> 12) & 63] +
			(i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') +
			'='
	}
	return s
}

export const dataUri = (bmp: Bitmap) =>
	`data:image/png;base64,${base64(encodePng(bmp))}`

/** Nearest-neighbour-free resize (box/bilinear) so any decoration size fits the canvas. */
export function resize(src: Bitmap, size: number): Bitmap {
	if (src.width === size && src.height === size) return src
	const out = blank(size, size)
	const sx = src.width / size
	const sy = src.height / size
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const fx = Math.min(src.width - 1.001, Math.max(0, (x + 0.5) * sx - 0.5))
			const fy = Math.min(src.height - 1.001, Math.max(0, (y + 0.5) * sy - 0.5))
			const x0 = Math.floor(fx)
			const y0 = Math.floor(fy)
			const tx = fx - x0
			const ty = fy - y0
			const o = (y * size + x) * 4
			// Premultiplied, so transparent pixels don't bleed colour into edges.
			let a = 0
			const acc = [0, 0, 0]
			for (const [xx, yy, w] of [
				[x0, y0, (1 - tx) * (1 - ty)],
				[x0 + 1, y0, tx * (1 - ty)],
				[x0, y0 + 1, (1 - tx) * ty],
				[x0 + 1, y0 + 1, tx * ty],
			]) {
				const i = (yy * src.width + xx) * 4
				const al = (src.data[i + 3] / 255) * w
				a += al
				acc[0] += src.data[i] * al
				acc[1] += src.data[i + 1] * al
				acc[2] += src.data[i + 2] * al
			}
			if (a > 0) {
				out.data[o] = Math.round(acc[0] / a)
				out.data[o + 1] = Math.round(acc[1] / a)
				out.data[o + 2] = Math.round(acc[2] / a)
				out.data[o + 3] = Math.round(a * 255)
			}
		}
	return out
}
