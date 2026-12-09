import * as flux from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import { after } from '@valenced/patcher'
import { useEffect, useState } from 'react'
import { Image, ScrollView, View } from 'react-native'
import { CANVAS, DECORATION_SCALE, dotOnly, drawStatus } from './draw'
import { dataUri, decodePng, resize } from './png'
import type { DotSize, Status } from './draw'

/**
 * Chat Status: each person's status (online, idle, do not disturb, streaming, on their phone)
 * on their avatar in chat, at the bottom-right like everywhere else in Discord.
 *
 * Chat rows are drawn natively from a plain row object (RowManager.generate), which has no status
 * field, but it does have the one image drawn over the avatar: `avatarDecorationURL` (field names
 * from bleelblep's notes on the row, Screenshot Redactor). So the status goes in that image:
 * - no decoration: an image of just the status (made on the phone, kept per status);
 * - a decoration: the decoration (its still image, the one chat shows) with the status drawn on
 *   top, made on the phone once and kept, so decorations stay and the status sits above them.
 * The images are PNGs handed over as data: URIs.
 *
 * Rows are made once, so when someone in the open chat changes status (or a decoration image
 * is ready) the chat is asked to look at its rows again (a MESSAGE_UPDATE for no real message).
 * Discord only knows the status of people it follows: friends, and server members it's been
 * told about. People posting in the open server are asked for (like the member list does).
 */

type Ring = 'auto' | 'black' | 'dark' | 'light' | 'none'

interface Settings {
	size: DotSize
	ring: Ring
	offline: boolean
	streaming: boolean
	mobile: boolean
	own: boolean
	decorations: boolean
}

const DEFAULTS: Settings = {
	size: 'normal',
	ring: 'auto',
	offline: false,
	streaming: true,
	mobile: true,
	own: true,
	decorations: true,
}

let storage: { use(): Settings; cache?: Settings } | undefined
// `cache` is the stored value now (`get()` is a Promise).
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

const S = () => Stores as any

const stats = {
	rows: 0,
	dots: 0,
	decorated: 0,
	made: 0,
	failed: 0,
	lastError: '',
}

// ---------------------------------------------------------------------------------------------
// Whose status, and what it is.

function statusOf(userId: string): Status | undefined {
	const s = settings()
	const store = S().PresenceStore
	let status: string | undefined
	try {
		status = store?.getStatus?.(userId)
	} catch {}
	if (!status || status === 'invisible' || status === 'unknown')
		status = 'offline'
	if (status === 'offline') return s.offline ? 'offline' : undefined
	if (s.streaming) {
		try {
			const acts: any[] = store?.getActivities?.(userId) ?? []
			if (acts.some(a => a?.type === 1)) return 'streaming'
		} catch {}
	}
	if (status === 'online' && s.mobile) {
		try {
			if (store?.isMobileOnline?.(userId)) return 'mobile'
		} catch {}
	}
	return status === 'online' || status === 'idle' || status === 'dnd'
		? status
		: undefined
}

const THEME_BG: Record<string, string> = {
	light: '#ffffff',
	dark: '#1a1a1e',
	darker: '#121214',
	midnight: '#000000',
	amoled: '#000000',
}

function ringColor(): string | null {
	const r = settings().ring
	if (r === 'none') return null
	if (r === 'black') return '#000000'
	if (r === 'dark') return '#1a1a1e'
	if (r === 'light') return '#ffffff'
	let theme = ''
	try {
		theme = String(S().ThemeStore?.theme ?? '')
	} catch {}
	return THEME_BG[theme] ?? '#000000'
}

// ---------------------------------------------------------------------------------------------
// The images.

/** Finished images by key; LRU-ish (oldest dropped past the limit). */
const images = new Map<string, string>()
const pending = new Set<string>()
const failed = new Set<string>()
const LIMIT = 400

function keep(key: string, uri: string) {
	images.set(key, uri)
	if (images.size > LIMIT) images.delete(images.keys().next().value as string)
}

function dotImage(status: Status): string {
	const s = settings()
	const ring = ringColor()
	const key = `dot|${status}|${s.size}|${ring}`
	let uri = images.get(key)
	if (!uri) {
		uri = dataUri(dotOnly(status, s.size, ring))
		keep(key, uri)
	}
	return uri
}

/** The decoration's still PNG at the size the image is made at. */
function stillUrl(url: string): string {
	try {
		const u = new URL(url)
		u.searchParams.set('size', String(CANVAS))
		u.searchParams.set('passthrough', 'false')
		return u.toString()
	} catch {
		return url
	}
}

function download(url: string): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', url)
		xhr.responseType = 'arraybuffer'
		xhr.timeout = 15000
		xhr.onload = () =>
			xhr.status === 200 && xhr.response
				? resolve(new Uint8Array(xhr.response))
				: reject(new Error(`HTTP ${xhr.status}`))
		xhr.onerror = () => reject(new Error('network'))
		xhr.ontimeout = () => reject(new Error('timeout'))
		xhr.send()
	})
}

