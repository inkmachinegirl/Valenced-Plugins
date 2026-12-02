import { Dispatcher } from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { instead } from '@valenced/patcher'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { checkStatus, createChecker } from './check'
import { findModule } from './find'
import { LABEL, onlyTalkers, rework, withRows } from './list'
import { createWalker, walkStatus } from './walk'
import type { Kept } from './list'

const S = () => Stores as any

/** The member row (Discord 356): it shows `subLabel` when given, otherwise the activity line. */
const USER_ROW =
	'modules/main_tabs_v2/native/shared_components/user_list/UserRow.tsx'
let rowHooked = false

interface Settings {
	/** `${guildId}:${userId}` → [1 talked / 0 never, checked at]. */
	answers: Record<string, [0 | 1, number]>
	/** Servers where never-talked people are hidden from the member list. */
	hideGuilds: string[]
	/** In those servers only people known to have talked are shown (not checked yet: hidden too). */
	onlyTalked: boolean
	/** Keep checking the server you're in while you chat (member list closed). */
	background: boolean
	/** Hidden in every server (then `showGuilds` are the exceptions). */
	hideAll: boolean
	showGuilds: string[]
}
const DEFAULTS: Settings = {
	answers: {},
	hideGuilds: [],
	onlyTalked: true,
	background: true,
	hideAll: false,
	showGuilds: [],
}
let storage: any
let answers: Record<string, [0 | 1, number]> = {}
let hideGuilds = new Set<string>()
let onlyTalked = true
let background = true
/** When Discord itself last read a member list (it's open), and whether we're reading one. */
let discordReadAt = 0
let ourRead = false
const listOpen = () => Date.now() - discordReadAt < 5000
let hideAll = false
let showGuilds = new Set<string>()
/** Whether a server's member list hides people (this plugin's setting or Chat Filters' eye). */
const hiddenIn = (guildId: string) =>
	hideAll ? !showGuilds.has(guildId) : hideGuilds.has(guildId)
let version = 0
/** Servers whose messages teach who talked: hidden ones and member lists opened this session. */
const learnGuilds = new Set<string>()
const scannedChannels = new Set<string>()

const settingsNow = (): Settings => ({
	...DEFAULTS,
	...(storage?.cache ?? {}),
	answers,
	hideGuilds: [...hideGuilds],
	onlyTalked,
	background,
	hideAll,
	showGuilds: [...showGuilds],
})

/** Answers kept at most (the oldest go first), so busy servers don't fill the storage. */
const MAX_ANSWERS = 15000

let saveTimer: any
const save = () => {
	clearTimeout(saveTimer)
	saveTimer = setTimeout(() => {
		const keys = Object.keys(answers)
		if (keys.length > MAX_ANSWERS) {
			keys.sort((x, y) => answers[x]![1] - answers[y]![1])
			for (const k of keys.slice(0, keys.length - MAX_ANSWERS * 0.8))
				delete answers[k]
		}
		storage?.set?.(settingsNow(), true)
	}, 5000)
}

let redrawTimer: any
const redraw = () => {
	version++
	clearTimeout(redrawTimer)
	redrawTimer = setTimeout(() => {
		try {
			S().ChannelMemberStore?.emitChange?.()
		} catch {}
	}, 400)
}

const checker = () => current
let current: ReturnType<typeof createChecker> | undefined
let walker: ReturnType<typeof createWalker> | undefined
/** Member rows seen per server, so talkers stay listed after Discord unloads them. */
const kept = new Map<string, Map<string, Kept>>()

/** For other plugins (Chat Filters' eye menu). */
const api = {
	isHidden: hiddenIn,
	setHidden(guildId: string, on: boolean) {
		if (on) learnGuilds.add(guildId)
		if (hideAll) {
			// Hidden everywhere: this server becomes (or stops being) an exception.
			if (on) showGuilds.delete(guildId)
			else showGuilds.add(guildId)
		} else if (on) hideGuilds.add(guildId)
		else hideGuilds.delete(guildId)
		save()
		redraw()
	},
}

