import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/** A shortcut: a DM or group DM, a server channel or thread, or a whole server. */
export interface Shortcut {
	kind: 'dm' | 'channel' | 'guild'
	id: string
	/** The server of a channel. */
	guildId?: string
}

export type Layout = 'column' | 'row'
export type Side = 'right' | 'left'
export type Size = 'small' | 'normal' | 'large'

export interface Settings {
	shortcuts: Shortcut[]
	collapsed: boolean
	layout: Layout
	side: Side
	size: Size
	badges: boolean
	/** Shown when you have more than this many: the rest scroll. */
	visible: number
}

export const DEFAULTS: Settings = {
	shortcuts: [],
	collapsed: false,
	layout: 'column',
	side: 'right',
	size: 'normal',
	badges: true,
	visible: 4,
}

export const SIZES: Record<Size, number> = { small: 40, normal: 50, large: 60 }

let storage: any
export const bindStorage = (s: any) => {
	storage = s
}
export const settings = (): Settings => ({
	...DEFAULTS,
	...(storage?.cache ?? {}),
})
export const useSettings = (): Settings => ({
	...DEFAULTS,
	...(storage?.use?.() ?? {}),
})
export function save(patch: Partial<Settings>) {
	storage?.set?.({ ...settings(), ...patch }, true)
}

const S = () => Stores as any
const same = (a: Shortcut, b: Shortcut) => a.kind === b.kind && a.id === b.id

export const has = (sc: Shortcut) => settings().shortcuts.some(x => same(x, sc))
export function add(sc: Shortcut) {
	if (!has(sc))
		save({ shortcuts: [...settings().shortcuts, sc], collapsed: false })
}
export function remove(sc: Shortcut) {
	save({ shortcuts: settings().shortcuts.filter(x => !same(x, sc)) })
}
export function move(sc: Shortcut, by: number) {
	const list = [...settings().shortcuts]
	const i = list.findIndex(x => same(x, sc))
	const j = i + by
	if (i < 0 || j < 0 || j >= list.length) return
	;[list[i], list[j]] = [list[j], list[i]]
	save({ shortcuts: list })
}

/** The shortcut for a channel object (DM, group DM, channel or thread). */
export function shortcutOfChannel(channel: any): Shortcut | undefined {
	if (!channel?.id) return undefined
	if (channel.type === 1 || channel.type === 3)
		return { kind: 'dm', id: String(channel.id) }
	const guildId = channel.guild_id ?? channel.guildId
	return guildId
		? { kind: 'channel', id: String(channel.id), guildId: String(guildId) }
		: undefined
}

// ---------------------------------------------------------------------------------------------
// What a shortcut shows.

export interface Info {
	name: string
	/** Picture URL, or undefined for initials. */
	image?: string
	initials: string
	/** A small mark for channels (#) and group DMs. */
	mark?: string
	/** Gone: the chat or server can't be found (left, deleted, or not loaded yet). */
	missing: boolean
}

const initialsOf = (name: string) =>
	name
		.replace(/[#'’]/g, '')
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 3)
		.map(w => Array.from(w)[0])
		.join('')
		.toUpperCase() || '?'

function avatarOf(user: any, size = 96): string | undefined {
	try {
		return user?.getAvatarURL?.(undefined, size, false) ?? undefined
	} catch {
		return undefined
	}
}

const guildIcon = (guild: any) =>
	guild?.icon
		? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=96`
		: undefined

export function infoOf(sc: Shortcut): Info {
	try {
		if (sc.kind === 'guild') {
			const g = S().GuildStore?.getGuild?.(sc.id)
			const name = String(g?.name ?? 'Server')
			return {
				name,
				image: guildIcon(g),
				initials: initialsOf(name),
				missing: !g,
			}
		}
		const c = S().ChannelStore?.getChannel?.(sc.id)
		if (!c) return { name: 'Chat', initials: '?', missing: true }
		if (c.type === 1) {
			const uid = c.recipients?.[0] ?? c.rawRecipients?.[0]?.id
			const u = uid ? S().UserStore?.getUser?.(uid) : undefined
			const nick = uid ? S().RelationshipStore?.getNickname?.(uid) : undefined
			const name = String(
				nick ||
					u?.globalName ||
					u?.global_name ||
					u?.username ||
					c.name ||
					'DM',
			)
			return {
				name,
				image: avatarOf(u),
				initials: initialsOf(name),
				missing: false,
			}
		}
		if (c.type === 3) {
			const ids: string[] = c.recipients ?? []
			const users = ids.map(id => S().UserStore?.getUser?.(id)).filter(Boolean)
			const name = String(
				c.name ||
					users.map((u: any) => u.globalName ?? u.username).join(', ') ||
					'Group',
			)
			const image = c.icon
				? `https://cdn.discordapp.com/channel-icons/${c.id}/${c.icon}.png?size=96`
				: avatarOf(users[0])
			return {
				name,
				image,
				initials: initialsOf(name),
				mark: '👥',
				missing: false,
			}
		}
		const g = S().GuildStore?.getGuild?.(c.guild_id ?? sc.guildId)
		const name = `#${c.name ?? 'channel'}`
		return {
			name: g?.name ? `${name} · ${g.name}` : name,
			image: guildIcon(g),
			initials: initialsOf(String(c.name ?? '#')),
			mark: '#',
			missing: false,
		}
	} catch {
		return { name: '?', initials: '?', missing: true }
	}
}

