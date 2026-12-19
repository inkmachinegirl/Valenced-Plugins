import { before as valencedBefore } from '@valenced/patcher'

/**
 * Proxy-safe `before`.
 *
 * Newer Valenced builds wrap patch targets in a Proxy (`createProxyTarget`). On action creators
 * such as `ActionSheetActionCreators`, which have non-configurable properties, Valenced's own
 * `before` throws at patch time ("getOwnPropertyDescriptor trap result is not configurable").
 * This wrapper tries Valenced's patcher first and falls back to a plain method swap with the same
 * hook calling convention. Hook: `(args) => newArgs | void`.
 */
type AnyFn = (...a: any[]) => any

export function softBefore(
	obj: any,
	key: string,
	hook: (this: any, args: any[]) => any[] | void,
): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedBefore(obj, key, hook as never)
	} catch {}
	const orig = obj[key] as AnyFn
	const patched = function (this: any, ...args: any[]) {
		let next = args
		try {
			const r = hook.call(this, args)
			if (Array.isArray(r)) next = r
		} catch {}
		return orig.apply(this, next)
	}
	try {
		obj[key] = patched
		if (obj[key] !== patched)
			Object.defineProperty(obj, key, {
				value: patched,
				writable: true,
				configurable: true,
			})
		if (obj[key] !== patched) return () => {}
		return () => {
			try {
				if (obj[key] === patched) obj[key] = orig
			} catch {}
		}
	} catch {
		return () => {}
	}
}
