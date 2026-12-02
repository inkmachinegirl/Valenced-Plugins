import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import type { Answer } from './list'

/**
 * Whether someone ever talked in a server, asked in groups: one server message search for
 * several people at once (what "from: A from: B …" does: Discord sends author_id once per
 * person). No results: none of them ever talked. Otherwise everyone whose message is in the
 * results talked, and the rest are asked again without them. One search at a time, a few
 * seconds apart with some randomness. Answers are kept: "talked" for good, "never" for a month (their first message seen makes them "talked" sooner).
 *
 * Messages Discord loads anyway (chats you open, new messages, your searches) also count as
 * "talked", with no search at all (see `talked`).
 */

const GAP_MS = 3000
const JITTER_MS = 1500
/** While you're in chat (member list closed): gentler, one search every 6–9 seconds. */
const SLOW_GAP_MS = 6000
const SLOW_JITTER_MS = 3000
const NEVER_TTL = 30 * 864e5
const QUEUE_MAX = 400
/** People per search. Lowered to 1 if Discord ever refuses several at once. */
let groupSize = 10

export interface Store {
	get(key: string): { a: 0 | 1; t: number } | undefined
	put(key: string, a: 0 | 1): void
}

let http: any
function getHttp() {
	if (http) return http
	try {
		const [mod] = lookupModule(
			(withProps as any)('getAPIBaseURL', 'get'),
		) as any
		http = mod?.get ? mod : mod?.default
	} catch {}
	return http
}

export const checkStatus = {
	searched: 0,
	waitingFor: 0,
	lastError: '',
	/** People known to have talked from messages Discord loaded (no search needed). */
	fromMessages: 0,
}

/** Authors of a search response's messages (lists of hits with context, or plain messages). */
export function authorsOf(body: any): Set<string> {
	const out = new Set<string>()
	const walk = (m: any) => {
		if (Array.isArray(m)) for (const x of m) walk(x)
		else if (m?.author?.id != null) out.add(String(m.author.id))
	}
	walk(body?.messages)
	return out
}