/** Decoded decorations by their still URL, so each status of one decoration is a redraw only. */
const decoded = new Map<string, ReturnType<typeof decodePng>>()

async function makeDecorated(key: string, decoration: string, status: Status) {
	pending.add(key)
	try {
		const still = stillUrl(decoration)
		let base = decoded.get(still)
		if (!base) {
			base = resize(decodePng(await download(still)), CANVAS)
			decoded.set(still, base)
			if (decoded.size > 60)
				decoded.delete(decoded.keys().next().value as string)
		}
		const canvas = {
			width: base.width,
			height: base.height,
			data: base.data.slice(),
		}
		keep(key, dataUri(drawStatus(canvas, status, settings().size, ringColor())))
		stats.made++
		refreshSoon()
	} catch (e) {
		failed.add(key)
		stats.failed++
		stats.lastError = String((e as Error)?.message ?? e)
	} finally {
		pending.delete(key)
	}
}

/** The image for [status] over [decoration], or undefined while it's being made / if it failed. */
function decoratedImage(
	decoration: string,
	status: Status,
): string | undefined {
	const s = settings()
	const base = decoration.split('?')[0]
	const key = `deco|${base}|${status}|${s.size}|${ringColor()}`
	const uri = images.get(key)
	if (uri) return uri
	if (!pending.has(key) && !failed.has(key) && pending.size < 6)
		void makeDecorated(key, decoration, status)
	return undefined
}

// ---------------------------------------------------------------------------------------------
// Rows.

/** Authors seen in rows lately (for presence updates), by server for asking about them. */
const authors = new Map<string, string | undefined>()
const asked = new Set<string>()
let askQueue: { guildId: string; ids: Set<string> } | null = null

function noteAuthor(userId: string, guildId: string | undefined) {
	if (!authors.has(userId)) {
		authors.set(userId, guildId)
		if (authors.size > 1500)
			authors.delete(authors.keys().next().value as string)
	}
	if (guildId && !asked.has(`${guildId}:${userId}`)) {
		asked.add(`${guildId}:${userId}`)
		if (!askQueue || askQueue.guildId !== guildId) {
			flushAsk()
			askQueue = { guildId, ids: new Set() }
		}
		askQueue.ids.add(userId)
		scheduleAsk()
	}
}

let askTimer: ReturnType<typeof setTimeout> | undefined
function scheduleAsk() {
	if (askTimer) return
	askTimer = setTimeout(() => {
		askTimer = undefined
		flushAsk()
	}, 1500)
}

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

/** Asks Discord to follow these members' status, the way the member list does. */
function flushAsk() {
	const q = askQueue
	askQueue = null
	if (!q?.ids.size) return
	const userIds = [...q.ids].filter(id => {
		try {
			return (
				S().PresenceStore?.getStatus?.(id) === 'offline' ||
				!S().PresenceStore?.getStatus?.(id)
			)
		} catch {
			return true
		}
	})
	if (!userIds.length) return
	try {
		const subs = moduleWith('subscribeMembers')
		if (subs) subs.subscribeMembers(q.guildId, userIds)
		else
			(flux as any).Dispatcher?.dispatch?.({
				type: 'GUILD_SUBSCRIPTIONS_MEMBERS_ADD',
				guildId: q.guildId,
				userIds,
			})
	} catch {}
	try {
		moduleWith('requestMembersById')?.requestMembersById?.(
			q.guildId,
			userIds,
			true,
		)
	} catch {}
}

function withStatus(message: any): any {
	const userId: string | undefined = message.authorId ?? message.author?.id
	if (!userId || !message.avatarURL) return message
	const s = settings()
	if (!s.own) {
		try {
			if (S().UserStore?.getCurrentUser?.()?.id === userId) return message
		} catch {}
	}
	noteAuthor(userId, message.guildId ?? undefined)
	const status = statusOf(userId)
	if (!status) return message
	const decoration: unknown = message.avatarDecorationURL
	if (typeof decoration === 'string' && /^https?:/.test(decoration)) {
		if (!s.decorations) return message
		const uri = decoratedImage(decoration, status)
		if (!uri) return message
		stats.decorated++
		return { ...message, avatarDecorationURL: uri }
	}
	if (decoration) return message
	stats.dots++
	return { ...message, avatarDecorationURL: dotImage(status) }
}

// The chat looks at its rows again (a message update for no real message).
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let lastRefresh = 0
function refreshSoon() {
	if (refreshTimer) return
	const wait = Math.max(300, 1500 - (Date.now() - lastRefresh))
	refreshTimer = setTimeout(() => {
		refreshTimer = undefined
		lastRefresh = Date.now()
		try {
			const channelId = S().SelectedChannelStore?.getChannelId?.()
			if (channelId)
				(flux as any).Dispatcher?.dispatch?.({
					type: 'MESSAGE_UPDATE',
					message: { id: '0', channel_id: channelId },
				})
		} catch {}
	}, wait)
}

// ---------------------------------------------------------------------------------------------

