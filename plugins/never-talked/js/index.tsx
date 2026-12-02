import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { instead } from '@valenced/patcher'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { checkStatus, createChecker } from './check'
import { findModule } from './find'
import { LABEL, rework, withRows } from './list'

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
}
const DEFAULTS: Settings = { answers: {}, hideGuilds: [] }
let storage: any
let answers: Record<string, [0 | 1, number]> = {}
let hideGuilds = new Set<string>()
let version = 0

let saveTimer: any
const save = () => {
	clearTimeout(saveTimer)
	saveTimer = setTimeout(
		() =>
			storage?.set?.(
				{
					...DEFAULTS,
					...(storage?.cache ?? {}),
					answers,
					hideGuilds: [...hideGuilds],
				},
				true,
			),
		5000,
	)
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

/** For other plugins (Blocked Messages Toggle's eye menu). */
const api = {
	isHidden: (guildId: string) => hideGuilds.has(guildId),
	setHidden(guildId: string, on: boolean) {
		if (on) hideGuilds.add(guildId)
		else hideGuilds.delete(guildId)
		save()
		redraw()
	},
}

/**
 * Our answers, so Discord gets back the very same object while nothing changed: by Discord's
 * object (same object in, same out) and by its rows (a new object around the same rows).
 */
interface Done {
	v: number
	hide: boolean
	/** Our rows and groups, or undefined when Discord's are used unchanged. */
	rows?: any[]
	groups?: any
}
const byRows = new WeakMap<object, Done>()
const byProps = new WeakMap<object, { v: number; hide: boolean; result: any }>()

function SettingsPage() {
	const { TableRowGroup, TableRow } = Design as any
	const [, tick] = useState(0)
	const never = Object.values(answers).filter(a => a[0] === 0).length
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<TableRowGroup title="How it works">
				<TableRow
					label="People you see in member lists are checked"
					subLabel="One message search every few seconds (like typing from: them), people on your screen first. Answers are kept: talked for good, never talked for a week"
				/>
				<TableRow
					label={'"Never talked here" under their name'}
					subLabel={
						rowHooked
							? 'Member list rows: hooked'
							: 'Member list rows: not found yet (open a member list)'
					}
				/>
				<TableRow
					label="Hide them in a server"
					subLabel="Chat Filters' eye menu on the member list has a switch for it"
				/>
			</TableRowGroup>
			<TableRowGroup title="Status">
				<TableRow
					label="Checked so far"
					subLabel={`${Object.keys(answers).length} people · ${never} never talked · ${checkStatus.searched} searches this session · ${checkStatus.waitingFor} waiting`}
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
		const s = { ...DEFAULTS, ...(jsonStorage?.cache ?? {}) }
		answers = { ...s.answers }
		hideGuilds = new Set(s.hideGuilds)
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
		)
		;(globalThis as any).__neverTalked = api

		const store = S().ChannelMemberStore
		if (typeof store?.getProps === 'function')
			cleanup(
				instead(
					store,
					'getProps',
					function (this: unknown, args: any[], orig: any) {
						const out: any = Reflect.apply(orig, this, args)
						try {
							const guildId = String(args[0] ?? '')
							const rows = out?.rows
							if (!guildId || !Array.isArray(rows)) return out
							const hide = hideGuilds.has(guildId)
							const same = byProps.get(out)
							if (same && same.v === version && same.hide === hide)
								return same.result
							let done = byRows.get(rows)
							if (!done || done.v !== version || done.hide !== hide) {
								const c = checker()
								const next = rework(
									out,
									guildId,
									uid => c?.answer(guildId, uid),
									hide,
									uid => c?.seen(guildId, uid),
								)
								done =
									next === out
										? { v: version, hide }
										: { v: version, hide, rows: next.rows, groups: next.groups }
								byRows.set(rows, done)
							}
							const result = done.rows
								? withRows(out, done.rows, done.groups)
								: out
							byProps.set(out, { v: version, hide, result })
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
			delete (globalThis as any).__neverTalked
			clearTimeout(saveTimer)
			storage?.set?.(
				{
					...DEFAULTS,
					...(storage?.cache ?? {}),
					answers,
					hideGuilds: [...hideGuilds],
				},
				true,
			)
			storage = undefined
			redraw()
		})
	},
	SettingsComponent: SettingsPage,
} as any)
