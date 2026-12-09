import { Stores } from '@valenced/discord/flux'
import { compile, snippet } from './match'
import {
	blockUser,
	errorMessage,
	ignoreUser,
	isBlocked,
	isCurrentUser,
	isFriend,
	isIgnored,
} from './relationships'
import type { Matcher } from './match'

export type Source = 'message' | 'role' | 'bio'
export type Scope = 'open' | 'everywhere'

/** A keyword found on someone: what the prompt shows, kept in the log. */
export interface Match {
	key: string
	userId: string
	name: string
	username?: string
	avatar?: string
	keyword: string
	source: Source
	/** The message, role name or bio (shortened). */
	text: string
	/** Where it was seen: "#general · Server", "your DMs", "Server". */
	where: string
	at: number
}

export interface Allowed {
	id: string
	name: string
}

export interface Settings {
	on: boolean
	keywords: string[]
	/** Plain keywords also match inside words. */
	partial: boolean
	messages: boolean
	roles: boolean
	bio: boolean
	scope: Scope
	skipFriends: boolean
	skipBots: boolean
	/** People you said "Not them" for: never asked about again. */
	allowed: Allowed[]
	/** Recent matches, newest first. */
	log: Match[]
}

export const DEFAULTS: Settings = {
	on: true,
	keywords: [],
	partial: false,
	messages: true,
	roles: true,
	bio: true,
	scope: 'open',
	skipFriends: true,
	skipBots: false,
	allowed: [],
	log: [],
}

export const LOG_MAX = 40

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

// ---- Keywords ----------------------------------------------------------------------------------

let compiled: { key: string; matcher: Matcher } | undefined
export function matcher(s = settings()): Matcher {
	const key = JSON.stringify([s.keywords, s.partial])
	if (compiled?.key !== key)
		compiled = { key, matcher: compile(s.keywords, s.partial) }
	return compiled.matcher
}

// ---- Who's worth asking about ------------------------------------------------------------------

/** People already asked about (or waiting to be) since Discord started. */
const asked = new Set<string>()

export const isAllowed = (id: string, s = settings()) =>
	s.allowed.some(a => a.id === id)

/** Whether a match on [userId] should still be acted on. */
export function worthAsking(userId: string, s = settings()): boolean {
	if (!userId || isCurrentUser(userId)) return false
	if (isBlocked(userId) || isIgnored(userId)) return false
	if (isAllowed(userId, s)) return false
	if (s.skipFriends && isFriend(userId)) return false
	return true
}

// ---- Names and places --------------------------------------------------------------------------

const CDN = 'https://cdn.discordapp.com'

function avatarOf(id: string, hash?: string | null): string | undefined {
	if (!hash) return undefined
	return `${CDN}/avatars/${id}/${hash}.png?size=128`
}

function personOf(userId: string, raw?: any) {
	const u = raw ?? S().UserStore?.getUser?.(userId)
	const username = u?.username
	return {
		name: u?.globalName ?? u?.global_name ?? username ?? `User ${userId}`,
		username,
		avatar: avatarOf(userId, u?.avatar),
	}
}

const guildName = (id?: string) =>
	id ? (S().GuildStore?.getGuild?.(id)?.name as string | undefined) : undefined

function placeOf(channelId?: string, guildId?: string): string {
	const ch = channelId ? S().ChannelStore?.getChannel?.(channelId) : undefined
	if (ch?.type === 1) return 'your DMs'
	if (ch?.type === 3) return ch.name ? `group DM ${ch.name}` : 'a group DM'
	const g = guildName(guildId ?? ch?.guild_id)
	if (ch?.name) return g ? `#${ch.name} · ${g}` : `#${ch.name}`
	return g ?? 'a chat'
}

function roleNames(guildId: string, userId: string, roles?: unknown): string[] {
	const ids: unknown =
		roles ?? S().GuildMemberStore?.getMember?.(guildId, userId)?.roles
	if (!Array.isArray(ids)) return []
	const all = (() => {
		try {
			return (
				S().GuildRoleStore?.getRoles?.(guildId) ??
				S().GuildStore?.getGuild?.(guildId)?.roles ??
				S().GuildStore?.getRoles?.(guildId)
			)
		} catch {
			return undefined
		}
	})()
	const out: string[] = []
	for (const id of ids) {
		let role: any
		try {
			role = S().GuildRoleStore?.getRole?.(guildId, id) ?? all?.[id as string]
		} catch {}
		if (typeof role?.name === 'string') out.push(role.name)
	}
	return out
}

// ---- Checking ----------------------------------------------------------------------------------

/** Servers × people whose roles were already looked at this session. */
const rolesChecked = new Set<string>()

function found(
	userId: string,
	source: Source,
	keyword: string,
	text: string,
	where: string,
	raw?: any,
) {
	const p = personOf(userId, raw)
	queueMatch({
		key: `${Date.now()}-${userId}-${source}`,
		userId,
		...p,
		keyword,
		source,
		text: snippet(text),
		where,
		at: Date.now(),
	})
}

function checkRoles(
	guildId: string,
	userId: string,
	roles?: unknown,
	raw?: any,
) {
	const key = `${guildId}:${userId}`
	if (rolesChecked.has(key)) return
	const names = roleNames(guildId, userId, roles)
	if (!names.length) return
	rolesChecked.add(key)
	const m = matcher()
	for (const name of names) {
		const kw = m.find(name)
		if (kw) {
			found(
				userId,
				'role',
				kw,
				`@${name}`,
				guildName(guildId) ?? 'a server',
				raw,
			)
			return
		}
	}
}

