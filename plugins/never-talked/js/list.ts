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

/** A member row remembered after Discord unloaded it: which group it was in and where. */
export interface Kept {
	row: any
	group: string
	at: number
}
const KEPT_MAX = 5000

/**
 * "Only people who talked": a list made of talkers alone, with no gaps. Discord only loads the
 * part of a big member list near where you are, so every loaded member is remembered in `kept`
 * (by user), and talkers stay listed after Discord unloads them; loaded rows are the freshest.
 * Groups keep Discord's order and titles, with their counts and indexes for the new rows.
 */
export function onlyTalkers(
	props: any,
	kept: Map<string, Kept>,
	isTalker: (userId: string) => boolean,
	seen: (userId: string) => void,
): any {
	const rows: any[] = props?.rows
	const groups: any[] = props?.groups
	if (!Array.isArray(rows) || !Array.isArray(groups)) return props
	const groupAt = (i: number) =>
		groups.find(
			g =>
				typeof g?.index === 'number' &&
				i > g.index &&
				i <= g.index + (g.count ?? 0),
		)?.id
	for (let i = 0; i < rows.length; i++) {
		if (!(i in rows) || !isMember(rows[i])) continue
		const uid = String(rows[i].user.id)
		seen(uid)
		const group = groupAt(i)
		if (group == null) continue
		kept.delete(uid)
		kept.set(uid, { row: rows[i], group: String(group), at: i })
	}
	while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!)

	const byGroup = new Map<string, Kept[]>()
	for (const [uid, k] of kept)
		if (isTalker(uid)) {
			const list = byGroup.get(k.group) ?? []
			list.push(k)
			byGroup.set(k.group, list)
		}
	const out: any[] = []
	const nextGroups = groups.map(g => {
		const members = (byGroup.get(String(g?.id)) ?? []).sort(
			(a, b) => a.at - b.at,
		)
		const index = out.length
		out.push(
			typeof g?.index === 'number' && rows[g.index]?.type === 'GROUP'
				? rows[g.index]
				: { type: 'GROUP', key: g?.id, id: g?.id },
		)
		for (const m of members) out.push(m.row)
		return groupWith(g, { index, count: members.length })
	})
	return withRows(props, out, nextGroups)
}
