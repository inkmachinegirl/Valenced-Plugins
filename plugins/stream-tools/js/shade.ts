import { cloneElement, isValidElement } from 'react'

/**
 * The dark edge at the top of the call screen is two layers `VoicePanelHeader` draws behind its
 * buttons (read from Discord 360.7):
 * - `HeaderBlur({ isHeaderHidden, scrollPosition, focused })`: a dark blur, on while a tile is focused.
 * - `ThemedHeaderBackgroundGradient({ baseColor, minHeight })`: black fading to clear.
 * Neither is exported by the header, so they are recognised by their props.
 */
const isShade = (props: any) =>
	!!props &&
	(('isHeaderHidden' in props &&
		'scrollPosition' in props &&
		'focused' in props) ||
		('baseColor' in props && 'minHeight' in props))

/** [node] without the two layers. Everything else, the buttons included, stays as it is. */
export function withoutShade(node: any, depth = 0): any {
	if (!isValidElement(node) || depth > 5) return node
	const props = (node as any).props
	if (isShade(props)) return null
	const kids = props?.children
	if (kids == null || typeof kids === 'function') return node
	if (!Array.isArray(kids)) {
		const next = withoutShade(kids, depth + 1)
		return next === kids ? node : cloneElement(node as any, undefined, next)
	}
	const next = kids.map(k => withoutShade(k, depth + 1))
	return next.every((k, i) => k === kids[i])
		? node
		: cloneElement(node as any, undefined, ...next)
}
