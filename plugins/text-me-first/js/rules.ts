/** Who texts first, and who replies. No Discord in here, so it can be tested on its own. */

export interface Settings {
	/** Lock after you started this many chats in a row (0: never). */
	starts: number
	/** Lock after this many of your messages in a row without a reply (0: never). */
	unanswered: number
	/** Lock once nobody has written for this many hours (0: never). */
	staleHours: number
	/** ...but not when they wrote last, so you can still answer. */
	staleKeepTheirs: boolean
	/** Hours of silence before the next message counts as starting a new chat. */
	quietHours: number
	/** Show "Text anyway" on a locked chat. */
	allowUnlock: boolean
	/** Only the people in [only]; otherwise everyone but the people in [skip]. */
	onlyChosen: boolean
	/** User ids. */
	only: string[]
	skip: string[]
}
export const DEFAULTS: Settings = {
	starts: 3,
	unanswered: 5,
	staleHours: 72,
	staleKeepTheirs: false,
	quietHours: 8,
	allowUnlock: true,
	onlyChosen: false,
	only: [],
	skip: [],
}

export interface Msg {
	id: string
	me: boolean
}

export interface Rec {
	/** Newest message counted. */
	last: string
	/** Your messages in a row since they last wrote. */
	run: number
	/** Who started the last chats, oldest first: m (me) or t (them). */
	starts: string
	/** The quietHours this was counted with. */
	hours: number
}

const KEEP = 10
const EPOCH = 1420070400000

export const timeOf = (id: string) => Number(BigInt(id) >> 22n) + EPOCH
/** Message ids in order of time. */
export const cmp = (a: string, b: string) =>
	a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)

/**
 * [rec] with [msgs] (any order) counted in; ones already counted are left out. Without a [rec],
 * [fromStart] says whether they reach back to the very first message: if not, who started the
 * oldest chat isn't known, so it isn't counted.
 */
export function count(
	rec: Rec | undefined,
	msgs: Msg[],
	hours: number,
	fromStart = false,
): Rec {
	const out: Rec = rec ? { ...rec } : { last: '0', run: 0, starts: '', hours }
	let known = !!rec || fromStart
	for (const m of [...msgs].sort((a, b) => cmp(a.id, b.id))) {
		if (cmp(m.id, out.last) <= 0) continue
		const isStart =
			out.last === '0'
				? known
				: timeOf(m.id) - timeOf(out.last) >= hours * 3600000
		if (isStart) out.starts = (out.starts + (m.me ? 'm' : 't')).slice(-KEEP)
		out.run = m.me ? out.run + 1 : 0
		out.last = m.id
		known = true
	}
	return out
}

export type Lock =
	| { why: 'starts'; n: number }
	| { why: 'unanswered'; n: number }
	| { why: 'stale'; n: number }

/** Why the chat should be locked right now, if it should. */
export function lockOf(
	rec: Rec | undefined,
	s: Settings,
	now: number,
): Lock | undefined {
	if (!rec || rec.last === '0') return undefined
	if (s.unanswered > 0 && rec.run >= s.unanswered)
		return { why: 'unanswered', n: rec.run }
	// Never in the middle of a chat: only once it has gone quiet and the next message would start one.
	const quiet = now - timeOf(rec.last) >= s.quietHours * 3600000
	if (
		s.starts > 0 &&
		quiet &&
		rec.starts.length >= s.starts &&
		!rec.starts.slice(-s.starts).includes('t')
	)
		return { why: 'starts', n: s.starts }
	if (s.staleKeepTheirs && rec.run === 0) return undefined
	return staleOf(rec.last, s, now)
}

/** The lock for a chat whose newest message is [last], if that is too long ago. n is in hours. */
export function staleOf(
	last: string | undefined | null,
	s: Settings,
	now: number,
): Lock | undefined {
	if (!s.staleHours || !last || !/^[1-9]\d*$/.test(last)) return undefined
	const hours = (now - timeOf(last)) / 3600000
	return hours >= s.staleHours
		? { why: 'stale', n: Math.floor(hours) }
		: undefined
}

/** "14 hours", "1 day", "12 days". */
export function span(hours: number): string {
	const [n, unit] =
		hours < 24 ? [hours, 'hour'] : [Math.floor(hours / 24), 'day']
	return `${n} ${unit}${n === 1 ? '' : 's'}`
}

export const applies = (s: Settings, userId: string) =>
	s.onlyChosen ? s.only.includes(userId) : !s.skip.includes(userId)
