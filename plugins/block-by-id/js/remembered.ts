import { exists, readFile } from '@valenced/modules/native/fs'
import { pluginStorageDirFor } from '@valenced/plugins/constants'

/**
 * Everyone I Remember You (MarkLong0467, GPL-3.0, marklong0467.github.io/EskimoPlugins; a port of
 * IRememberYou for Equicord) has saved, if it's installed. Only its saved file is read, the way
 * Plugin Exporter reads plugins' settings: storage.json in its storage folder
 * (pluginStorageDirFor(id)), `{ data: { <group key>: { id, name, users: { <user id>: { id,
 * username, tag, iconURL?, extra?: { updatedAt?, isOwner? } } } } } }`. Group keys: a server's id,
 * `dm` for people met outside a server, `friends` for your friends, `gdm:<channel id>` for group
 * DMs. It saves every three minutes, so the newest few minutes may be missing.
 */

export const REMEMBER_ID = 'marklong.i-remember-you'

export interface RememberedPerson {
	id: string
	username: string
	/** `name#1234` for old accounts, else the username. */
	tag: string
	iconURL?: string
	/** Unix ms they were last seen by I Remember You, 0 if unknown. */
	seenAt: number
	/** In its Friends group: they were your friend at some point. */
	wasFriend: boolean
	/** Where they were met: "Friends", "DMs", a group DM or server's name. */
	where: string[]
}

const whereOf = (key: string, name: unknown) =>
	key === 'friends'
		? 'Friends'
		: key === 'dm'
			? 'DMs'
			: typeof name === 'string' && name && name !== 'dm'
				? name
				: key.startsWith('gdm:')
					? 'Group DM'
					: 'A server'

/** Everyone it remembers, once each, most recently seen first; `undefined` if it has nothing saved. */
export async function loadRemembered(): Promise<
	RememberedPerson[] | undefined
> {
	let saved: any
	try {
		const path = `${pluginStorageDirFor(REMEMBER_ID)}/storage.json`
		if (!(await exists(path))) return undefined
		saved = JSON.parse(await readFile(path))
	} catch {
		return undefined
	}
	const groups = saved?.data
	if (!groups || typeof groups !== 'object') return undefined
	const people = new Map<string, RememberedPerson>()
	for (const [key, group] of Object.entries<any>(groups)) {
		const users = group?.users
		if (!users || typeof users !== 'object') continue
		const where = whereOf(key, group?.name)
		for (const u of Object.values<any>(users)) {
			const id = typeof u?.id === 'string' ? u.id : undefined
			if (!id || !/^\d{17,20}$/.test(id) || typeof u.username !== 'string')
				continue
			const seenAt = Number(u.extra?.updatedAt) || 0
			const had = people.get(id)
			if (had) {
				if (!had.where.includes(where)) had.where.push(where)
				had.wasFriend ||= key === 'friends'
				if (seenAt > had.seenAt) {
					had.seenAt = seenAt
					had.iconURL = u.iconURL ?? had.iconURL
				}
				continue
			}
			people.set(id, {
				id,
				username: u.username,
				tag: typeof u.tag === 'string' && u.tag ? u.tag : u.username,
				iconURL: typeof u.iconURL === 'string' ? u.iconURL : undefined,
				seenAt,
				wasFriend: key === 'friends',
				where: [where],
			})
		}
	}
	return [...people.values()].sort((a, b) => b.seenAt - a.seenAt)
}
