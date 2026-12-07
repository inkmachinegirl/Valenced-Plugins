import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Discord's relationship type for a blocked user.
 * (0 = none, 1 = friend, 2 = blocked, 3 = incoming request, 4 = outgoing request)
 */
export const RELATIONSHIP_BLOCKED = 2

/** Discord IDs (snowflakes) are 17 to 20 digit numbers. */
const SNOWFLAKE = /^\d{17,20}$/

/** Analytics context Discord expects alongside relationship changes. */
const CONTEXT = { location: 'ContextMenu' }

interface RelationshipActionCreators {
	addRelationship(options: {
		userId: string
		context?: { location: string }
		type?: number
	}): Promise<unknown>
	removeRelationship(
		userId: string,
		context?: { location: string },
	): Promise<unknown>
	/** Discord's "Ignore" (hide messages, mute notifications without blocking). */
	ignoreUser?(userId: string, location?: string): Promise<unknown>
	unignoreUser?(userId: string, location?: string): Promise<unknown>
}

interface HttpRequest {
	url: string
	body?: unknown
	oldFormErrors?: boolean
}

interface HttpModule {
	get(request: HttpRequest): Promise<{ body?: any }>
	put(request: HttpRequest): Promise<unknown>
	del(request: HttpRequest): Promise<unknown>
}

interface RelationshipStore {
	getBlockedIDs?(): string[]
	getSince?(userId: string): string | undefined
	isBlocked(userId: string): boolean
	isIgnored?(userId: string): boolean
	getRelationshipType(userId: string): number
}

interface User {
	id: string
	username: string
	globalName?: string | null
	avatar?: string | null
	discriminator?: string
}

interface UserStore {
	getUser(userId: string): User | undefined
	getCurrentUser(): User | undefined
	getUsers?(): Record<string, User> | User[]
}

/** Normalises user input: trims spaces and strips a `<@id>` / `<@!id>` mention. */
export function parseUserId(input: string): string | null {
	const id = input.trim().replace(/^<@!?(\d+)>$/, '$1')
	return SNOWFLAKE.test(id) ? id : null
}

function getRelationshipActions() {
	const [actions] = lookupModule(
		withProps<RelationshipActionCreators>(
			'addRelationship',
			'removeRelationship',
		),
	)
	return actions as RelationshipActionCreators | undefined
}

/**
 * Discord's REST helper. It adds the account's auth headers itself,
 * so this plugin never touches the token.
 */
function getHttp() {
	const [http] = lookupModule(
		withProps<HttpModule & { getAPIBaseURL(): string }>(
			'getAPIBaseURL',
			'get',
			'put',
			'del',
		),
	)
	return http as HttpModule | undefined
}

const relationshipUrl = (userId: string) => `/users/@me/relationships/${userId}`

function relationshipStore() {
	return Stores.RelationshipStore as unknown as RelationshipStore | undefined
}

function userStore() {
	return Stores.UserStore as unknown as UserStore | undefined
}

export function isBlocked(userId: string): boolean {
	return relationshipStore()?.isBlocked?.(userId) ?? false
}

export function isCurrentUser(userId: string): boolean {
	return userStore()?.getCurrentUser?.()?.id === userId
}

/** Calls `listener` whenever Discord's block/friend list changes (including account switches). */
export function subscribeRelationships(listener: () => void): () => void {
	const store = relationshipStore() as any
	store?.addChangeListener?.(listener)
	return () => store?.removeChangeListener?.(listener)
}

/** ID of the account currently logged in. */
export function currentUserId(): string | undefined {
	return userStore()?.getCurrentUser?.()?.id
}

/** IDs of every account signed in on this device (the account switcher). */
export function ownAccountIds(): string[] {
	const store = Stores.MultiAccountStore as any
	const users = store?.getUsers?.() ?? store?.getValidUsers?.() ?? []
	const list: any[] = Array.isArray(users) ? users : Object.values(users ?? {})
	return list
		.map(u => u?.id)
		.filter((id): id is string => typeof id === 'string')
}

/** Everyone the current account has blocked, with when (Unix ms) if Discord knows. */
export function blockedOnAccount(): Array<{ id: string; since?: number }> {
	const store = relationshipStore()
	const ids = store?.getBlockedIDs?.()
	if (!Array.isArray(ids)) return []
	return ids.map(raw => {
		const id = String(raw)
		const since = Date.parse(store?.getSince?.(id) ?? '')
		return { id, since: Number.isFinite(since) ? since : undefined }
	})
}

/** Name and picture of someone Discord has loaded, without asking Discord. */
export function knownUserInfo(userId: string): UserInfo | undefined {
	const u = userStore()?.getUser?.(userId)
	return u?.username ? toUserInfo(u) : undefined
}

/** Relationship type 1 is "friend". */
export function isFriend(userId: string): boolean {
	return relationshipStore()?.getRelationshipType?.(userId) === 1
}

