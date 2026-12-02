/**
 * The member list's data (ChannelMemberStore.getProps, Discord 356): `rows` with GROUP headers and
 * MEMBER rows (gaps for people not loaded yet), and `groups` with each header's row `index` and
 * member `count`; the list reads member i of group g at rows[groups[g].index + 1 + i]. Where
 * people are hidden, their rows are dropped and the groups re-indexed and recounted.
 * Otherwise the data is left exactly as it is (the label is drawn by the row, see index.tsx).
 */

export type Answer = 'never' | 'talked' | undefined

const MEMBER = 'MEMBER'
export const LABEL = 'Never talked here'

/** A copy of Discord's list data with other rows/groups, keeping everything else it has (methods, hidden fields). */
export function withRows(props: any, rows: any[], groups: any): any {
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

/** A copy of a group with other fields, keeping its getters (the Online / Offline titles are getters). */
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
 * Drops the loaded members `drop` says (people who never talked, or everyone not known to have
 * talked). Discord's list is loaded in pieces and keeps gaps for people not loaded yet; those,
 * and every row that isn't a loaded member, are kept exactly as they are (gaps stay gaps), as
 * the list breaks on anything else in their place. Without `drop`, Discord's data is untouched
 * (the row draws the label). `seen` is told about every loaded member, to be checked.
 */
export function rework(
	props: any,
	drop: ((userId: string) => boolean) | undefined,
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
		if (drop?.(uid)) never.add(i)
	}
	if (!never.size) return props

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
