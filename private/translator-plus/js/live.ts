import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { translateAll } from './batch'
import { getLanguageName } from './languages'
import { channelsToServers } from './places'
import { hasWords, shownText } from './text'
import { DefaultSettings, isChannelAutoTranslateRev } from './types'
import type { JsonStorage } from '@valenced/json-storage'
import type {
	DiscordMessage,
	MessageCollection,
	Settings,
	TranslatedMessageState,
} from './types'

/**
 * Translates the channel you have open: the messages already in it, older ones as you scroll up,
 * and new ones as they arrive. Works from Discord's own message list, where every message is
 * finished (a message straight from the server lacks fields the chat needs), and only changes text.
 */

/** Newest messages looked at in one go. */
const MOST = 60
const WAIT_MS = 250
/** After a failure, before the next try. */
const RETRY_MS = 30_000

interface Deps {
	storage: JsonStorage<Settings>
	originals: Map<string, TranslatedMessageState>
	translations: Map<string, string>
	collection(channelId: string): MessageCollection | undefined
	commit(collection: MessageCollection): void
	withContent(message: DiscordMessage, content: string): DiscordMessage
	/** Puts every message back to what was written. */
	restoreAll(): void
	refresh(): void
	toast(text: string): void
}

/** For the settings page. */
export const liveStatus = { last: 'nothing yet' }

/** Put back with "Restore Original": not translated again. */
export const keptOriginal = new Set<string>()

const openChannel = (): string | undefined =>
	(Stores as any)?.SelectedChannelStore?.getChannelId?.()

let poke: () => void = () => {}
/** Looks at the open channel again, after a setting changed. */
export const translateOpenChannel = () => {
	poke()
}

export function startLive(cleanup: (fn: () => void) => void, deps: Deps) {
	/** Looked at already, with the text it had: needs no translation. */
	const handled = new Map<string, string>()
	const timers = new Map<string, ReturnType<typeof setTimeout>>()
	const busy = new Set<string>()
	/** Channels with messages translated from here. */
	const translated = new Set<string>()
	let languages = ''
	let failed = false
	let stopped = false

	const schedule = (channelId: unknown, wait = WAIT_MS) => {
		if (typeof channelId !== 'string' || !channelId || stopped) return
		const waiting = timers.get(channelId)
		if (waiting !== undefined) {
			if (wait > WAIT_MS) return
			clearTimeout(waiting)
		}
		timers.set(
			channelId,
			setTimeout(() => {
				timers.delete(channelId)
				void run(channelId)
			}, wait),
		)
	}

	const settings = (): Settings => ({
		...DefaultSettings,
		...(deps.storage.cache as Partial<Settings> | undefined),
	})

	const wanted = (message: DiscordMessage, me: string | undefined) =>
		!!message?.id &&
		message.author?.id !== me &&
		!message.author?.bot &&
		message.state !== 'SENDING' &&
		[undefined, 0, 19].includes(message.type) &&
		!keptOriginal.has(message.id) &&
		hasWords(message.content)

	/** Shows [texts] in the channel, for the messages that still say what was translated. */
	const show = (channelId: string, texts: Map<string, [string, string]>) => {
		let collection = deps.collection(channelId)
		if (!collection) return
		let changed = false
		for (const [id, [original, text]] of texts) {
			if (!collection.has(id) || keptOriginal.has(id)) continue
			let same = false
			const next: MessageCollection = collection.update(id, message => {
				same = message.content === original
				return same ? deps.withContent(message, text) : message
			}) as MessageCollection
			if (!same) continue
			collection = next
			changed = true
			if (!deps.originals.has(id))
				deps.originals.set(id, { channelId, originalContent: original })
			deps.translations.set(id, text)
		}
		if (!changed) return
		translated.add(channelId)
		deps.commit(collection)
		deps.refresh()
	}

	async function run(channelId: string) {
		if (stopped || channelId !== openChannel()) return
		channelsToServers(deps.storage)
		const s = settings()
		if (!isChannelAutoTranslateRev(channelId, s)) {
			// Switched off for this chat: back to what was written.
			if (!translated.delete(channelId)) return
			deps.restoreAll()
			handled.clear()
			return
		}
		if (busy.has(channelId)) return schedule(channelId)
		const key = `${s.sourceLang}>${s.targetLang}`
		if (key !== languages) {
			// Another language was chosen: do what is on screen again.
			if (languages) deps.restoreAll()
			languages = key
			handled.clear()
		}

		const me = (Stores as any)?.UserStore?.getCurrentUser?.()?.id
		const again = new Map<string, [string, string]>()
		const ask: DiscordMessage[] = []
		const list = deps.collection(channelId)?.toArray?.() ?? []
		for (const message of list
			.filter(message => wanted(message, me))
			.slice(-MOST)) {
			const { id, content = '' } = message
			const shown = deps.translations.get(id)
			const original = deps.originals.get(id)?.originalContent
			if (shown !== undefined && original !== undefined) {
				if (content === shown) continue
				if (content === original) {
					// Discord loaded it afresh: show the translation it already has.
					again.set(id, [original, shown])
					continue
				}
				// Edited since.
				deps.translations.delete(id)
				deps.originals.delete(id)
			} else if (handled.get(id) === content) continue
			ask.push(message)
		}
		if (again.size) show(channelId, again)
		if (!ask.length) return

		busy.add(channelId)
		try {
			const results = await translateAll(
				channelId,
				s.provider,
				ask.map(message => message.content ?? ''),
				s.sourceLang,
				s.targetLang,
			)
			if (stopped) return
			const texts = new Map<string, [string, string]>()
			results.forEach((result, i) => {
				const { id, content = '' } = ask[i]
				handled.set(id, content)
				if (!result) return
				const text = shownText(
					content,
					result,
					s.sourceLang,
					s.targetLang,
					s.replaceOriginal,
				)
				if (text !== undefined) texts.set(id, [content, text])
			})
			show(channelId, texts)
			failed = false
			liveStatus.last = `translated ${texts.size} of ${ask.length} to ${getLanguageName(s.targetLang)}`
		} catch (error) {
			liveStatus.last = `failed: ${error instanceof Error ? error.message : String(error)}`
			if (!failed) deps.toast('Could not translate, trying again soon')
			failed = true
			schedule(channelId, RETRY_MS)
		} finally {
			busy.delete(channelId)
		}
	}

	poke = () => schedule(openChannel())
	const on = (type: string, channelOf: (event: any) => unknown) =>
		cleanup(
			onFluxEventDispatched(type as never, (event: any) => {
				try {
					schedule(channelOf(event))
				} catch {}
				return event
			}),
		)
	on('MESSAGE_CREATE', e => e?.channelId ?? e?.message?.channel_id)
	// Edits and link previews bring the original text back.
	on('MESSAGE_UPDATE', e =>
		e?.message?.content === undefined ? undefined : e.message.channel_id,
	)
	on('CHANNEL_SELECT', e => e?.channelId)
	for (const type of [
		'LOAD_MESSAGES_SUCCESS',
		'LOAD_MESSAGES_SUCCESS_CACHED',
		'LOCAL_MESSAGES_LOADED',
	])
		on(type, e => e?.channelId)
	poke()

	cleanup(() => {
		stopped = true
		poke = () => {}
		for (const timer of timers.values()) clearTimeout(timer)
		timers.clear()
		keptOriginal.clear()
	})
}
