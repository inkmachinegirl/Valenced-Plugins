import {
	ActionSheetActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import * as flux from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, before } from '@valenced/patcher'
import { createElement, isValidElement } from 'react'
import { ScrollView } from 'react-native'
import { findModule } from './find'

/**
 * Reply in DM: long-press a message in a server, thread or group DM and choose "Reply in DM".
 * The author's DM opens (made if you've never talked) with a quote of the message and a link back
 * to it already in the message box, so you only type your reply. Nothing is sent until you send.
 *
 * Discord doesn't allow a real reply to a message in another channel, so the quote and the link
 * stand in for it: the link shows as a tappable "#channel › message" chip for anyone who can see
 * the channel.
 *
 * - The row: the message long-press sheet (LongPressMessageActionSheet), placed under Discord's
 *   own Reply row (the multi-select technique: the message is remembered when openLazy opens the
 *   sheet, the row is a copy of the sheet's own row type).
 * - The DM: ChannelStore.getDMFromUserId, else Discord's PrivateChannelActionCreators
 *   (getOrEnsurePrivateChannel / ensurePrivateChannel) make it.
 * - The text: Discord's saveDraft (DraftActionCreators), else a DRAFT_SAVE dispatch; the box shows
 *   the DM's draft when it opens. Anything already typed in that DM is kept after the quote.
 *   If the draft can't be set the text is copied instead, to paste.
 */

type Format = 'both' | 'quote' | 'link'
type Length = 'short' | 'normal' | 'full'

interface Settings {
	format: Format
	length: Length
	/** Also on messages in group DMs. */
	groups: boolean
}

const DEFAULTS: Settings = { format: 'both', length: 'normal', groups: true }
const SHEET_KEY = 'MessageLongPressActionSheet'
const CHANNEL_DM = 1
const CHANNEL_GROUP_DM = 3

let storage:
	| { get(): Settings; use(): Settings; set(v: Settings, save?: boolean): void }
	| undefined
// `cache` is the stored value now (`get()` is a Promise).
const settings = (): Settings => ({
	...DEFAULTS,
	...((storage as any)?.cache ?? {}),
})

const S = () => Stores as any
const toast = (text: string) =>
	(ToastActionCreators as any).open('reply-in-dm', { text })

// ---------------------------------------------------------------------------------------------
// The text that goes in the box.

const LIMITS: Record<Length, { chars: number; lines: number }> = {
	short: { chars: 100, lines: 2 },
	normal: { chars: 250, lines: 4 },
	full: { chars: 1500, lines: 40 },
}

/** What the message shows when it has no text: its files, sticker or embed. */
function describe(message: any): string {
	const files: any[] = message?.attachments ?? []
	if (files.length) {
		const f = files[0]
		const kind = /^image\//.test(f?.content_type ?? '')
			? '🖼️'
			: /^video\//.test(f?.content_type ?? '')
				? '🎞️'
				: /^audio\//.test(f?.content_type ?? '') || f?.duration_secs
					? '🎤'
					: '📎'
		return `${kind} ${f?.filename ?? 'attachment'}${files.length > 1 ? ` (+${files.length - 1})` : ''}`
	}
	const sticker = (message?.stickerItems ?? message?.sticker_items ?? [])[0]
	if (sticker?.name) return `[sticker: ${sticker.name}]`
	const embed = (message?.embeds ?? [])[0]
	const title =
		embed?.rawTitle ??
		embed?.title ??
		embed?.rawDescription ??
		embed?.description
	if (title) return String(title)
	return '[message]'
}

const LONE_URL = /^<?(https?:\/\/\S+?)>?$/

const MEDIA_HOSTS =
	/^https?:\/\/((cdn|media)\.discordapp\.(com|net)|(media\d*\.)?(tenor|giphy)\.com|i\.imgur\.com)\//i

