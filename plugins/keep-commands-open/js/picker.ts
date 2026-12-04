import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, before } from '@valenced/patcher'
import { findModule } from './find'

/**
 * Keeps Discord's expression picker (emoji / GIFs / stickers) open after you send from it.
 *
 * How the picker closes (bleelblep's trace of the 352.2 bundle, from UI Tweaks' "keep the GIF
 * picker open", GPL-3.0):
 *
 * - `modules/chat_input/native/useChatInputRefs.tsx` builds the chat box's handle,
 *   `chatInput.current`, with methods such as `handleSelectGIF`, `dismissKeyboard` and
 *   `openSystemKeyboard`.
 * - The picker's send handlers call a `handleSelect…` method, which sends with Discord's own
 *   `sendMessage` / `sendStickers` and then calls `dismissKeyboard()`; the picker then calls
 *   `openSystemKeyboard()`. Those two calls are what close it.
 *
 * So for a moment after a sticker, GIF or emoji is picked, one `dismissKeyboard` and one
 * `openSystemKeyboard` are skipped. The send itself is Discord's own call, unchanged. Methods are
 * matched by name (GIF / Sticker / Emoji), so builds that name them a little differently still
 * work; `sendStickers` also counts as a sticker pick, in case the picker sends stickers directly.
 */

type Kind = 'sticker' | 'gif' | 'emoji'
export type PickerSettings = { sticker: boolean; gif: boolean; emoji: boolean }

const REFS = 'modules/chat_input/native/useChatInputRefs.tsx'
const WRAPPED = Symbol.for('dev.ketsuyumi.keep-menus-open.picker')
/** How long after a pick the close calls are skipped (ms). */
const WINDOW = 1500

/** False once the plugin stops: chat boxes wrapped earlier then behave as Discord's own. */
let active = false
let settings: () => PickerSettings = () => ({
	sticker: true,
	gif: true,
	emoji: true,
})

/** What a pick may still skip: one of each close call, until `until`. */
let armed:
	| { kind: Kind; until: number; dismiss: boolean; open: boolean }
	| undefined

export const pickerDiag = {
	refs: 'Not loaded yet (open a chat)',
	methods: [] as string[],
	picks: [] as string[],
	sendStickers: 'Not found yet',
	last: 'Nothing sent yet',
}

const LABEL: Record<Kind, string> = {
	sticker: 'Sticker',
	gif: 'GIF',
	emoji: 'Emoji',
}

function kindOf(name: string): Kind | undefined {
	if (/gif/i.test(name)) return 'gif'
	if (/sticker/i.test(name)) return 'sticker'
	if (/emoji/i.test(name)) return 'emoji'
	return undefined
}

function arm(kind: Kind) {
	if (!active) return
	if (!settings()[kind]) {
		pickerDiag.last = `${LABEL[kind]} sent: picker closed (off in settings)`
		armed = undefined
		return
	}
	armed = { kind, until: Date.now() + WINDOW, dismiss: true, open: true }
	pickerDiag.last = `${LABEL[kind]} sent: keeping the picker open`
}

/** Whether this close call should be skipped, and notes it. */
function skip(which: 'dismiss' | 'open'): boolean {
	const a = armed
	if (!active || !a || Date.now() > a.until || !a[which]) return false
	a[which] = false
	if (!a.dismiss && !a.open) armed = undefined
	pickerDiag.last = `${LABEL[a.kind]} sent: kept the picker open (skipped ${
		which === 'dismiss' ? 'dismissKeyboard' : 'openSystemKeyboard'
	})`
	return true
}

function wrap(input: any) {
	if (!input || typeof input !== 'object' || input[WRAPPED]) return
	const { dismissKeyboard, openSystemKeyboard } = input
	if (
		typeof dismissKeyboard !== 'function' &&
		typeof openSystemKeyboard !== 'function'
	)
		return
	input[WRAPPED] = true

	const names: string[] = []
	for (const key of Object.keys(input))
		if (typeof input[key] === 'function') names.push(key)
	pickerDiag.methods = names
	pickerDiag.refs = 'Found'

	const picks: string[] = []
	for (const key of names) {
		if (key === 'dismissKeyboard' || key === 'openSystemKeyboard') continue
		if (!/^(handle|on|send|insert|select)/i.test(key)) continue
		const kind = kindOf(key)
		if (!kind) continue
		const orig = input[key]
		input[key] = function (this: unknown, ...args: unknown[]) {
			arm(kind)
			return Reflect.apply(orig, this, args)
		}
		picks.push(key)
	}
	pickerDiag.picks = picks

	if (typeof dismissKeyboard === 'function')
		input.dismissKeyboard = function (this: unknown, ...args: unknown[]) {
			if (skip('dismiss')) return undefined
			return Reflect.apply(dismissKeyboard, this, args)
		}
	if (typeof openSystemKeyboard === 'function')
		input.openSystemKeyboard = function (this: unknown, ...args: unknown[]) {
			if (skip('open')) return undefined
			return Reflect.apply(openSystemKeyboard, this, args)
		}
}

/** The handle may be filled in after the hook returns (on mount), so look again shortly after. */
function wrapRefs(refs: any) {
	const ref = refs?.chatInput
	if (!ref || typeof ref !== 'object') return
	if (ref.current) wrap(ref.current)
	else
		setTimeout(() => {
			try {
				wrap(ref.current)
			} catch {}
		}, 0)
}

/** Starts keeping the picker open; [read] gives the current switches. */
export function startPicker(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	read: () => PickerSettings,
) {
	settings = read
	active = true
	cleanup(
		findModule(REFS, [], (mod: any) => {
			if (typeof mod?.default !== 'function') {
				pickerDiag.refs = 'useChatInputRefs has an unknown shape'
				return
			}
			pickerDiag.refs = 'Loaded (waiting for a chat box)'
			cleanup(
				after(mod, 'default', (refs: any) => {
					try {
						wrapRefs(refs)
					} catch {}
					return refs
				}),
			)
		}),
	)
	// Stickers may be sent straight from the picker: count those as sticker picks too.
	let stickersDone = false
	cleanup(
		getModules(
			(withProps as any)('sendStickers', 'sendMessage'),
			(mod: any) => {
				if (stickersDone || typeof mod?.sendStickers !== 'function') return
				stickersDone = true
				pickerDiag.sendStickers = 'Found'
				cleanup(
					before(mod, 'sendStickers', (args: any) => {
						try {
							arm('sticker')
						} catch {}
						return args
					}),
				)
			},
		) as any,
	)
	cleanup(() => {
		active = false
		armed = undefined
	})
}
