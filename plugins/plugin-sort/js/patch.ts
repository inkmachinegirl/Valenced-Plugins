import { before as valencedBefore } from '@valenced/patcher'

type BeforeHook = (args: any[]) => any[] | void

/**
 * `before`, but it never throws.
 *
 * Newer Valenced builds wrap the patch target in a Proxy (`createProxyTarget`). On some objects —
 * a Flux action creator, a module whose method is non-configurable — that trips a Proxy invariant
 * ("getOwnPropertyDescriptor trap result is not configurable") and `before` throws, which took the
 * whole plugin down when it happened during `start`.
 *
 * When Valenced's own patch throws we fall back to a plain method swap that runs the hook before
 * the original (and uses the args it returns, matching `before`). Discord's action objects allow
 * it, so the feature keeps working; if even that is refused we give up quietly instead of crashing.
 */
export function softBefore(
	obj: any,
	key: string,
	hook: BeforeHook,
): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedBefore(obj, key, hook as never)
	} catch {}
	try {
		const orig = obj[key] as (...a: any[]) => any
		const patched = function (this: any, ...args: any[]) {
			let next = args
			try {
				const changed = hook(args)
				if (Array.isArray(changed)) next = changed
			} catch {}
			return orig.apply(this, next)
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