const guildOf = (channelId: unknown): string => {
	try {
		return String(S().ChannelStore?.getChannel?.(channelId)?.guild_id ?? '')
	} catch {
		return ''
	}
}

/** Marks a message's author as someone who talked in its server (where it's worth remembering). */
function learn(message: any, guildId: string): boolean {
	const userId = message?.author?.id
	if (userId == null || message?.webhook_id) return false
	if (!guildId || !(learnGuilds.has(guildId) || hiddenIn(guildId))) return false
	return !!current?.talked(guildId, String(userId))
}

/** Actions carrying messages: new ones, chats opened, your own searches. */
const LEARN_FROM = [
	'MESSAGE_CREATE',
	'LOAD_MESSAGES_SUCCESS',
	'SEARCH_MESSAGES_SUCCESS',
	'SEARCH_FINISH',
]
function learnFromAction(action: any) {
	try {
		let learned = false
		const walk = (m: any) => {
			if (Array.isArray(m)) for (const x of m) walk(x)
			else if (
				m &&
				learn(
					m,
					String(
						action?.guildId ??
							m.guild_id ??
							guildOf(m.channel_id ?? action?.channelId),
					),
				)
			)
				learned = true
		}
		walk(action?.message)
		walk(action?.messages)
		if (learned) redraw()
	} catch {}
}

/** The messages already loaded in the chat whose member list opened (once per channel). */
function learnFromChannel(channelId: unknown) {
	if (channelId == null || scannedChannels.has(String(channelId))) return
	scannedChannels.add(String(channelId))
	try {
		const messages = S().MessageStore?.getMessages?.(channelId)
		const list: any[] = messages?.toArray?.() ?? messages?._array ?? []
		const guildId = guildOf(channelId)
		let learned = false
		for (const m of list) if (learn(m, guildId)) learned = true
		if (learned) redraw()
	} catch {}
}

/**
 * Our answers, so Discord gets back the very same object while nothing changed: by Discord's
 * object (same object in, same out) and by its rows (a new object around the same rows).
 */
interface Done {
	v: number
	/** 'off', 'never' (never-talked hidden) or 'talked' (only people who talked shown). */
	mode: string
	/** Discord's list version it was made from. */
	pv?: unknown
	/** Our rows and groups, or undefined when Discord's are used unchanged. */
	rows?: any[]
	groups?: any
}
const byRows = new WeakMap<object, Done>()
const byProps = new WeakMap<object, { v: number; mode: string; result: any }>()