/** Unread mentions, and whether there's anything unread. */
export function unreadOf(sc: Shortcut): { mentions: number; unread: boolean } {
	try {
		if (sc.kind === 'guild') {
			const st = S().GuildReadStateStore
			return {
				mentions: Number(st?.getMentionCount?.(sc.id) ?? 0),
				unread: !!st?.hasUnread?.(sc.id),
			}
		}
		const st = S().ReadStateStore
		return {
			mentions: Number(st?.getMentionCount?.(sc.id) ?? 0),
			unread: !!st?.hasUnread?.(sc.id),
		}
	} catch {
		return { mentions: 0, unread: false }
	}
}

// ---------------------------------------------------------------------------------------------
// Opening one.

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

/** Opens the shortcut the way a link to it would. Returns false if Discord's router wasn't found. */
export function open(sc: Shortcut): boolean {
	const routing = moduleWith('transitionToGuild') ?? moduleWith('transitionTo')
	try {
		if (sc.kind === 'guild') {
			if (routing?.transitionToGuild) routing.transitionToGuild(sc.id)
			else if (routing?.transitionTo) routing.transitionTo(`/channels/${sc.id}`)
			else return false
			return true
		}
		const guild =
			sc.kind === 'dm'
				? '@me'
				: (sc.guildId ?? S().ChannelStore?.getChannel?.(sc.id)?.guild_id)
		if (routing?.transitionTo) {
			routing.transitionTo(`/channels/${guild}/${sc.id}`)
			return true
		}
		if (sc.kind === 'dm') {
			const ch = moduleWith('selectPrivateChannel')
			if (ch) {
				ch.selectPrivateChannel(sc.id)
				return true
			}
		}
	} catch {}
	return false
}

// ---------------------------------------------------------------------------------------------
// Everything that can be added, for the search in settings.

export interface Candidate extends Shortcut {
	name: string
	detail: string
}

export function candidates(query: string, limit = 40): Candidate[] {
	const q = query.trim().toLowerCase().replace(/^#/, '')
	const out: Candidate[] = []
	const push = (c: Candidate) => {
		if (
			out.length < limit &&
			!has(c) &&
			(!q ||
				c.name.toLowerCase().includes(q) ||
				c.detail.toLowerCase().includes(q))
		)
			out.push(c)
	}
	try {
		let ids: string[] =
			S().PrivateChannelSortStore?.getPrivateChannelIds?.() ?? []
		if (!ids.length)
			ids = Object.keys(S().ChannelStore?.getMutablePrivateChannels?.() ?? {})
		for (const id of ids) {
			const info = infoOf({ kind: 'dm', id })
			if (!info.missing)
				push({
					kind: 'dm',
					id,
					name: info.name,
					detail: info.mark ? 'Group DM' : 'DM',
				})
		}
	} catch {}
	try {
		const guilds: any[] = Object.values(S().GuildStore?.getGuilds?.() ?? {})
		for (const g of guilds)
			push({ kind: 'guild', id: g.id, name: g.name, detail: 'Server' })
		// Channels only once something's typed: every server's channels is a long list.
		if (q)
			for (const g of guilds) {
				const chans: any[] =
					S().GuildChannelStore?.getChannels?.(g.id)?.SELECTABLE ?? []
				for (const entry of chans) {
					const c = entry?.channel ?? entry
					if (c?.id)
						push({
							kind: 'channel',
							id: c.id,
							guildId: g.id,
							name: `#${c.name}`,
							detail: g.name,
						})
				}
			}
	} catch {}
	return out
}