function kindOf(url: string, type = ''): string {
	const path = url.split(/[?#]/)[0].toLowerCase()
	if (
		/tenor\.com|giphy\.com/.test(url) ||
		/\.gif$/.test(path) ||
		/gif/.test(type)
	)
		return 'GIF'
	if (/^video\//.test(type) || /\.(mp4|webm|mov|m4v)$/.test(path))
		return 'video'
	if (/^image\//.test(type) || /\.(png|jpe?g|webp|avif)$/.test(path))
		return 'picture'
	if (/^audio\//.test(type) || /\.(mp3|ogg|wav|m4a|flac)$/.test(path))
		return 'audio'
	return ''
}

const ICON: Record<string, string> = {
	GIF: '🖼️',
	picture: '🖼️',
	video: '🎞️',
	audio: '🎤',
}

/**
 * A message that is only a GIF, picture, video or file: what to call it in the quote, and its link
 * to put under the quote, where Discord shows it (a link inside a `>` quote shows as a bare chip).
 * A GIF from the GIF picker is sent as a bare cdn.discordapp.com link; the copy Discord keeps in
 * the message's embed is re-signed when it expires, so that one is preferred.
 */
export function mediaOf(
	message: any,
): { kind: string; label: string; url: string } | undefined {
	const content = String(message?.content ?? '').trim()
	const lone = LONE_URL.exec(content)?.[1]
	if (lone) {
		const kind = kindOf(lone)
		if (!kind && !MEDIA_HOSTS.test(lone)) return undefined
		const embed = (message?.embeds ?? [])[0]
		const fresh = [embed?.video, embed?.image, embed?.thumbnail]
			.map(x => x?.url)
			.find(
				(u: unknown): u is string =>
					typeof u === 'string' &&
					/^https?:\/\/(cdn|media)\.discordapp\.(com|net)\//.test(u),
			)
		// Tenor/Giphy pages embed as a playing GIF themselves; a Discord CDN link, use the fresh one.
		const url =
			/(cdn|media)\.discordapp\.(com|net)\//.test(lone) && fresh ? fresh : lone
		return { kind, label: kind || 'file', url }
	}
	if (content) return undefined
	const files: any[] = message?.attachments ?? []
	const f = files[0]
	const url = f?.url ?? f?.proxy_url ?? f?.proxyURL
	if (typeof url !== 'string') return undefined
	const kind = kindOf(url, f?.content_type ?? f?.contentType ?? '')
	const name = kind === 'GIF' || !f?.filename ? kind || 'file' : f.filename
	return {
		kind,
		label: `${name}${files.length > 1 ? ` (+${files.length - 1})` : ''}`,
		url,
	}
}

/** [text] cut to [n] characters, without splitting an emoji, a <@mention> or a link. */
function cutAt(text: string, n: number): string {
	const chars = Array.from(text)
	let out = chars
		.slice(0, n)
		.join('')
		.replace(/<[^>]*$/, '')
	// A link cut in half is a broken link: leave it out whole.
	if (chars.length > n && /\S/.test(chars[n] ?? ''))
		out = out.replace(/https?:\/\/\S*$/, '')
	return out
}

export function quoteOf(message: any, length: Length): string {
	const { chars, lines } = LIMITS[length]
	const media = mediaOf(message)
	let text = media
		? `${ICON[media.kind] ?? '📎'} ${media.label}`
		: String(message?.content ?? '').trim() || describe(message)
	let cut = false
	let parts = text.split('\n')
	if (parts.length > lines) {
		parts = parts.slice(0, lines)
		cut = true
	}
	text = parts.join('\n')
	if (Array.from(text).length > chars) {
		text = cutAt(text, chars)
		cut = true
	}
	if (cut) text = `${text.trimEnd()}…`
	return text
		.split('\n')
		.map(line => `> ${line}`)
		.join('\n')
}

export function linkOf(message: any, channel: any): string {
	const guild = channel?.guild_id ?? channel?.guildId ?? '@me'
	return `https://discord.com/channels/${guild}/${channel?.id ?? message.channel_id}/${message.id}`
}

export function draftFor(message: any, channel: any, s: Settings): string {
	const link = linkOf(message, channel)
	if (s.format === 'link') return `${link}\n`
	// The GIF/picture itself goes under the quote, on its own line, so it shows.
	const media = mediaOf(message)
	const quote = media
		? `${quoteOf(message, s.length)}\n${media.url}`
		: quoteOf(message, s.length)
	return `${s.format === 'quote' ? quote : `${quote}\n${link}`}\n`
}

// ---------------------------------------------------------------------------------------------
// The DM and its message box.

function moduleWith(prop: string): any {
	try {
		const [mod] = lookupModule((withProps as any)(prop)) as any
		return typeof mod?.[prop] === 'function'
			? mod
			: typeof mod?.default?.[prop] === 'function'
				? mod.default
				: undefined
	} catch {
		return undefined
	}
}

const idOf = (r: any): string | undefined =>
	typeof r === 'string' && /^\d+$/.test(r)
		? r
		: typeof r?.id === 'string'
			? r.id
			: undefined

/** The DM channel with [userId], made if there's none yet. */
async function dmWith(userId: string): Promise<string | undefined> {
	const have = idOf(S().ChannelStore?.getDMFromUserId?.(userId))
	if (have) return have
	for (const [name, arg] of [
		['getOrEnsurePrivateChannel', userId],
		['ensurePrivateChannel', userId],
		['ensurePrivateChannel', [userId]],
	] as const) {
		const actions = moduleWith(name)
		if (!actions) continue
		try {
			const id = idOf(await actions[name](arg))
			if (id) return id
		} catch {}
		const made = idOf(S().ChannelStore?.getDMFromUserId?.(userId))
		if (made) return made
	}
	return undefined
}

const draftOf = (channelId: string): string => {
	try {
		return String(S().DraftStore?.getDraft?.(channelId, 0) ?? '')
	} catch {
		return ''
	}
}

/** Puts [text] in [channelId]'s message box (its saved draft). Returns whether it took. */
function setDraft(channelId: string, text: string): boolean {
	const creators = moduleWith('saveDraft')
	try {
		if (creators) creators.saveDraft(channelId, text, 0)
		else
			(flux as any).Dispatcher?.dispatch?.({
				type: 'DRAFT_SAVE',
				channelId,
				draft: text,
				draftType: 0,
			})
	} catch {}
	// Without a DraftStore to ask, trust it.
	return !S().DraftStore?.getDraft || draftOf(channelId) === text
}

function openDm(channelId: string, userId: string) {
	const channels = moduleWith('selectPrivateChannel')
	if (channels) {
		try {
			channels.selectPrivateChannel(channelId)
			return
		} catch {}
	}
	const routing = moduleWith('transitionTo')
	if (routing) {
		try {
			routing.transitionTo(`/channels/@me/${channelId}`)
			return
		} catch {}
	}
	try {
		moduleWith('openPrivateChannel')?.openPrivateChannel?.(userId)
	} catch {}
}

async function replyInDm(message: any, channel: any) {
	const userId: string | undefined = message?.author?.id
	if (!userId) return
	const s = settings()
	const text = draftFor(message, channel, s)
	const channelId = await dmWith(userId)
	if (!channelId) {
		// Couldn't make the DM here: let Discord open it, and hand over the text to paste.
		try {
			moduleWith('openPrivateChannel')?.openPrivateChannel?.(userId)
		} catch {}
		void Clipboard.setString(text)
		toast("Couldn't fill in the DM · the quote is copied, paste it")
		return
	}
	// Keep anything already typed in that DM, after the quote (unless it's this quote again).
	const had = draftOf(channelId)
	const link = linkOf(message, channel)
	const full = had.includes(link) ? had : had.trim() ? `${text}${had}` : text
	const ok = setDraft(channelId, full)
	openDm(channelId, userId)
	if (!ok) {
		void Clipboard.setString(text)
		toast('The quote is copied · paste it in the box')
	}
}

// ---------------------------------------------------------------------------------------------
// The row in the message long-press menu.

let pending: { message: any } | null = null

const isRow = (c: any) =>
	!!c && typeof c === 'object' && !!c.props && typeof c.props.label === 'string'

/** The array holding the row labelled [label] (or else the last array of rows). */
function rowsArray(
	node: any,
	label: RegExp,
	depth = 0,
): { rows: any[]; exact: boolean } | null {
	if (!node || typeof node !== 'object' || depth > 24) return null
	if (Array.isArray(node)) {
		let found: { rows: any[]; exact: boolean } | null = null
		if (node.some(isRow))
			found = {
				rows: node,
				exact: node.some(c => isRow(c) && label.test(c.props.label)),
			}
		for (const child of node) {
			const inner = rowsArray(child, label, depth + 1)
			if (inner && (inner.exact || !found?.exact)) found = inner
			if (found?.exact) return found
		}
		return found
	}
	return node.props ? rowsArray(node.props.children, label, depth + 1) : null
}

/** Whether the row makes sense here: someone else's message, outside your 1-on-1 DM with them. */
function eligible(message: any): any {
	const author = message?.author
	if (!author?.id || message?.webhook_id || message?.webhookId) return undefined
	const me = S().UserStore?.getCurrentUser?.()?.id
	if (author.id === me || author.system) return undefined
	const channelId = message.channel_id ?? message.channelId
	const channel = S().ChannelStore?.getChannel?.(channelId)
	if (!channel) return undefined
	if (channel.type === CHANNEL_DM) return undefined
	if (channel.type === CHANNEL_GROUP_DM && !settings().groups) return undefined
	return channel
}

function withRow(rendered: any) {
	const message = pending?.message
	if (!message?.id) return rendered
	const channel = eligible(message)
	if (!channel) return rendered
	const found = rowsArray(rendered, /^reply$/i)
	if (!found) return rendered
	const { rows } = found
	if (rows.some(c => c?.key === 'reply-in-dm')) return rendered
	let at = rows.findIndex(c => isRow(c) && /^reply$/i.test(c.props.label))
	if (at < 0)
		at = rows.reduce(
			(last: number, c: any, i: number) => (isRow(c) ? i : last),
			-1,
		)
	const template = rows[at]
	if (!template?.type) return rendered
	rows.splice(
		at + 1,
		0,
		createElement(template.type, {
			key: 'reply-in-dm',
			label: 'Reply in DM',
			icon: template.props?.icon,
			onPress: () => {
				try {
					;(ActionSheetActionCreators as any).hideActionSheet?.()
				} catch {}
				replyInDm(message, channel).catch(() => toast("Couldn't open the DM"))
			},
		}),
	)
	return rendered
}

// ---------------------------------------------------------------------------------------------

function SettingsPage() {
	const {
		Stack,
		TableRowGroup,
		TableRow,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
	} = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) =>
		storage?.set({ ...s, ...patch }, true)
	const sample = draftFor(
		{
			id: '1',
			channel_id: '2',
			content: 'Is anyone going to the meetup on Saturday? I can bring snacks',
			author: {},
		},
		{ id: '2', guild_id: '3' },
		s,
	)
	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<TableRowGroup title="How to use">
					<TableRow
						label="Long-press a message, then Reply in DM"
						subLabel="In a server, thread or group DM. Their DM opens with the message quoted in the box; type your reply under it and send. Nothing is sent before you do."
					/>
				</TableRowGroup>
				<TableRadioGroup
					title="What goes in the box"
					value={s.format}
					onChange={(format: Format) => set({ format })}
				>
					<TableRadioRow
						label="Quote and link"
						subLabel="Their message quoted, and a link back to it"
						value="both"
					/>
					<TableRadioRow label="Quote only" value="quote" />
					<TableRadioRow
						label="Link only"
						subLabel="Shows as a tappable #channel › message chip"
						value="link"
					/>
				</TableRadioGroup>
				{s.format !== 'link' ? (
					<TableRadioGroup
						title="How much of the message to quote"
						value={s.length}
						onChange={(length: Length) => set({ length })}
					>
						<TableRadioRow
							label="Short"
							subLabel="Up to 100 characters, 2 lines"
							value="short"
						/>
						<TableRadioRow
							label="Normal"
							subLabel="Up to 250 characters, 4 lines"
							value="normal"
						/>
						<TableRadioRow
							label="All of it"
							subLabel="Up to 1,500 characters"
							value="full"
						/>
					</TableRadioGroup>
				) : null}
				<TableRowGroup title="Preview">
					<TableRow label={sample.trim()} />
				</TableRowGroup>
				<TableRowGroup title="Where">
					<TableSwitchRow
						label="Group DMs too"
						subLabel="Also on messages in group chats, not only servers"
						value={s.groups}
						onValueChange={(groups: boolean) => set({ groups })}
					/>
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage as any
		cleanup(
			() => {
				pending = null
			},
			findModule(
				'modules/action_sheet/native/ActionSheetActionCreators.tsx',
				['openLazy', 'hideActionSheet'],
				(mod: any) => {
					const host = typeof mod?.openLazy === 'function' ? mod : mod?.default
					if (typeof host?.openLazy !== 'function') return
					cleanup(
						before(host, 'openLazy', ((args: any[]) => {
							const [, key, props] = args ?? []
							if (key === SHEET_KEY)
								pending = props?.message ? { message: props.message } : null
							return args
						}) as never),
					)
				},
			),
			findModule(
				'modules/messages/native/long_press/LongPressMessageActionSheet.tsx',
				['LongPressMessageActionSheet'],
				(mod: any) => {
					if (typeof mod?.default !== 'function') return
					cleanup(
						after(mod, 'default', ((rendered: any) => {
							try {
								return isValidElement(rendered) || Array.isArray(rendered)
									? withRow(rendered)
									: rendered
							} catch {
								return rendered
							}
						}) as never),
					)
				},
			),
		)
	},
	SettingsComponent: SettingsPage,
})
