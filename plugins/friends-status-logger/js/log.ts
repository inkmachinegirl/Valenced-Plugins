import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getJsonStorage } from '@valenced/json-storage'
import { pluginStorageDirFor } from '@valenced/plugins/constants'

/**
 * Watches PRESENCE_UPDATES (seen before Discord's stores apply them, so the previous state can
 * still be read) and logs what changed for friends: status, custom status, activities.
 *
 * Each friend's last state is kept here, so the same update arriving once per shared server is
 * logged once. Going offline clears activities silently and keeps the custom status, so coming
 * back only logs what really changed.
 */

export type Kind = 'status' | 'custom' | 'activity'
export interface Entry {
	/** Time (ms). */
	t: number
	/** User id. */
	u: string
	/** Name at the time. */
	n: string
	k: Kind
	/** What happened. */
	x: string
}

export interface Settings {
	status: boolean
	custom: boolean
	activity: boolean
	/** Every Spotify song, not only starting/stopping Spotify. */
	songs: boolean
	devices: boolean
	notify: boolean
	/** Log only the friends in [chosen], not everyone. */
	onlyChosen: boolean
	/** User ids. */
	chosen: string[]
}
export const DEFAULTS: Settings = {
	status: true,
	custom: true,
	activity: true,
	songs: false,
	devices: true,
	notify: false,
	onlyChosen: false,
	chosen: [],
}

const MAX = 3000
const SAVE_DELAY = 3000
const S = () => Stores as any

interface Activity {
	type?: number
	name?: string
	state?: string
	details?: string
	emoji?: { name?: string } | null
}
interface State {
	status: string
	custom: string
	/** Activity key → description. */
	acts: Map<string, string>
}

const STATUS: Record<string, string> = {
	online: 'Online',
	idle: 'Idle',
	dnd: 'Do Not Disturb',
	offline: 'Offline',
	invisible: 'Offline',
	streaming: 'Streaming',
}
const VERB: Record<number, string> = {
	0: 'playing',
	1: 'streaming',
	2: 'listening to',
	3: 'watching',
	5: 'competing in',
}

let entries: Entry[] = []
const known = new Map<string, State>()
const listeners = new Set<() => void>()
let file: any
let saveTimer: ReturnType<typeof setTimeout> | undefined
let read: () => Settings = () => DEFAULTS
let notify: (e: Entry) => void = () => {}

export const getEntries = () => entries
export function subscribe(fn: () => void) {
	listeners.add(fn)
	return () => void listeners.delete(fn)
}
const changed = () => {
	for (const fn of listeners)
		try {
			fn()
		} catch {}
}

function save() {
	saveTimer = undefined
	try {
		file?.set?.({ entries }, true)?.catch?.(() => {})
	} catch {}
}
function scheduleSave() {
	if (saveTimer) clearTimeout(saveTimer)
	saveTimer = setTimeout(save, SAVE_DELAY)
}

export function clearLog() {
	entries = []
	save()
	changed()
}

export function nameOf(id: string): string {
	try {
		const nick = S().RelationshipStore?.getNickname?.(id)
		if (nick) return nick
		const u = S().UserStore?.getUser?.(id)
		return u?.globalName || u?.global_name || u?.username || id
	} catch {
		return id
	}
}

/** Your friends, by name. */
export function friends(): Array<{ id: string; name: string; search: string }> {
	try {
		const ids: string[] = S().RelationshipStore?.getFriendIDs?.() ?? []
		return [...ids]
			.map(id => {
				const name = nameOf(id)
				const username = S().UserStore?.getUser?.(id)?.username ?? ''
				return { id, name, search: `${name} ${username} ${id}`.toLowerCase() }
			})
			.sort((a, b) => a.name.localeCompare(b.name))
	} catch {
		return []
	}
}

const norm = (s: unknown) => (s === 'invisible' ? 'offline' : typeof s === 'string' ? s : 'offline')

function customOf(acts: Activity[]): string {
	const c = acts.find(a => a?.type === 4)
	if (!c) return ''
	return [c.emoji?.name, c.state].filter(Boolean).join(' ').trim()
}

function actsOf(acts: Activity[], songs: boolean): Map<string, string> {
	const out = new Map<string, string>()
	for (const a of acts) {
		if (!a || a.type === 4 || !a.name) continue
		const spotify = a.type === 2 && a.name === 'Spotify'
		const song = spotify && a.details ? `${a.details}${a.state ? ` by ${a.state}` : ''}` : ''
		const key = `${a.type}:${a.name}${spotify && songs ? `:${song}` : ''}`
		const extra = spotify ? song : a.details || a.state || ''
		out.set(key, `${VERB[a.type ?? 0] ?? 'playing'} ${a.name}${extra ? `: ${extra}` : ''}`)
	}
	return out
}