/** One message: its text, then its author's roles. */
export function checkMessage(
	msg: any,
	channelId?: string,
	guildIdHint?: string,
) {
	const s = settings()
	const author = msg?.author
	const userId = author?.id != null ? String(author.id) : ''
	if (!userId || msg?.webhook_id) return
	if (author.bot && s.skipBots) return
	if (asked.has(userId) || !worthAsking(userId, s)) return
	const cid = String(msg.channel_id ?? channelId ?? '')
	const guildId =
		msg.guild_id ?? guildIdHint ?? S().ChannelStore?.getChannel?.(cid)?.guild_id
	if (s.messages) {
		const kw = matcher(s).find(msg.content)
		if (kw) {
			found(userId, 'message', kw, msg.content, placeOf(cid, guildId), author)
			return
		}
	}
	if (s.roles && guildId)
		checkRoles(String(guildId), userId, msg.member?.roles, author)
}

/** A profile that just loaded: About me (account and server), and roles in that server. */
export function checkProfile(action: any) {
	const s = settings()
	const user = action?.user
	const userId = user?.id != null ? String(user.id) : ''
	if (!userId || asked.has(userId) || !worthAsking(userId, s)) return
	if (user.bot && s.skipBots) return
	const guildId =
		action?.guild_member_profile?.guild_id ?? action?.guildId ?? undefined
	if (s.bio) {
		const store = S().UserProfileStore
		const bios: unknown[] = [
			action?.user_profile?.bio,
			action?.guild_member_profile?.bio,
		]
		try {
			bios.push(store?.getUserProfile?.(userId)?.bio)
			if (guildId)
				bios.push(store?.getGuildMemberProfile?.(userId, guildId)?.bio)
		} catch {}
		const m = matcher(s)
		for (const bio of bios) {
			const kw = m.find(bio)
			if (kw) {
				found(userId, 'bio', kw, bio as string, 'their About me', user)
				return
			}
		}
	}
	if (s.roles && guildId)
		checkRoles(String(guildId), userId, action?.guild_member?.roles, user)
}

/** Whether a message event is in scope: the chat open now, any DM, or anywhere. */
export function inScope(
	channelId: string | undefined,
	loaded: boolean,
): boolean {
	if (settings().scope === 'everywhere' || loaded) return true
	if (!channelId) return false
	if (S().SelectedChannelStore?.getChannelId?.() === channelId) return true
	const type = S().ChannelStore?.getChannel?.(channelId)?.type
	return type === 1 || type === 3
}

// ---- The prompt queue --------------------------------------------------------------------------

const queue: Match[] = []
let showing = false
let shownAt = 0
/** Whether the open prompt reports its own closing (its extraContent mounted). */
let watched = false

let present: (m: Match) => void = () => {}
/** How a match is shown: set by the UI (an alert with Block / Ignore / Not them / Later). */
export const setPresenter = (fn: typeof present) => {
	present = fn
}

function queueMatch(m: Match) {
	if (asked.has(m.userId)) return
	asked.add(m.userId)
	const s = settings()
	save({ log: [m, ...s.log].slice(0, LOG_MAX) })
	queue.push(m)
	queueChanged()
	pump()
}

const queueListeners = new Set<() => void>()
const queueChanged = () => {
	for (const f of queueListeners) f()
}
/** How many matches are waiting behind the prompt on screen. */
export const waitingCount = () => queue.length
/** Calls [fn] whenever the waiting count changes. */
export function onQueueChange(fn: () => void): () => void {
	queueListeners.add(fn)
	return () => queueListeners.delete(fn)
}

export function pump() {
	// A prompt closed without telling us (its close watcher never mounted): don't stay stuck.
	if (showing && !watched && Date.now() - shownAt > 20_000) showing = false
	if (showing) return
	while (queue.length) {
		const next = queue.shift()!
		queueChanged()
		if (!worthAsking(next.userId)) continue
		showing = true
		watched = false
		shownAt = Date.now()
		try {
			present(next)
		} catch {
			showing = false
			continue
		}
		return
	}
}

/** The prompt's close watcher mounted: it will call [promptClosed]. */
export const promptWatched = () => {
	watched = true
}

export function promptClosed() {
	if (!showing) return
	showing = false
	setTimeout(pump, 500)
}

// ---- Actions -----------------------------------------------------------------------------------

export type Action = 'block' | 'ignore' | 'allow'

export async function act(
	action: Action,
	who: { userId: string; name: string },
	toast: (text: string) => void,
) {
	try {
		if (action === 'block') {
			await blockUser(who.userId)
			toast(`Blocked ${who.name}`)
		} else if (action === 'ignore') {
			await ignoreUser(who.userId)
			toast(`Ignored ${who.name}`)
		} else {
			const s = settings()
			if (!isAllowed(who.userId, s))
				save({ allowed: [...s.allowed, { id: who.userId, name: who.name }] })
			toast(`Won't ask about ${who.name} again`)
		}
	} catch (e) {
		toast(`Couldn't ${action} ${who.name}: ${errorMessage(e)}`)
	}
}

/** For tests: forget who was asked. */
export function resetSession() {
	asked.clear()
	rolesChecked.clear()
	queue.length = 0
	showing = false
}