function SettingsPage() {
	const { TableRowGroup, TableRow, TableSwitchRow } = Design as any
	const [, tick] = useState(0)
	const [strict, setStrict] = useState(onlyTalked)
	const [inChat, setInChat] = useState(background)
	const [all, setAll] = useState(hideAll)
	const never = Object.values(answers).filter(a => a[0] === 0).length
	const talked = Object.keys(answers).length - never
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<TableRowGroup title="How it works">
				<TableRow
					label="People you see in member lists are checked"
					subLabel="A message search for up to 10 people at once (like from: them), people on your screen first. Messages Discord loads (chats you open, new messages) count too, without any search. Answers are kept: talked for good, never talked for a month"
				/>
				<TableRow
					label={'"Never talked here" under their name'}
					subLabel={
						rowHooked
							? 'Member list rows: hooked'
							: 'Member list rows: not found yet (open a member list)'
					}
				/>
			</TableRowGroup>
			<TableRowGroup title="Hide people">
				<TableSwitchRow
					label="In every server"
					subLabel={
						all
							? `Member lists hide them everywhere${showGuilds.size ? ` except ${showGuilds.size} server${showGuilds.size === 1 ? '' : 's'}` : ''}`
							: `Off: only in servers you pick${hideGuilds.size ? ` (${hideGuilds.size} now)` : ''}`
					}
					value={all}
					onValueChange={(v: boolean) => {
						hideAll = v
						setAll(v)
						for (const g of v ? [] : hideGuilds) learnGuilds.add(g)
						save()
						redraw()
					}}
				/>
				<TableRow
					label="One server at a time"
					subLabel="With Chat Filters: its eye button on the member list has a switch per server (with this on, it makes exceptions)"
				/>
				<TableSwitchRow
					label="Only people who talked"
					subLabel={
						strict
							? 'The list shows only people known to have talked, and fills in as they are checked'
							: 'Off: only people known to have never talked are hidden, the rest stay while being checked'
					}
					value={strict}
					onValueChange={(v: boolean) => {
						onlyTalked = v
						setStrict(v)
						save()
						redraw()
					}}
				/>
				<TableSwitchRow
					label="Keep going while you chat"
					subLabel={
						inChat
							? "The server you're in is checked even with its member list closed, more slowly (a search every 6–9 seconds)"
							: 'Off: only while a member list is open'
					}
					value={inChat}
					onValueChange={(v: boolean) => {
						background = v
						setInChat(v)
						save()
					}}
				/>
			</TableRowGroup>
			<TableRowGroup title="Status">
				{walkStatus.total ? (
					<TableRow
						label="Big member list"
						subLabel={`Loaded and checked piece by piece: ${walkStatus.loadedUpTo} of ${walkStatus.total} rows`}
					/>
				) : null}
				<TableRow
					label="Known so far"
					subLabel={`${talked} talked · ${never} never talked · ${checkStatus.searched} searches and ${checkStatus.fromMessages} from messages this session · ${checkStatus.waitingFor} waiting`}
				/>
				{checkStatus.lastError ? (
					<TableRow
						label="Last search problem"
						subLabel={checkStatus.lastError}
					/>
				) : null}
				<TableRow
					label="Forget all answers"
					onPress={() => {
						answers = {}
						save()
						redraw()
						tick(n => n + 1)
					}}
				/>
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }: any) {
		storage = jsonStorage
		const s: Settings = { ...DEFAULTS, ...(jsonStorage?.cache ?? {}) }
		answers = { ...s.answers }
		hideGuilds = new Set(s.hideGuilds)
		onlyTalked = s.onlyTalked !== false
		background = s.background !== false
		discordReadAt = 0
		hideAll = s.hideAll === true
		showGuilds = new Set(s.showGuilds)
		learnGuilds.clear()
		scannedChannels.clear()
		for (const g of hideGuilds) learnGuilds.add(g)
		current = createChecker(
			{
				get: key => {
					const a = answers[key]
					return a ? { a: a[0], t: a[1] } : undefined
				},
				put: (key, a) => {
					answers[key] = [a, Date.now()]
					save()
				},
			},
			redraw,
			() => background && !listOpen(),
		)
		walker = createWalker(
			guildId => current?.waiting(guildId) ?? 0,
			() => {
				try {
					S().ChannelMemberStore?.emitChange?.()
				} catch {}
			},
		)
		kept.clear()
		;(globalThis as any).__neverTalked = api

		// While you chat: the server you're in is read and loaded as if its member list were open.
		const subscribedAt = new Map<string, number>()
		const inBackground = setInterval(() => {
			if (!background || listOpen()) return
			try {
				const channelId = S().SelectedChannelStore?.getChannelId?.()
				const guildId = guildOf(channelId)
				if (!guildId || !hiddenIn(guildId)) return
				ourRead = true
				let props: any
				try {
					props = S().ChannelMemberStore?.getProps?.(guildId, channelId)
				} finally {
					ourRead = false
				}
				// Nothing loaded yet (the list was never opened): ask for its top, once in a while.
				const now = Date.now()
				if (
					!props?.rows?.length &&
					now - (subscribedAt.get(channelId) ?? 0) > 30_000
				) {
					subscribedAt.set(channelId, now)
					;(Dispatcher as any).dispatch({
						type: 'GUILD_SUBSCRIPTIONS_CHANNEL',
						guildId,
						channelId,
						ranges: [[0, 99]],
					})
				}
			} catch {}
		}, 2500)
		cleanup(() => clearInterval(inBackground))

		// Messages Discord loads anyway: their authors talked, no search needed.
		for (const type of LEARN_FROM)
			try {
				;(Dispatcher as any).subscribe(type, learnFromAction)
				cleanup(() => (Dispatcher as any).unsubscribe(type, learnFromAction))
			} catch {}

		const store = S().ChannelMemberStore
		if (typeof store?.getProps === 'function')
			cleanup(
				instead(
					store,
					'getProps',
					function (this: unknown, args: any[], orig: any) {
						const out: any = Reflect.apply(orig, this, args)
						if (!ourRead) discordReadAt = Date.now()
						try {
							const guildId = String(args[0] ?? '')
							const rows = out?.rows
							if (!guildId || !Array.isArray(rows)) return out
							learnGuilds.add(guildId)
							learnFromChannel(args[1])
							const mode = !hiddenIn(guildId)
								? 'off'
								: onlyTalked
									? 'talked'
									: 'never'
							if (mode === 'talked')
								walker?.open(
									guildId,
									String(
										args[1] ?? S().SelectedChannelStore?.getChannelId?.() ?? '',
									),
									rows.length,
								)
							const pv = out?.version
							const same = byProps.get(out)
							if (same && same.v === version && same.mode === mode)
								return same.result
							let done = byRows.get(rows)
							if (
								!done ||
								done.v !== version ||
								done.mode !== mode ||
								done.pv !== pv
							) {
								const c = checker()
								const me = String(S().UserStore?.getCurrentUser?.()?.id ?? '')
								const drop =
									mode === 'off'
										? undefined
										: (uid: string) => {
												const a = c?.answer(guildId, uid)
												// You always stay in the list.
												if (mode === 'talked')
													return a !== 'talked' && uid !== me
												return a === 'never'
											}
								const seen = (uid: string) => c?.seen(guildId, uid)
								let guildKept = kept.get(guildId)
								if (!guildKept) kept.set(guildId, (guildKept = new Map()))
								const next =
									mode === 'talked'
										? onlyTalkers(out, guildKept, uid => !drop!(uid), seen)
										: rework(out, drop, seen)
								done =
									next === out
										? { v: version, mode, pv }
										: {
												v: version,
												mode,
												pv,
												rows: next.rows,
												groups: next.groups,
											}
								byRows.set(rows, done)
							}
							const result = done.rows
								? withRows(out, done.rows, done.groups)
								: out
							byProps.set(out, { v: version, mode, result })
							return result
						} catch {
							return out
						}
					},
				),
			)

		// The label: the row's own subLabel, for people known to have never talked in that server.
		rowHooked = false
		cleanup(
			findModule(USER_ROW, [], (mod: any) => {
				const plain = typeof mod?.default === 'function'
				const host = plain ? mod : mod?.default?.type ? mod.default : undefined
				const key = plain ? 'default' : 'type'
				if (rowHooked || !host || typeof host[key] !== 'function') return
				rowHooked = true
				cleanup(
					instead(host, key, function (this: unknown, args: any[], orig: any) {
						try {
							const p = args[0]
							const guildId = p?.guildId
							const userId = p?.user?.id
							// Drawn now, so on screen: checked before everyone else.
							if (guildId && userId)
								current?.seen(String(guildId), String(userId), true)
							if (
								guildId &&
								userId &&
								p.subLabel === undefined &&
								current?.answer(String(guildId), String(userId)) === 'never'
							)
								return Reflect.apply(orig, this, [
									{ ...p, subLabel: LABEL },
									...args.slice(1),
								])
						} catch {}
						return Reflect.apply(orig, this, args)
					}),
				)
			}),
		)

		cleanup(() => {
			current?.stop()
			current = undefined
			walker?.stop()
			walker = undefined
			kept.clear()
			;(globalThis as any).__neverTalked = undefined
			clearTimeout(saveTimer)
			storage?.set?.(settingsNow(), true)
			storage = undefined
			learnGuilds.clear()
			redraw()
		})
	},
	SettingsComponent: SettingsPage,
} as any)
