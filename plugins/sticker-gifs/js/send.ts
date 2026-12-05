import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import type { PickedGif } from './picker'

/**
 * Catches picked GIFs where Discord sends them, in case the chat box wrap in picker.ts misses.
 *
 * Discord 356-358 (modules/chat_input/native/useChatInputRefs.tsx): `handleSelectGIF(item)` calls
 * `MessageActionCreators.sendMessage(channelId, parse(channel, item.url), true, options)`, where
 * `item.url` is the GIF's Tenor/Giphy page and `options` hold the reply and the scheduled time. A
 * message that's only a link is taken here when the link is a GIF the picker shows:
 *
 * - search and trending results: `GIFPickerViewStore.getResultItems()`, items `{ url, src, gifSrc }`;
 * - favorites: `UserSettingsProtoStore.frecencyWithoutFetchingLatest.favoriteGifs.gifs`, a map
 *   from the link to `{ src, width, height, format, order }` (modules/gif_picker/FavoriteGIFHooks.tsx).
 *
 * The small GIF's link is later sent through the original `sendMessage` with the same options, so
 * replies and scheduled messages still work.
 */

export const sendDiag = { status: 'Not started' }

let active = false

const S = () => Stores as any

/** The picker's item for [link], if the GIF picker knows it. */
function knownGif(link: string): PickedGif | undefined {
	try {
		const items = S().GIFPickerViewStore?.getResultItems?.()
		if (Array.isArray(items))
			for (const item of items) if (item?.url === link) return item
	} catch {}
	try {
		const gifs =
			S().UserSettingsProtoStore?.frecencyWithoutFetchingLatest?.favoriteGifs
				?.gifs
		const fav = gifs?.[link]
		if (fav && typeof fav === 'object') return { ...fav, url: link }
	} catch {}
	return undefined
}

export function startSendHook(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	take: (
		gif: PickedGif,
		channelId: string,
		send: (url: string) => void,
	) => boolean,
	error: (e: unknown) => void,
) {
	let host: any
	try {
		const [mod] = lookupModule(
			(withProps as any)('receiveMessage', 'sendMessage'),
		) as unknown as [any]
		host = typeof mod?.sendMessage === 'function' ? mod : mod?.default
	} catch {}
	if (typeof host?.sendMessage !== 'function') {
		sendDiag.status = "Discord's sendMessage wasn't found"
		return
	}
	active = true
	sendDiag.status = 'Ready'
	cleanup(
		instead(
			host,
			'sendMessage',
			function (this: unknown, args: any[], orig: (...a: any[]) => any) {
				if (active) {
					try {
						const [channelId, message] = args
						const content =
							typeof message?.content === 'string' ? message.content.trim() : ''
						if (channelId && /^https?:\/\/\S+$/.test(content)) {
							const gif = knownGif(content)
							if (gif) {
								const send = (url: string) => {
									const again = [...args]
									again[1] = { ...message, content: url }
									Reflect.apply(orig, this, again)
								}
								if (take(gif, String(channelId), send)) return Promise.resolve()
							}
						}
					} catch (e) {
						try {
							error(e)
						} catch {}
					}
				}
				return Reflect.apply(orig, this, args)
			},
		),
		() => {
			active = false
		},
	)
}
