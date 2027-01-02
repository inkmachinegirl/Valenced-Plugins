/**
 * `instead` without Valenced's patcher, a plain function swap. Two `instead` hooks of the patcher
 * on one method can call each other forever once any other plugin hooked it first, and newer builds
 * can throw on Discord's action creators ("getOwnPropertyDescriptor trap result"). A plain
 * function has neither problem, whatever the order plugins start in.
 *
 * Undoing puts the original back, or, if something wrapped it since, only passes calls through.
 * Returns undefined when the method can't be replaced.
 */
type AnyFn = (...args: any[]) => any

export function wrapMethod(
	host: any,
	key: string,
	hook: (this: any, args: any[], original: AnyFn) => any,
): (() => void) | undefined {
	const original = host?.[key]
	if (typeof original !== 'function') return undefined
	let active = true
	const wrapper = function (this: unknown, ...args: any[]) {
		return active ? hook.call(this, args, original) : original.apply(this, args)
	}
	const put = (value: AnyFn) => {
		try {
			host[key] = value
		} catch {}
		// An export defined with a getter.
		if (host[key] !== value)
			try {
				Object.defineProperty(host, key, {
					value,
					writable: true,
					configurable: true,
					enumerable: true,
				})
			} catch {}
		return host[key] === value
	}
	if (!put(wrapper)) return undefined
	return () => {
		active = false
		if (host[key] === wrapper) put(original)
	}
}