function fromStores(id: string, songs: boolean): State {
	const P = S().PresenceStore
	let acts: Activity[] = []
	try {
		acts = P?.getActivities?.(id) ?? []
	} catch {}
	let status = 'offline'
	try {
		status = norm(P?.getStatus?.(id))
	} catch {}
	return { status, custom: customOf(acts), acts: actsOf(acts, songs) }
}

function device(clientStatus: unknown): string {
	if (!clientStatus || typeof clientStatus !== 'object') return ''
	const on = Object.entries(clientStatus as Record<string, string>)
		.filter(([, v]) => v && v !== 'offline')
		.map(([k]) => (k === 'desktop' ? 'PC' : k === 'web' ? 'browser' : k))
	return on.length ? ` (on ${on.join(' and ')})` : ''
}

function add(u: string, k: Kind, x: string) {
	const e: Entry = { t: Date.now(), u, n: nameOf(u), k, x }
	entries.push(e)
	if (entries.length > MAX) entries.splice(0, entries.length - MAX)
	scheduleSave()
	try {
		if (read().notify) notify(e)
	} catch {}
}



/** Compares one presence update with what was known and logs the differences. */
export function handleUpdate(update: any): boolean {
	const id: string | undefined = update?.user?.id ?? update?.userId
	if (!id || typeof update?.status !== 'string') return false
	try {
		if (!S().RelationshipStore?.isFriend?.(id)) return false
	} catch {
		return false
	}
	const s = read()
	if (s.onlyChosen && !s.chosen.includes(id)) {
		// Not kept up to date while skipped, so choosing them later starts from what Discord knows.
		known.delete(id)
		return false
	}
	const prev = known.get(id) ?? fromStores(id, s.songs)
	const acts: Activity[] = Array.isArray(update.activities) ? update.activities : []
	const status = norm(update.status)
	const before = entries.length

	if (s.status && status !== prev.status)
		add(id, 'status', `${STATUS[prev.status] ?? prev.status} → ${STATUS[status] ?? status}${s.devices && status !== 'offline' ? device(update.clientStatus) : ''}`)

	let next: State
	if (status === 'offline') {
		// Activities end silently; the custom status is kept for when they come back.
		next = { status, custom: prev.custom, acts: new Map() }
	} else {
		next = { status, custom: customOf(acts), acts: actsOf(acts, s.songs) }
		if (s.custom && next.custom !== prev.custom)
			add(
				id,
				'custom',
				next.custom
					? prev.custom
						? `Custom status: “${next.custom}” (was “${prev.custom}”)`
						: `Custom status: “${next.custom}”`
					: `Cleared custom status “${prev.custom}”`,
			)
		if (s.activity) {
			for (const [key, text] of next.acts) if (!prev.acts.has(key)) add(id, 'activity', `Started ${text}`)
			for (const [key, text] of prev.acts)
				if (!next.acts.has(key)) add(id, 'activity', `Stopped ${text.replace(/: .*$/, '')}`)
		}
	}
	known.set(id, next)
	if (entries.length !== before) changed()
	return entries.length !== before
}

export async function startLog(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	pluginId: string,
	settings: () => Settings,
	onNotify: (e: Entry) => void,
) {
	read = settings
	notify = onNotify
	file = getJsonStorage<{ entries: Entry[] }>(`${pluginStorageDirFor(pluginId)}/log.json`)
	cleanup(
		onFluxEventDispatched<{ updates?: unknown[] }>('PRESENCE_UPDATES', payload => {
			for (const u of payload?.updates ?? [])
				try {
					handleUpdate(u)
				} catch {}
			return payload
		}),
		() => {
			if (saveTimer) {
				clearTimeout(saveTimer)
				save()
			}
			known.clear()
			listeners.clear()
			entries = []
			file = undefined
		},
	)
	try {
		const saved = await file.get()
		const old: Entry[] = Array.isArray(saved?.entries) ? saved.entries : []
		// Entries logged while the file loaded go after the saved ones.
		entries = [...old, ...entries].slice(-MAX)
		changed()
	} catch {}
}

/** "Today 20:31", "Yesterday 08:12", "Mon 14:00", "25 Nov 14:00". */
export function when(t: number): string {
	const d = new Date(t)
	const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
	const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86400000)
	if (days <= 0) return `Today ${time}`
	if (days === 1) return `Yesterday ${time}`
	if (days < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
	return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}