export async function blockUser(userId: string): Promise<void> {
	const actions = getRelationshipActions()
	if (actions) {
		await actions.addRelationship({
			userId,
			context: CONTEXT,
			type: RELATIONSHIP_BLOCKED,
		})
		return
	}

	const http = getHttp()
	if (!http)
		throw new Error("Couldn't find Discord's relationship or HTTP module")

	await http.put({
		url: relationshipUrl(userId),
		body: { type: RELATIONSHIP_BLOCKED },
		oldFormErrors: true,
	})
}

export async function unblockUser(userId: string): Promise<void> {
	const actions = getRelationshipActions()
	if (actions) {
		await actions.removeRelationship(userId, CONTEXT)
		return
	}

	const http = getHttp()
	if (!http)
		throw new Error("Couldn't find Discord's relationship or HTTP module")

	await http.del({ url: relationshipUrl(userId), oldFormErrors: true })
}

export function isIgnored(userId: string): boolean {
	return relationshipStore()?.isIgnored?.(userId) ?? false
}

/** Discord's Ignore: their messages are hidden and notifications muted, without blocking. */
export async function ignoreUser(userId: string): Promise<void> {
	const actions = getRelationshipActions()
	if (typeof actions?.ignoreUser === 'function') {
		await actions.ignoreUser(userId, CONTEXT.location)
		return
	}
	const http = getHttp()
	if (!http) throw new Error("Couldn't find Discord's Ignore action")
	await http.put({
		url: `${relationshipUrl(userId)}/ignore`,
		oldFormErrors: true,
	})
}

export async function unignoreUser(userId: string): Promise<void> {
	const actions = getRelationshipActions()
	if (typeof actions?.unignoreUser === 'function') {
		await actions.unignoreUser(userId, CONTEXT.location)
		return
	}
	const http = getHttp()
	if (!http) throw new Error("Couldn't find Discord's Ignore action")
	await http.del({
		url: `${relationshipUrl(userId)}/ignore`,
		oldFormErrors: true,
	})
}

/** Pulls a readable message out of Discord's HTTP errors. */
export function errorMessage(error: unknown): string {
	const e = error as {
		body?: { message?: string }
		status?: number
		message?: string
	}
	if (e?.body?.message) return e.body.message
	if (e?.status === 404) return 'No user exists with that ID'
	return e?.message ?? String(error)
}

export interface UserInfo {
	id: string
	/** Display name, falling back to the username. */
	name: string
	username: string
	avatarUrl: string
}

const CDN = 'https://cdn.discordapp.com'

/** Discord's default avatar index, used when a user has no profile picture. */
function defaultAvatarIndex(id: string, discriminator?: string): number {
	if (discriminator && discriminator !== '0') return Number(discriminator) % 5
	if (typeof BigInt === 'function') return Number((BigInt(id) >> 22n) % 6n)
	return 0
}

export function toUserInfo(raw: {
	id: string
	username: string
	global_name?: string | null
	globalName?: string | null
	avatar?: string | null
	discriminator?: string
}): UserInfo {
	const globalName = raw.globalName ?? raw.global_name
	const avatarUrl = raw.avatar
		? `${CDN}/avatars/${raw.id}/${raw.avatar}.${raw.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`
		: `${CDN}/embed/avatars/${defaultAvatarIndex(raw.id, raw.discriminator)}.png`
	return {
		id: raw.id,
		name: globalName || raw.username,
		username: raw.username,
		avatarUrl,
	}
}

const userCache = new Map<string, Promise<UserInfo | null>>()

/** A user's name and avatar, already cached, or fetched from Discord once. */
export function fetchUserInfo(userId: string): Promise<UserInfo | null> {
	const known = userCache.get(userId)
	if (known) return known

	const request = (async () => {
		const cached = userStore()?.getUser?.(userId)
		if (cached?.username) return toUserInfo(cached)

		const http = getHttp()
		if (!http) return null
		try {
			const { body } = await http.get({ url: `/users/${userId}` })
			if (body?.username) return toUserInfo(body)
		} catch {}
		try {
			const { body } = await http.get({ url: `/users/${userId}/profile` })
			if (body?.user?.username) return toUserInfo(body.user)
		} catch {}
		return null
	})()

	// Retry later instead of caching a failure forever.
	request.then(info => info ?? userCache.delete(userId))
	userCache.set(userId, request)
	return request
}

// ---- Finding someone by name ----------------------------------------------

export interface NameQuery {
	/** Lowercased, without a leading `@`. */
	text: string
	/** It could be a username (or an old `name#1234`), so an exact username match counts. */
	username: boolean
}

