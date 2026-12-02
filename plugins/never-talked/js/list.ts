/**
 * The member list's data (ChannelMemberStore.getProps): `rows` with GROUP headers and MEMBER rows,
 * and `groups` with each header's row `index` and member `count`. Never-talked people get a
 * "Never talked here" status line (a custom-status activity on their row copy), and in servers
 * where they're hidden their rows are dropped and the groups recounted.
 */

export type Answer = 'never' | 'talked' | undefined

const MEMBER = 'MEMBER'
const CUSTOM_STATUS = 4
export const LABEL = 'Never talked here'

function marked(row: any): any {
	const acts: any[] = Array.isArray(row?.activities) ? row.activities : []
	const custom = acts.find(a => a?.type === CUSTOM_STATUS)
	const next = custom
		? acts.map(a => (a === custom ? { ...a, state: a.state ? `${LABEL} · ${a.state}` : LABEL } : a))
		: [
				// Every field a real custom status has, so nothing drawing it finds one missing.
				{
					type: CUSTOM_STATUS,
					name: 'Custom Status',
					id: 'custom',
					state: LABEL,
					emoji: null,
					created_at: 0,
					timestamps: {},
					flags: 0,
				},
				...acts,
			]
	return { ...row, activities: next }
}

/** A copy of Discord's list data with other rows/groups, keeping everything else it has (methods, hidden fields). */
export function withRows(props: any, rows: any[], groups: any): any {
	const copy = Object.create(Object.getPrototypeOf(props), Object.getOwnPropertyDescriptors(props))
	const set = (k: string, v: any) => Object.defineProperty(copy, k, { value: v, enumerable: true, configurable: true, writable: true })
	set('rows', rows)
	if (groups !== props.groups) set('groups', groups)
	return copy
}

const isMember = (row: any) => row != null && typeof row === 'object' && row.type === MEMBER && row.user?.id != null

/**
 * Marks (or, where hidden, drops) never-talked members. Discord's list is loaded in pieces and
 * keeps gaps for people not loaded yet; those, and every row that isn't a loaded member, are kept
 * exactly as they are (gaps stay gaps), as the list breaks on anything else in their place.
 */
export function rework(
	props: any,
	guildId: string,
	answer: (userId: string) => Answer,
	hide: boolean,
	seen: (userId: string) => void,
): any {
	const rows: any[] = props?.rows
	if (!Array.isArray(rows)) return props
	const never = new Set<number>()
	for (let i = 0; i < rows.length; i++) {
		if (!(i in rows)) continue
		const row = rows[i]
		if (!isMember(row)) continue
		const uid = String(row.user.id)
		seen(uid)
		if (answer(uid) === 'never') never.add(i)
	}
	if (!never.size) return props

	if (!hide) {
		// Same length, same gaps, same indexes: only those rows replaced.
		const out = rows.slice()
		for (const i of never) out[i] = marked(rows[i])
		return withRows(props, out, props.groups)
	}

	// Hidden: drop those rows and move later indexes down, gaps kept as gaps.
	const groups: any[] = props?.groups
	const out: any[] = []
	const newIndex = new Map<number, number>()
	const droppedIn = new Map<number, number>()
	let group = -1
	for (let i = 0; i < rows.length; i++) {
		if (never.has(i)) {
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
				return at === undefined && !minus ? g : { ...g, index: at ?? g.index, count: Math.max(0, (g.count ?? 0) - minus) }
			})
		: groups
	return withRows(props, out, nextGroups)
}
