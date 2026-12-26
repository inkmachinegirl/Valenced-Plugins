import { Stores } from '@valenced/discord/flux'
import { getJsonStorage } from '@valenced/json-storage'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { pluginStorageDirFor } from '@valenced/plugins/constants'
import { cmp, count } from './rules'
import type { Msg, Rec } from './rules'

/**
 * Counts each DM's messages when you open it, and as they come in while it's open. The first time,
 * it reads back a few pages of history; after that only what is new. Only counts are kept (who
 * wrote and when), never what was written.
 */

const S = () => Stores as any
const PAGE = 100
const MAX_PAGES = 5
/** Chats to look back for: the strictest setting needs this many. */
const ENOUGH = 5
/** Text, replies and calls. Pins, name changes and the like don't count. */
const COUNTED = new Set([0, 3, 19])

let recs: Record<string, Rec> = {}
let file: any
let loaded: Promise<unknown> = Promise.resolve()

export function openRecords(pluginId: string) {
	file = getJsonStorage<{ recs: Record<string, Rec> }>(
		`${pluginStorageDirFor(pluginId)}/counts.json`,
	)
	loaded = Promise.resolve(file.get())
		.then((saved: any) => {
			recs = { ...(saved?.recs ?? {}), ...recs }
		})
		.catch(() => {})
}
export function closeRecords() {
	recs = {}
	file = undefined
}
export const recordOf = (channelId: string): Rec | undefined => recs[channelId]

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

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

async function page(channelId: string, query: string): Promise<any[]> {
	const h = getHttp()
	if (!h?.get) throw new Error('no http')
	const res = await h.get({
		url: `/channels/${channelId}/messages?limit=${PAGE}${query}`,
		retries: 1,
	})
	if (!Array.isArray(res?.body)) throw new Error('no messages')
	return res.body
}

/** The ones that count, written by you or by them, and really sent. */
function toMsgs(raw: any[], me: string, them: string): Msg[] {
	const out: Msg[] = []
	for (const m of raw) {
		const author = m?.author?.id
		if (author !== me && author !== them) continue
		if (!/^\d+$/.test(String(m.id)) || !COUNTED.has(m.type ?? 0)) continue
		if (m.state != null && m.state !== 'SENT') continue
		out.push({ id: String(m.id), me: author === me })
	}
	return out
}

/** What Discord has loaded for the chat, if that includes the newest message. */
function loadedMessages(channelId: string): any[] | undefined {
	try {
		const list = S().MessageStore?.getMessages?.(channelId)
		if (!list || list.ready === false || list.hasMoreAfter) return undefined
		const all = list.toArray?.() ?? list._array
		return Array.isArray(all) && all.length ? all : undefined
	} catch {
		return undefined
	}
}

const busy = new Map<string, Promise<boolean>>()

async function run(
	channelId: string,
	me: string,
	them: string,
	hours: number,
): Promise<boolean> {
	await loaded
	let rec: Rec | undefined = recs[channelId]
	if (rec?.hours !== hours) rec = undefined
	let next: Rec | undefined

	if (rec) {
		const have = loadedMessages(channelId)
		// Loaded messages are enough when they reach back to the last one counted.
		if (have?.some(m => /^\d+$/.test(m.id) && cmp(m.id, rec!.last) <= 0))
			next = count(rec, toMsgs(have, me, them), hours)
		else {
			let at = rec.last
			let caughtUp = false
			next = rec
			for (let i = 0; i < MAX_PAGES && !caughtUp; i++) {
				if (i) await wait(400)
				const raw = await page(channelId, `&after=${at}`)
				next = count(next, toMsgs(raw, me, them), hours)
				for (const m of raw) if (cmp(m.id, at) > 0) at = m.id
				caughtUp = raw.length < PAGE
			}
			if (!caughtUp) next = undefined
		}
	}
	if (!next) {
		const all: Msg[] = []
		let before = ''
		for (let i = 0; i < MAX_PAGES; i++) {
			if (i) await wait(400)
			const raw = await page(channelId, before && `&before=${before}`)
			all.push(...toMsgs(raw, me, them))
			for (const m of raw) if (!before || cmp(m.id, before) < 0) before = m.id
			const start = raw.length < PAGE
			next = count(undefined, all, hours, start)
			if (start || next.starts.length >= ENOUGH) break
		}
	}
	if (!next || !file) return false
	const old = recs[channelId]
	if (!old || old.last !== next.last || old.hours !== next.hours) {
		recs[channelId] = next
		try {
			file.set({ recs }, true)?.catch?.(() => {})
		} catch {}
	}
	return true
}

/** Brings the chat's count up to date. False when that failed (the chat then stays open). */
export function sync(
	channelId: string,
	them: string,
	hours: number,
): Promise<boolean> {
	const me = S().UserStore?.getCurrentUser?.()?.id
	if (!me) return Promise.resolve(false)
	const before = busy.get(channelId) ?? Promise.resolve(true)
	const job = before
		.catch(() => false)
		.then(() => run(channelId, me, them, hours))
		.catch(() => false)
	busy.set(channelId, job)
	void job.then(() => {
		if (busy.get(channelId) === job) busy.delete(channelId)
	})
	return job
}

/** The newest message Discord has loaded, to notice new ones cheaply. */
export function newestId(channelId: string): string {
	const all = loadedMessages(channelId)
	const m = all?.[all.length - 1]
	return m ? `${m.id}:${m.state ?? ''}` : ''
}
