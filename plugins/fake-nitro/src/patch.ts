import {
	after as valencedAfter,
	before as valencedBefore,
	instead as valencedInstead,
} from '@valenced/patcher'

/**
 * Proxy-safe patch wrappers.
 *
 * Newer Valenced builds wrap patch targets in a Proxy (`createProxyTarget`). On module singletons,
 * action creators and Flux stores — which have non-configurable properties — that trips a Proxy
 * invariant ("getOwnPropertyDescriptor trap result is not configurable") and Valenced's own
 * `instead`/`before`/`after` throw, which silently killed every patch in this plugin on the newer
 * build. These wrappers try Valenced's patcher first and, only if it throws, fall back to a plain
 * method swap with the exact same hook calling convention, so behavior is unchanged.
 */

type AnyFn = (...a: any[]) => any

function copyName(to: AnyFn, from: AnyFn) {
	try {
		Object.defineProperty(to, 'name', {
			value: (from as any)?.name ?? '',
			configurable: true,
		})
	} catch {}
}

/** Install `patched` at obj[key]; returns an unpatch, or a no-op if the slot can't be written. */
function swap(obj: any, key: string, orig: AnyFn, patched: AnyFn): () => void {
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

/** `instead`, Proxy-safe. Hook: `(args, orig) => any`, `this` is the call's `this`. */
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
	copyName(patched, orig)
	return swap(obj, key, orig, patched)
}

/** `before`, Proxy-safe. Hook: `(args) => newArgs | void`. */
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
	copyName(patched, orig)
	return swap(obj, key, orig, patched)
}

/** `after`, Proxy-safe. Hook: `(result) => newResult | void`. */
export function softAfter(
	obj: any,
	key: string,
	hook: (this: any, result: any) => any,
): () => void {
	if (!obj || typeof obj[key] !== 'function') return () => {}
	try {
		return valencedAfter(obj, key, hook as never)
	} catch {}
	const orig = obj[key] as AnyFn
	const patched = function (this: any, ...args: any[]) {
		const res = orig.apply(this, args)
		try {
			const r = hook.call(this, res)
			return r === undefined ? res : r
		} catch {
			return res
		}
	}
	copyName(patched, orig)
	return swap(obj, key, orig, patched)
}