/** What was typed, if it can be searched for: at least 2 characters. */
export function parseNameQuery(input: string): NameQuery | null {
	const text = input.trim().replace(/^@/, '').toLowerCase()
	if (text.length < 2 || text.length > 40) return null
	return {
		text,
		username:
			/^[a-z0-9_.]{2,32}$/.test(text) || /^[^#@:]{2,32}#\d{4}$/.test(text),
	}
}

/** Someone to search among who Discord may have forgotten (a lost friend, someone remembered). */
export interface ExtraPerson {
	id: string
	username: string
	name: string
	avatar?: string | null
	/** A full picture link, used instead of [avatar]. */
	avatarUrl?: string
	discriminator?: string
}

interface Candidate {
	user: User
	/** Display name, and your nickname for them if they're a friend. */
	names: string[]
	avatarUrl?: string
}

const infoOf = (c: Candidate): UserInfo => {
	const info = toUserInfo(c.user)
	return c.avatarUrl ? { ...info, avatarUrl: c.avatarUrl } : info
}

const tagOf = (u: { username: string; discriminator?: string }) =>
	(u.discriminator && u.discriminator !== '0'
		? `${u.username}#${u.discriminator}`
		: u.username
	).toLowerCase()

/** Everyone Discord has loaded (servers, DMs, friends), plus [extra]. */
function candidates(extra: ExtraPerson[]): Candidate[] {
	const all = userStore()?.getUsers?.()
	const users = all ? (Array.isArray(all) ? all : Object.values(all)) : []
	const rel = relationshipStore() as any
	const byId = new Map<string, Candidate>()
	for (const u of users) {
		if (typeof u?.username !== 'string') continue
		const nick = rel?.getNickname?.(u.id)
		byId.set(u.id, {
			user: u,
			names: [u.globalName, nick]
				.filter(Boolean)
				.map(n => String(n).toLowerCase()),
		})
	}
	for (const p of extra) {
		const known = byId.get(p.id)
		if (known) {
			known.names.push(p.name.toLowerCase())
			continue
		}
		byId.set(p.id, {
			user: {
				id: p.id,
				username: p.username,
				globalName: p.name,
				avatar: p.avatar,
				discriminator: p.discriminator,
			},
			names: [p.name.toLowerCase()],
			avatarUrl: p.avatarUrl,
		})
	}
	return [...byId.values()]
}

/**
 * How well [c] matches: 0 its exact username, 1 its exact name, 2 a username starting with it,
 * 3 a name starting with it, 4 one containing it; -1 no match.
 */
function scoreOf(c: Candidate, q: NameQuery): number {
	const tag = tagOf(c.user)
	if (q.username && tag === q.text) return 0
	if (c.names.includes(q.text)) return 1
	if (tag.startsWith(q.text)) return 2
	if (c.names.some(n => n.startsWith(q.text))) return 3
	if (tag.includes(q.text) || c.names.some(n => n.includes(q.text))) return 4
	return -1
}

export interface NameMatches {
	/** The one person it must be: their exact username, or the only one with exactly that name. */
	exact?: UserInfo
	/** Others whose name or username matches. */
	similar: UserInfo[]
}

function match(
	q: NameQuery,
	extra: ExtraPerson[],
): NameMatches & { done: boolean } {
	const me = currentUserId()
	const scored: Array<[number, Candidate]> = []
	for (const c of candidates(extra)) {
		if (c.user.id === me) continue
		const score = scoreOf(c, q)
		if (score >= 0) scored.push([score, c])
	}
	scored.sort(
		(a, b) => a[0] - b[0] || tagOf(a[1].user).localeCompare(tagOf(b[1].user)),
	)
	const byUsername = scored.find(([s]) => s === 0)
	const byName = scored.filter(([s]) => s === 1)
	const exact = byUsername ?? (byName.length === 1 ? byName[0] : undefined)
	return {
		exact: exact ? infoOf(exact[1]) : undefined,
		similar: scored
			.filter(e => e !== exact)
			.slice(0, 8)
			.map(([, c]) => infoOf(c)),
		done: !!exact,
	}
}

/**
 * Asks your servers for members whose username or server nickname starts with [query], as
 * Discord's own member search does (GuildActionCreators.requestMembers(guildIds, query, limit,
 * presences) in Discord 358: a GUILD_MEMBERS_REQUEST to the gateway; the members found are added
 * to UserStore).
 */
function requestServerMembers(query: string) {
	const [actions] = lookupModule(
		(withProps as any)('requestMembers', 'requestMembersById'),
	) as unknown as [any]
	if (typeof actions?.requestMembers !== 'function') return false
	const guilds = (Stores as any).GuildStore
	const ids: string[] =
		guilds?.getGuildIds?.() ?? Object.keys(guilds?.getGuilds?.() ?? {})
	if (!ids.length) return false
	// A handful of servers per request, the way Discord asks.
	for (let i = 0; i < ids.length; i += 25)
		actions.requestMembers(ids.slice(i, i + 25), query, 10, false)
	return true
}

const sleep = (ms: number) => new Promise(ok => setTimeout(ok, ms))

/**
 * Finds people by username or name. Discord has no lookup by username for accounts (the only
 * endpoint that takes one sends a friend request), so this looks among the people Discord knows
 * and [extra] (lost friends), then asks your servers and looks again.
 */
export async function findByName(
	q: NameQuery,
	extra: ExtraPerson[] = [],
	isCancelled: () => boolean = () => false,
): Promise<NameMatches> {
	let found = match(q, extra)
	if (found.done) return found
	// Server search matches the start of names; an old name#1234 is searched by its name.
	if (!requestServerMembers(q.text.replace(/#\d{4}$/, ''))) return found
	for (let waited = 0; waited < 3000 && !isCancelled(); waited += 300) {
		await sleep(300)
		found = match(q, extra)
		if (found.done) break
	}
	return found
}
