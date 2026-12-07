import { Stores } from '@valenced/discord/flux'
import { currentUserId } from './relationships'

/**
 * Remembers who stops being your friend, so you can still find them by name afterwards.
 *
 * Discord forgets someone once they're no longer your friend and you share no server or DM, so
 * the plugin keeps its own copy of each account's friends list (name, username, picture) and,
 * when someone is missing from it, notes them as a lost friend:
 *
 * - while Discord is open: a RELATIONSHIP_REMOVE event for someone who was a friend (it's seen
 *   before RelationshipStore drops them);
 * - for anyone removed while Discord was closed: a few seconds after an account connects, its
 *   saved friends list is compared with the one Discord just loaded.
 *
 * A removal you made yourself looks the same, so they're "lost friends", not "unfriended you".
 * Only people removed after this was added can be found.
 */

export interface FriendInfo {
	id: string
	username: string
	/** Display name, or your nickname for them. */
	name: string
	avatar?: string | null
	discriminator?: string
}

export interface LostFriend extends FriendInfo {
	/** The account they were a friend of. */
	account: string
	/** Unix time in milliseconds when it was noticed. */
	at: number
}

export interface FriendsState {
	/** Per account: its friends the last time it was looked at. */
	friendSnapshots?: Record<string, Record<string, FriendInfo>>
	/** Newest first. */
	lostFriends?: LostFriend[]
}

/** The list keeps this many; older ones drop off. */
const MAX_LOST = 100

const S = () => Stores as any

function infoOf(id: string): FriendInfo | undefined {
	const u = S().UserStore?.getUser?.(id)
	if (!u?.username) return undefined
	const nick = S().RelationshipStore?.getNickname?.(id)
	return {
		id,
		username: u.username,
		name: nick || u.globalName || u.username,
		avatar: u.avatar ?? null,
		discriminator: u.discriminator,
	}
}

/** The current account's friends now, or `undefined` if Discord hasn't loaded them. */
function currentFriends(): Record<string, FriendInfo> | undefined {
	const ids = S().RelationshipStore?.getFriendIDs?.()
	if (!Array.isArray(ids)) return undefined
	const out: Record<string, FriendInfo> = {}
	for (const id of ids) {
		const info = infoOf(String(id))
		if (info) out[info.id] = info
	}
	return out
}

export interface FriendsStorage {
	get(): Promise<FriendsState>
	update(patch: (s: FriendsState) => FriendsState): Promise<unknown>
}

function addLost(s: FriendsState, lost: LostFriend[]): FriendsState {
	if (!lost.length) return s
	const ids = new Set(lost.map(l => `${l.account}:${l.id}`))
	return {
		...s,
		lostFriends: [
			...lost,
			...(s.lostFriends ?? []).filter(l => !ids.has(`${l.account}:${l.id}`)),
		].slice(0, MAX_LOST),
	}
}

/**
 * Compares the account's saved friends with Discord's and saves the new list. Returns how many
 * were lost. Skipped while Discord seems not to have loaded the list (empty when it wasn't).
 */
export async function checkFriends(storage: FriendsStorage): Promise<number> {
	const account = currentUserId()
	const now = currentFriends()
	if (!account || !now) return 0
	const saved = (await storage.get()).friendSnapshots?.[account]
	const nowCount = Object.keys(now).length
	// An empty list is taken as not loaded yet; friends removed one by one while Discord is
	// open are still caught by onRelationshipRemove.
	if (saved && Object.keys(saved).length && nowCount === 0) return 0
	// Someone in the list who's now blocked was blocked by you: not lost.
	const blocked = (id: string) =>
		S().RelationshipStore?.getRelationshipType?.(id) === 2
	const lost: LostFriend[] = saved
		? Object.values(saved)
				.filter(f => !now[f.id] && !blocked(f.id))
				.map(f => ({ ...f, account, at: Date.now() }))
		: []
	await storage.update(s =>
		addLost(
			{
				...s,
				friendSnapshots: { ...(s.friendSnapshots ?? {}), [account]: now },
			},
			lost,
		),
	)
	return lost.length
}

/** A RELATIONSHIP_REMOVE: if they were a friend, they're lost. Runs before the store drops them. */
export function onRelationshipRemove(
	storage: FriendsStorage,
	payload: any,
): void {
	const id = String(payload?.relationship?.id ?? '')
	const account = currentUserId()
	if (!id || !account) return
	if (S().RelationshipStore?.getRelationshipType?.(id) !== 1) return
	const info = infoOf(id)
	if (!info) return
	storage
		.update(s => {
			const snapshot = { ...(s.friendSnapshots?.[account] ?? {}) }
			delete snapshot[id]
			return addLost(
				{
					...s,
					friendSnapshots: {
						...(s.friendSnapshots ?? {}),
						[account]: snapshot,
					},
				},
				[{ ...info, account, at: Date.now() }],
			)
		})
		.catch(() => {})
}
