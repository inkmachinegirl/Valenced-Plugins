import { after } from '@valenced/patcher'
import { getModuleByPath } from './modules'

/**
 * Catches GIFs picked in the expression picker.
 *
 * Discord 356 (modules/chat_input/native/useChatInputRefs.tsx) builds the chat box's handle,
 * `chatInput.current`; the GIF picker calls its `handleSelectGIF(item)`, which sends `item.url`
 * (the Tenor/Giphy link) as a message. Picker items are `{ url, src, gifSrc?, width, height,
 * format }`, where `src` is what the picker plays: an MP4 for search results, a GIF or WebP for some
 * favorites. The same handle's `handleSend()` is the send button.
 *
 * `handleSelectGIF` is wrapped on each chat box (the way Keep Menus Open wraps it, so both work
 * together): when [onPick] takes the GIF, the link isn't sent.
 */

const REFS = 'modules/chat_input/native/useChatInputRefs.tsx'
const WRAPPED = Symbol.for('dev.ketsuyumi.sticker-gifs.picker')

export interface PickedGif {
	url?: string
	src?: string
	gifSrc?: string
	width?: number
	height?: number
}

/** The chat box the GIF was picked in: its send button, as Discord's own. */
export interface ChatBox {
	send(): void
}

let active = false
let onPick: (gif: PickedGif, box: ChatBox) => boolean = () => false

export const pickerDiag = { status: 'Waiting for a chat box (open a chat)' }

function wrap(input: any) {
	if (!input || typeof input !== 'object' || input[WRAPPED]) return
	const orig = input.handleSelectGIF
	if (typeof orig !== 'function') return
	input[WRAPPED] = true
	pickerDiag.status = 'Ready'
	const box: ChatBox = {
		send() {
			if (typeof input.handleSend !== 'function')
				throw new Error("the chat box's send button wasn't found")
			input.handleSend()
		},
	}
	input.handleSelectGIF = function (this: unknown, ...args: any[]) {
		try {
			if (active && onPick(args[0] ?? {}, box)) return undefined
		} catch {}
		return Reflect.apply(orig, this, args)
	}
}

export function startPicker(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	pick: (gif: PickedGif, box: ChatBox) => boolean,
) {
	onPick = pick
	active = true
	cleanup(
		getModuleByPath(
			REFS,
			null,
			(mod: any) => {
				if (typeof mod?.default !== 'function') {
					pickerDiag.status = "Discord's chat box has an unknown shape"
					return
				}
				cleanup(
					after(mod, 'default', (refs: any) => {
						try {
							const ref = refs?.chatInput
							if (ref?.current) wrap(ref.current)
							// Filled in on mount, after the hook returns.
							else
								setTimeout(() => {
									try {
										wrap(ref?.current)
									} catch {}
								}, 0)
						} catch {}
						return refs
					}),
				)
			},
			'[Sticker GIFs]',
		),
		() => {
			// Chat boxes wrapped earlier go back to sending links.
			active = false
		},
	)
}
