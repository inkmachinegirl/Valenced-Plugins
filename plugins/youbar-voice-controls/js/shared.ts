import type { JsonStorage } from '@valenced/json-storage'

/** Buttons we can add to the YouBar, in the order they render (left of the bell). */
export type ButtonKey = 'mute' | 'deafen' | 'settings' | 'dm' | 'favorites'

export interface Settings {
	/** Hide the whole account bar while you're in a voice call. */
	hideInCall: boolean
	mute: boolean
	deafen: boolean
	settings: boolean
	dm: boolean
	favorites: boolean
}

export const DefaultSettings: Settings = {
	hideInCall: false,
	mute: true,
	deafen: true,
	settings: true,
	dm: false,
	favorites: false,
}

/** Left-to-right render order of the injected buttons; the bell stays on the far right. */
export const BUTTON_ORDER: ButtonKey[] = [
	'mute',
	'deafen',
	'dm',
	'favorites',
	'settings',
]

/** Patched components register a re-render callback so a settings change applies live. */
export const listeners = new Set<() => void>()

export function notify() {
	for (const listener of listeners) listener()
}

/** Merge stored settings over the defaults, so a missing key never reads `undefined`. */
export function resolve(cache?: Partial<Settings>): Settings {
	return { ...DefaultSettings, ...cache }
}

export function save(storage: JsonStorage<Settings>, patch: Partial<Settings>) {
	storage.set(patch)
	notify()
}