function Preview() {
	storage?.use?.()
	const statuses: Status[] = [
		'online',
		'idle',
		'dnd',
		'mobile',
		'streaming',
		'offline',
	]
	const avatar = 44
	const box = avatar * DECORATION_SCALE
	return (
		<View
			style={{
				flexDirection: 'row',
				flexWrap: 'wrap',
				gap: 14,
				padding: 12,
				backgroundColor: ringColor() ?? '#000',
				borderRadius: 12,
			}}
		>
			{statuses.map(st => (
				<View
					key={st}
					style={{
						width: box,
						height: box,
						alignItems: 'center',
						justifyContent: 'center',
					}}
				>
					<View
						style={{
							width: avatar,
							height: avatar,
							borderRadius: avatar / 2,
							backgroundColor: '#5865f2',
						}}
					/>
					<Image
						source={{ uri: dotImage(st) }}
						style={{
							position: 'absolute',
							left: 0,
							top: 0,
							width: box,
							height: box,
						}}
					/>
				</View>
			))}
		</View>
	)
}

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
	const set = (patch: Partial<Settings>) => {
		;(storage as any)?.set({ ...s, ...patch }, true)
		refreshSoon()
	}
	const [, tick] = useState(0)
	useEffect(() => {
		const t = setInterval(() => tick(n => n + 1), 2000)
		return () => clearInterval(t)
	}, [])
	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<Preview />
				<TableRadioGroup
					title="Size"
					value={s.size}
					onChange={(size: DotSize) => set({ size })}
				>
					<TableRadioRow label="Small" value="small" />
					<TableRadioRow label="Normal" value="normal" />
					<TableRadioRow label="Large" value="large" />
				</TableRadioGroup>
				<TableRadioGroup
					title="Ring around it"
					value={s.ring}
					onChange={(ring: Ring) => set({ ring })}
				>
					<TableRadioRow
						label="Chat background (from your theme)"
						value="auto"
					/>
					<TableRadioRow
						label="Black"
						subLabel="AMOLED / Midnight"
						value="black"
					/>
					<TableRadioRow label="Dark" value="dark" />
					<TableRadioRow label="Light" value="light" />
					<TableRadioRow label="No ring" value="none" />
				</TableRadioGroup>
				<TableRowGroup title="Show">
					<TableSwitchRow
						label="Over avatar decorations"
						subLabel="People with a decoration keep it, with the status drawn on top (made once per decoration, then kept)"
						value={s.decorations}
						onValueChange={(decorations: boolean) => set({ decorations })}
					/>
					<TableSwitchRow
						label="Streaming (purple)"
						value={s.streaming}
						onValueChange={(streaming: boolean) => set({ streaming })}
					/>
					<TableSwitchRow
						label="Phone when only on mobile"
						value={s.mobile}
						onValueChange={(mobile: boolean) => set({ mobile })}
					/>
					<TableSwitchRow
						label="Offline (grey ring)"
						subLabel="Off: nothing for offline people, or for people whose status Discord doesn't know"
						value={s.offline}
						onValueChange={(offline: boolean) => set({ offline })}
					/>
					<TableSwitchRow
						label="On your own messages"
						value={s.own}
						onValueChange={(own: boolean) => set({ own })}
					/>
				</TableRowGroup>
				<TableRowGroup title="Since Discord started">
					<TableRow
						label={`${stats.dots + stats.decorated} avatars with a status`}
						subLabel={`${stats.rows} chat rows · ${stats.made} decorations made${stats.failed ? ` · ${stats.failed} failed (${stats.lastError})` : ''}`}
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
		const patched = new WeakSet<object>()
		cleanup(
			() => {
				images.clear()
				decoded.clear()
				failed.clear()
				authors.clear()
				if (refreshTimer) clearTimeout(refreshTimer)
				if (askTimer) clearTimeout(askTimer)
				refreshTimer = askTimer = undefined
				askQueue = null
			},
			getModules(withName<any>('RowManager'), RowManager => {
				try {
					const prototype = RowManager?.prototype
					if (
						typeof prototype?.generate !== 'function' ||
						patched.has(prototype)
					)
						return
					patched.add(prototype)
					cleanup(
						after(prototype, 'generate', ((row: any) => {
							try {
								const message = row?.message
								if (!message || typeof message !== 'object') return row
								stats.rows++
								const next = withStatus(message)
								if (next === message) return row
								row.message = next
								return row.message === next ? row : { ...row, message: next }
							} catch {
								return row
							}
						}) as never),
					)
				} catch {}
			}),
			// Someone in the open chat changed status: redraw.
			onFluxEventDispatched('PRESENCE_UPDATES', (payload: any) => {
				try {
					const ups: any[] = payload?.updates ?? []
					if (ups.some(u => authors.has(String(u?.user?.id)))) refreshSoon()
				} catch {}
				return payload
			}),
			onFluxEventDispatched('GUILD_MEMBERS_CHUNK', (payload: any) => {
				if (payload?.presences?.length) refreshSoon()
				return payload
			}),
		)
	},
	SettingsComponent: SettingsPage,
})
