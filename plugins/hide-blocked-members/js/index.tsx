import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { ScrollView } from 'react-native'
import { softInstead as instead } from './patch'

/**
 * Hide Blocked Members.
 *
 * Removes blocked and/or ignored people from a server's member list. The list's data
 * (ChannelMemberStore.getProps) is `rows` (GROUP headers + MEMBER rows, with gaps for people not
 * loaded yet) and `groups` (each header's row index + member count). We drop the rows of people you
 * hide and re-index / re-count the groups, so no empty gap is left where they were. Gaps Discord
 * keeps for not-yet-loaded members are left exactly as they are. (Row-dropping logic adapted from
 * the Never Talked plugin.)
 */

interface Settings {
	/** Remove blocked people from the member list. */
	hideBlocked: boolean
	/** Remove ignored people from the member list. */
	hideIgnored: boolean
}

const DEFAULTS: Settings = { hideBlocked: true, hideIgnored: true }

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

const S = () => Stores as any
const rel = () => S().RelationshipStore
const memberStore = () => S().ChannelMemberStore

const MEMBER = 'MEMBER'

/** A copy of Discord's list data with other rows/groups, keeping everything else (methods, hidden fields). */
function withRows(props: any, rows: any[], groups: any): any {
	const copy = Object.create(
		Object.getPrototypeOf(props),
		Object.getOwnPropertyDescriptors(props),
	)
	const set = (k: string, v: any) =>
		Object.defineProperty(copy, k, {
			value: v,
			enumerable: true,
			configurable: true,
			writable: true,
		})
	set('rows', rows)
	if (groups !== props.groups) set('groups', groups)
	return copy
}

/** A copy of a group with other fields, keeping its getters (Online / Offline titles are getters). */
function groupWith(g: any, fields: Record<string, any>): any {
	const copy = Object.create(
		Object.getPrototypeOf(g),
		Object.getOwnPropertyDescriptors(g),
	)
	for (const [k, v] of Object.entries(fields))
		Object.defineProperty(copy, k, {
			value: v,
			enumerable: true,
			configurable: true,
			writable: true,
		})
	return copy
}

const isMember = (row: any) =>
	row != null &&
	typeof row === 'object' &&
	row.type === MEMBER &&
	row.user?.id != null

/**
 * Drops the loaded members `drop` says, moving later indexes down and re-counting each group. Gaps
 * Discord keeps for people not loaded yet are left as they are. Returns `props` untouched when
 * nothing is dropped.
 */
function rework(props: any, drop: (userId: string) => boolean): any {
	const rows: any[] = props?.rows
	if (!Array.isArray(rows)) return props
	const remove = new Set<number>()
	for (let i = 0; i < rows.length; i++) {
		if (!(i in rows)) continue
		const row = rows[i]
		if (!isMember(row)) continue
		if (drop(String(row.user.id))) remove.add(i)
	}
	if (!remove.size) return props

	const groups: any[] = props?.groups
	const out: any[] = []
	const newIndex = new Map<number, number>()
	const droppedIn = new Map<number, number>()
	let group = -1
	for (let i = 0; i < rows.length; i++) {
		if (remove.has(i)) {
			droppedIn.set(group, (droppedIn.get(group) ?? 0) + 1)
			continue
		}
		newIndex.set(i, out.length)
		if (i in rows) {
			if (rows[i]?.type === 'GROUP') group = i
			out[out.length] = rows[i]
		} else out.length++
	}
	const nextGroups = Array.isArray(groups)
		? groups.map(g => {
				const idx = typeof g?.index === 'number' ? g.index : -1
				const at = newIndex.get(idx)
				const minus = droppedIn.get(idx) ?? 0
				return at === undefined && !minus
					? g
					: groupWith(g, {
							index: at ?? g.index,
							count: Math.max(0, (g.count ?? 0) - minus),
						})
			})
		: groups
	return withRows(props, out, nextGroups)
}

/**
 * What was last made of each list. Discord asks for the list on every presence change and redraws
 * when it gets different arrays, so an unchanged list must come back as the same arrays. Discord
 * edits `rows` in place and counts `version` up when it does.
 */
interface Done {
	groups: any
	version: any
	epoch: number
	rows: any[]
	outGroups: any
}
let done = new WeakMap<any[], Done>()
/** Goes up when your settings, or who you block or ignore, change. */
let epoch = 0

function refresh() {
	epoch++
	try {
		memberStore()?.emitChange?.()
	} catch {}
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		// Best-effort: never let a throw escape start() (Valenced would disable the plugin).
		try {
			const store = memberStore()
			if (typeof store?.getProps === 'function') {
				cleanup(
					instead(
						store,
						'getProps',
						function (this: unknown, args: any[], orig: any) {
							const out: any = Reflect.apply(orig, this, args)
							try {
								const s = settings()
								if (!s.hideBlocked && !s.hideIgnored) return out
								if (!Array.isArray(out?.rows)) return out
								const r = rel()
								if (!r) return out
								const drop = (uid: string) =>
									(s.hideBlocked && !!r.isBlocked?.(uid)) ||
									(s.hideIgnored && !!r.isIgnored?.(uid))
								const last = done.get(out.rows)
								if (
									last &&
									last.epoch === epoch &&
									last.version === out.version &&
									last.groups === out.groups
								)
									return last.rows === out.rows
										? out
										: withRows(out, last.rows, last.outGroups)
								const next = rework(out, drop)
								done.set(out.rows, {
									groups: out.groups,
									version: out.version,
									epoch,
									rows: next.rows,
									outGroups: next.groups,
								})
								return next
							} catch {
								return out
							}
						},
					),
				)
			}
			// Blocking or ignoring someone updates an open member list right away.
			const r = rel()
			if (typeof r?.addChangeListener === 'function') {
				let timer: ReturnType<typeof setTimeout> | undefined
				const changed = () => {
					clearTimeout(timer)
					timer = setTimeout(refresh, 0)
				}
				r.addChangeListener(changed)
				cleanup(() => {
					clearTimeout(timer)
					r.removeChangeListener?.(changed)
				})
			}
			refresh()
		} catch {}

		cleanup(() => {
			storage = undefined
			done = new WeakMap()
			refresh()
		})
	},
	SettingsComponent,
})

function SettingsComponent({ api }: { api: any }) {
	const { Stack, Text, TableRowGroup, TableSwitchRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(api.jsonStorage.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) => {
		api.jsonStorage.set({ ...s, ...patch }, true)
		refresh()
	}

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/semibold">Hide Blocked Members</Text>
				<Text variant="text-sm/normal" color="text-muted">
					Removes blocked and/or ignored people from a server's member list.
					Their rows are dropped and the group counts re-worked, so no empty gap
					is left where they were.
				</Text>

				<TableRowGroup title="Remove from the member list">
					<TableSwitchRow
						label="Blocked people"
						value={s.hideBlocked}
						onValueChange={(hideBlocked: boolean) => set({ hideBlocked })}
					/>
					<TableSwitchRow
						label="Ignored people"
						value={s.hideIgnored}
						onValueChange={(hideIgnored: boolean) => set({ hideIgnored })}
					/>
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}
