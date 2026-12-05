import { after } from '@valenced/patcher'
import { getModuleByPath } from './modules'

/**
 * Catches GIFs picked in the expression picker.
 *
 * Discord 356 (modules/chat_input/native/useChatInputRefs.tsx) builds the chat box's handle,
 * `chatInput.current`; the GIF picker calls its `handleSelectGIF(item)`, which sends `item.url`
 * (the Tenor/Giphy link) as a message. Picker items are `{ url, src, gifSrc?, width, height,
 * format }`, where `src` is what the picker plays: an MP4 for search results, a GIF or WebP for some
 * favorites.
 *
 * `handleSelectGIF` is wrapped on each chat box (the way Keep Menus Open wraps it, so both work
 * together): when [onPick] takes the GIF, its link isn't sent. The sticker-size GIF's link is sent
 * later through the same original `handleSelectGIF`, so replies, slow mode and scheduled messages
 * work as they do for any GIF.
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

/** The chat box the GIF was picked in. */
export interface ChatBox {
	/** Sends [url] the way Discord sends a picked GIF's link. */
	sendLink(url: string): void
}

let active = false
let onPick: (gif: PickedGif, box: ChatBox) => boolean = () => false
let onError: (e: unknown) => void = () => {}

export const pickerDiag = {
	status: 'Waiting for a chat box (open a chat)',
	/** What happened to the last GIF picked, shown in the settings. */
	last: 'None picked since Discord started',
}

function wrap(input: any) {
	if (!input || typeof input !== 'object' || input[WRAPPED]) return
	const orig = input.handleSelectGIF
	if (typeof orig !== 'function') return
	input[WRAPPED] = true
	pickerDiag.status = 'Ready'
	const box: ChatBox = {
		sendLink(url) {
			Reflect.apply(orig, input, [{ url }])
		},
	}
	input.handleSelectGIF = function (this: unknown, ...args: any[]) {
		if (active) {
			try {
				if (onPick(args[0] ?? {}, box)) return undefined
			} catch (e) {
				// The GIF still goes out as usual, but say why it wasn't made small.
				pickerDiag.last = `Sent as usual: error (${(e as any)?.message ?? e})`
				try {
					onError(e)
				} catch {}
			}
		}
		return Reflect.apply(orig, this, args)
	}
}

export function startPicker(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	pick: (gif: PickedGif, box: ChatBox) => boolean,
	error: (e: unknown) => void,
) {
	onPick = pick
	onError = error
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
							wrap(ref?.current)
							// Filled in (or swapped) on mount, after the hook returns: look again then.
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