export function createChecker(
	store: Store,
	onAnswer: () => void,
	slow: () => boolean = () => false,
) {
	/** `${guildId}:${userId}`, the end of the line goes first. */
	const queue: string[] = []
	const queued = new Set<string>()
	/** Asked alone (a group search didn't tell who in it talked). */
	const alone = new Set<string>()
	let timer: any
	let busy = false
	let stopped = false
	let pauseUntil = 0

	const answer = (guildId: string, userId: string): Answer => {
		const hit = store.get(`${guildId}:${userId}`)
		if (!hit) return undefined
		if (hit.a === 1) return 'talked'
		// A month-old "never" still counts while it's being checked again.
		return 'never'
	}
	const fresh = (key: string) => {
		const hit = store.get(key)
		return !!hit && (hit.a === 1 || Date.now() - hit.t < NEVER_TTL)
	}

	const unqueue = (key: string) => {
		if (!queued.delete(key)) return
		const at = queue.lastIndexOf(key)
		if (at >= 0) queue.splice(at, 1)
	}

	/** Back in line, first after whoever is next. */
	const again = (keys: string[], first: boolean) => {
		for (const key of keys) {
			if (queued.has(key) || fresh(key)) continue
			queued.add(key)
			if (first) queue.push(key)
			else queue.unshift(key)
		}
	}

	const schedule = (ms: number) => {
		if (timer || stopped || !queue.length) return
		timer = setTimeout(run, ms)
	}

	/** The next people to ask: the end of the line, same server, up to `groupSize`. */
	function nextGroup(): string[] {
		const group: string[] = []
		let guild = ''
		for (let i = queue.length - 1; i >= 0 && group.length < groupSize; i--) {
			const key = queue[i]!
			if (fresh(key)) {
				queue.splice(i, 1)
				queued.delete(key)
				continue
			}
			const g = key.slice(0, key.indexOf(':'))
			if (guild && g !== guild) continue
			if (alone.has(key) && group.length) continue
			guild = g
			group.push(key)
			queue.splice(i, 1)
			queued.delete(key)
			if (alone.has(key)) break
		}
		return group
	}

	async function run() {
		timer = undefined
		if (busy || stopped) return
		const wait = pauseUntil - Date.now()
		if (wait > 0) return schedule(wait)
		const group = nextGroup()
		checkStatus.waitingFor = queue.length
		if (!group.length) return
		const guildId = group[0]!.slice(0, group[0]!.indexOf(':'))
		const users = group.map(k => k.slice(k.indexOf(':') + 1))
		busy = true
		try {
			// As Discord sends it: author_id once per person.
			const query = [
				...users.map(u => `author_id=${encodeURIComponent(u)}`),
				'include_nsfw=true',
			].join('&')
			const res = await getHttp()?.get?.({
				url: `/guilds/${guildId}/messages/search`,
				query,
				retries: 0,
			})
			const total = res?.body?.total_results
			if (res?.status === 202 || typeof total !== 'number') {
				// The search index is still building: ask them again later.
				pauseUntil = Date.now() + 15000
				again(group, true)
			} else {
				checkStatus.searched++
				if (total === 0) {
					for (const k of group) store.put(k, 0)
				} else if (group.length === 1) {
					store.put(group[0]!, 1)
				} else {
					const authors = authorsOf(res.body)
					const rest: string[] = []
					group.forEach((k, i) => {
						if (authors.has(users[i]!)) store.put(k, 1)
						else rest.push(k)
					})
					// Nobody in the group could be told apart: ask them one by one.
					if (rest.length === group.length) for (const k of rest) alone.add(k)
					// The rest again, without the ones who talked (their messages hid the others').
					again(rest, true)
				}
				onAnswer()
			}
		} catch (e: any) {
			checkStatus.lastError = e?.body?.message ?? e?.message ?? String(e)
			const retry = Number(e?.body?.retry_after)
			pauseUntil = Date.now() + (retry > 0 ? retry * 1000 + 500 : 30000)
			if (e?.status === 403) {
				// No permission to search there: never mark anyone for it.
				for (const k of group) store.put(k, 1)
				onAnswer()
			} else {
				// Several at once refused: one by one from now on.
				if (e?.status === 400 && group.length > 1) groupSize = 1
				again(group, true)
			}
		} finally {
			busy = false
			schedule(
				slow()
					? SLOW_GAP_MS + Math.random() * SLOW_JITTER_MS
					: GAP_MS + Math.random() * JITTER_MS,
			)
		}
	}

	return {
		answer,
		/**
		 * Someone is in a member list: ask about them when it's their turn. `onScreen`: their row
		 * is drawn right now, so they go first (the most recently drawn first); everyone else
		 * loaded waits behind them, top of the list first.
		 */
		seen(guildId: string, userId: string, onScreen = false) {
			const key = `${guildId}:${userId}`
			if (fresh(key)) return
			if (queued.has(key)) {
				if (!onScreen || queue[queue.length - 1] === key) return
				const at = queue.lastIndexOf(key)
				if (at >= 0) queue.splice(at, 1)
				queue.push(key)
			} else {
				queued.add(key)
				if (onScreen) queue.push(key)
				else queue.unshift(key)
				// Too many: the ones furthest from the screen are forgotten (seen again later).
				while (queue.length > QUEUE_MAX) queued.delete(queue.shift()!)
			}
			checkStatus.waitingFor = queue.length
			schedule(GAP_MS)
		},
		/** People of that server waiting to be checked. */
		waiting(guildId: string): number {
			const prefix = `${guildId}:`
			let n = 0
			for (const k of queue) if (k.startsWith(prefix)) n++
			return n
		},
		/** A message by them in that server was seen: they talked, no search needed. */
		talked(guildId: string, userId: string): boolean {
			const key = `${guildId}:${userId}`
			if (store.get(key)?.a === 1) return false
			store.put(key, 1)
			unqueue(key)
			alone.delete(key)
			checkStatus.fromMessages++
			checkStatus.waitingFor = queue.length
			return true
		},
		stop() {
			stopped = true
			clearTimeout(timer)
			queue.length = 0
			queued.clear()
			alone.clear()
		},
	}
}
