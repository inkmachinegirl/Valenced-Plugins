import { instead as valencedInstead } from '@valenced/patcher'

type Replacement = (this: any, args: any[], orig: (...a: any[]) => any) => any

/**
 * `instead`, but it never throws.
 *
 * Newer Valenced builds wrap the patch target in a Proxy (`createProxyTarget`). On some objects —
 * a Flux store, a module whose method is non-configurable — that trips a Proxy invariant
 * ("getOwnPropertyDescriptor trap result is not configurable") and `instead` throws, which took
 * the whole plugin down when it happened during `start`.
 *
 * When Valenced's own patch throws we fall back to a plain method swap. Discord's action objects
 * and store instances allow it, so the feature keeps working; if even that is refused (a truly
 * read-only property) we give up quietly instead of crashing.
 */
export function softInstead(
	obj: any,
	key: string,
	replacement: Replacement,
): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedInstead(obj, key, replacement as never)
	} catch {}
	try {
		const orig = obj[key] as (...a: any[]) => any
		const patched = function (this: any, ...args: any[]) {
			return replacement.call(this, args, orig)
		}
		try {
			Object.defineProperty(patched, 'name', {
				value: orig.name,
				configurable: true,
			})
		} catch {}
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
