import { blank } from './png'
import type { Bitmap } from './png'

/**
 * Draws a status where Discord puts it: the bottom-right of the avatar, with a ring in the chat's
 * background colour around it (Discord cuts the avatar there; painting the background colour over
 * the avatar's edge looks the same).
 *
 * The canvas is an avatar decoration: Discord draws decorations 1.2× the avatar's size, centred,
 * so the avatar fills the middle 1/1.2 of it.
 */

export type Status =
	| 'online'
	| 'idle'
	| 'dnd'
	| 'offline'
	| 'streaming'
	| 'mobile'
export type DotSize = 'small' | 'normal' | 'large'

export const COLORS: Record<Status, string> = {
	online: '#43a25a',
	mobile: '#43a25a',
	idle: '#ca9654',
	dnd: '#d83a42',
	offline: '#82838b',
	streaming: '#9147ff',
}

const RADIUS: Record<DotSize, number> = {
	small: 0.11,
	normal: 0.135,
	large: 0.165,
}
export const DECORATION_SCALE = 1.2
export const CANVAS = 160

const rgb = (hex: string) => {
	const n = Number.parseInt(hex.replace('#', ''), 16)
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Paints [alpha] (0..1) of [color] over pixel i. */
function blend(d: Uint8Array, i: number, color: number[], alpha: number) {
	if (alpha <= 0) return
	const da = d[i + 3] / 255
	const oa = alpha + da * (1 - alpha)
	for (let k = 0; k < 3; k++)
		d[i + k] = Math.round((color[k] * alpha + d[i + k] * da * (1 - alpha)) / oa)
	d[i + 3] = Math.round(oa * 255)
}

/** How much of the 4×4 sub-pixel grid of pixel (x, y) is inside [inside]. */
function coverage(
	x: number,
	y: number,
	inside: (px: number, py: number) => boolean,
): number {
	let n = 0
	for (let sy = 0; sy < 4; sy++)
		for (let sx = 0; sx < 4; sx++)
			if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) n++
	return n / 16
}

/** The status' shape around (0, 0) for a dot of radius r: true where it's coloured. */
function shape(status: Status, r: number): (x: number, y: number) => boolean {
	const inCircle = (x: number, y: number, cx: number, cy: number, rr: number) =>
		(x - cx) ** 2 + (y - cy) ** 2 <= rr * rr
	switch (status) {
		case 'idle':
			// A moon: the dot with a circle bitten out of its top-left.
			return (x, y) =>
				inCircle(x, y, 0, 0, r) &&
				!inCircle(x, y, -0.48 * r, -0.48 * r, 0.62 * r)
		case 'dnd':
			// A bar across the middle.
			return (x, y) =>
				inCircle(x, y, 0, 0, r) &&
				!(Math.abs(x) < 0.62 * r && Math.abs(y) < 0.2 * r)
		case 'offline':
			return (x, y) => inCircle(x, y, 0, 0, r) && !inCircle(x, y, 0, 0, 0.5 * r)
		case 'streaming':
			// A play triangle.
			return (x, y) => {
				if (!inCircle(x, y, 0, 0, r)) return false
				const tx = x + 0.12 * r
				return !(
					tx > -0.32 * r &&
					tx < 0.48 * r &&
					Math.abs(y) < (0.48 * r - tx) * 0.62 &&
					Math.abs(y) < 0.42 * r
				)
			}
		case 'mobile': {
			// A phone: a rounded upright rectangle with a screen.
			const w = 0.62 * r
			const h = r
			return (x, y) => {
				const inBody = Math.abs(x) <= w && Math.abs(y) <= h
				if (!inBody) return false
				const corner = 0.3 * r
				const cx = Math.abs(x) - (w - corner)
				const cy = Math.abs(y) - (h - corner)
				if (cx > 0 && cy > 0 && cx * cx + cy * cy > corner * corner)
					return false
				const screen =
					Math.abs(x) < w - 0.2 * r && y > -h + 0.22 * r && y < h - 0.42 * r
				return !screen
			}
		}
		default:
			return (x, y) => inCircle(x, y, 0, 0, r)
	}
}

/**
 * Draws [status] on [canvas] (a decoration-sized square) in place. [ring] is the chat's background
 * colour, or null for no ring.
 */
export function drawStatus(
	canvas: Bitmap,
	status: Status,
	size: DotSize,
	ring: string | null,
): Bitmap {
	const S = canvas.width
	const avatar = S / DECORATION_SCALE
	const left = (S - avatar) / 2
	const r = RADIUS[size] * avatar
	const cx = left + avatar * 0.85
	const cy = left + avatar * 0.85
	const R = r + avatar * 0.065
	const d = canvas.data
	const ringRgb = ring ? rgb(ring) : null
	const dotRgb = rgb(COLORS[status])
	const ringR = status === 'mobile' ? R * 1.05 : R
	const inShape = shape(status, r)
	const x0 = Math.max(0, Math.floor(cx - ringR - 1))
	const x1 = Math.min(S - 1, Math.ceil(cx + ringR + 1))
	for (let y = x0; y <= x1; y++)
		for (let x = x0; x <= x1; x++) {
			const i = (y * S + x) * 4
			if (ringRgb)
				blend(
					d,
					i,
					ringRgb,
					coverage(
						x,
						y,
						(px, py) => (px - cx) ** 2 + (py - cy) ** 2 <= ringR * ringR,
					),
				)
			blend(
				d,
				i,
				dotRgb,
				coverage(x, y, (px, py) => inShape(px - cx, py - cy)),
			)
		}
	return canvas
}

/** A decoration-sized canvas with only the status on it. */
export const dotOnly = (status: Status, size: DotSize, ring: string | null) =>
	drawStatus(blank(CANVAS, CANVAS), status, size, ring)
