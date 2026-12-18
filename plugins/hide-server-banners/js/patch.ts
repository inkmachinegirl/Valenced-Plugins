import { after as valencedAfter } from '@valenced/patcher'

type AfterHook = (result: any) => any

/**
 * `after`, but it never throws.
 *
 * Newer Valenced builds wrap the patch target in a Proxy (`createProxyTarget`). On some objects —
 * a Flux store, a module whose method is non-configurable — that trips a Proxy invariant
 * ("getOwnPropertyDescriptor trap result is not configurable") and `after` throws, which took the
 * whole plugin down when it happened during `start`.
 *
 * When Valenced's own patch throws we fall back to a plain method swap that runs the original and
 * passes its result through the hook (a returned value replaces the result, matching `after`).
 * Discord's store instances allow it, so the feature keeps working; if even that is refused we give
 * up quietly instead of crashing.
 */
export function softAfter(obj: any, key: string, hook: AfterHook): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedAfter(obj, key, hook as never)
	} catch {}
	try {
		const orig = obj[key] as (...a: any[]) => any
		const patched = function (this: any, ...args: any[]) {
			const result = orig.apply(this, args)
			try {
				const replaced = hook(result)
				return replaced === undefined ? result : replaced
			} catch {
				return result
			}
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
