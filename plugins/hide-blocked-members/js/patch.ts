import { instead as valencedInstead } from '@valenced/patcher'

/**
 * Proxy-safe `instead`.
 *
 * Newer Valenced builds wrap patch targets in a Proxy (`createProxyTarget`). On Flux stores such as
 * `RelationshipStore`, which have non-configurable properties, that trips a Proxy invariant
 * ("getOwnPropertyDescriptor trap result is not configurable") and Valenced's own `instead` throws
 * during the cold-boot sequence, so the plugin never starts (Valenced then disables it). This wrapper
 * tries Valenced's patcher first and, only if it throws, falls back to a plain method swap with the
 * exact same hook calling convention, so behaviour is unchanged.
 *
 * Hook: `(args, orig) => any`, with `this` the call's `this`.
 */
type AnyFn = (...a: any[]) => any

export function softInstead(
	obj: any,
	key: string,
	hook: (this: any, args: any[], orig: AnyFn) => any,
): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedInstead(obj, key, hook as never)
	} catch {}
	const orig = obj[key] as AnyFn
	const patched = function (this: any, ...args: any[]) {
		return hook.call(this, args, orig)
	}
	try {
		Object.defineProperty(patched, 'name', {
			value: orig.name ?? '',
			configurable: true,
		})
	} catch {}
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
