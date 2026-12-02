import { Dispatcher } from '@valenced/discord/common/flux'
import { Stores } from '@valenced/discord/flux'
import { callNativeMethod } from '@valenced/modules/native'
import { appLogo, discordImage, findCover, rememberedImages, rememberImages } from './cover'

/**
 * Now Playing Status's engine: reads what the phone plays (this plugin's native half, or Media
 * Controls' if that's the one running, both fed by
 * the Media Bridge app) and sets it as your activity with Discord's own LOCAL_ACTIVITY_UPDATE,
 * the event games and RPC apps use. Discord then sends it in your presence like any activity.
 *
 * Discord only includes such an activity when it has an application ID (LocalActivityStore,
 * updateActivities), so it carries one: Multi Scrobbler's by default, or yours from the settings.
 */

export type Kind = 'auto' | 'listening' | 'watching' | 'playing'
export type Line = 'song' | 'artist' | 'app'
/** The big picture: the song's cover (app logo as the badge) or the app's icon. */
export type Picture = 'cover' | 'app'

export interface Settings {
	on: boolean
	kind: Kind
	/** What the short status line (member list, DMs) shows. */
	line: Line
	/** Keep the status while paused (marked Paused), instead of clearing it. */
	showPaused: boolean
	progress: boolean
	cover: boolean
	picture: Picture
	/** Discord image ids already known (link -> id), so they aren't asked for again. */
	images: Record<string, string>
	/** Apps switched off (package names). */
	off: string[]
	/** Every app seen playing: package -> name. */
	seen: Record<string, string>
	/** Your own Discord application ID; empty for the default. */
	appId: string
}

export const DEFAULTS: Settings = {
	on: true,
	kind: 'auto',
	line: 'song',
	showPaused: false,
	progress: true,
	cover: true,
	picture: 'cover',
	images: {},
	off: [],
	seen: {},
	appId: '',
}

/** Multi Scrobbler's Discord application (kmmiio99o), as that plugin uses. */
export const DEFAULT_APP_ID = '1090155131007406132'
const SOCKET = 'NowPlayingStatus@Valenced'
const PID = 23130
const POLL_MS = 2000
/** Discord limits presence updates; never send more often than this. */
const MIN_SEND_MS = 4000

const ACTIVITY_TYPE = { playing: 0, listening: 2, watching: 3 } as const
const STATUS_DISPLAY = { app: 0, artist: 1, song: 2 } as const
const VIDEO_APPS = /youtube(?!.*music)|netflix|twitch|crunchyroll|primevideo|amazon\.avod|disney|hbo|max\.|vlc|mxtech|plex|jellyfin|hulu|tiktok|instagram/i

export interface Media {
	app: string
	pkg: string
	title: string
	artist: string
	album: string
	playing: boolean
	position: number
	duration: number
	artUrl: string
}

export type Phase =
	| 'off'
	| 'no-native'
	| 'no-bridge'
	| 'no-access'
	| 'nothing-playing'
	| 'app-off'
	| 'paused-hidden'
	| 'showing'

export interface LogEntry {
	t: number
	text: string
	bad?: boolean
}

export interface Monitor {
	phase: Phase
	detail: string
	media: Media | null
	/** What was last sent to Discord (null: cleared). */
	sent: any
	sentAt: number
	coverNote: string
	log: LogEntry[]
	error: string
}

let monitor: Monitor = {
	phase: 'off',
	detail: '',
	media: null,
	sent: null,
	sentAt: 0,
	coverNote: '',
	log: [],
	error: '',
}
const listeners = new Set<() => void>()
export const getMonitor = () => monitor
export function subscribe(fn: () => void) {
	listeners.add(fn)
	return () => void listeners.delete(fn)
}
function update(patch: Partial<Monitor>) {
	monitor = { ...monitor, ...patch }
	for (const l of listeners) l()
}
export function log(text: string, bad = false) {
	update({ log: [{ t: Date.now(), text, bad }, ...monitor.log].slice(0, 40) })
}

let read: () => Settings = () => DEFAULTS
let save: (s: Settings) => void = () => {}

const call = callNativeMethod as unknown as (method: string, args: unknown[]) => Promise<any>

const HELLO_EVERY_MS = 10_000
let helloAt = 0

/**
 * The phone's media state: from this plugin's own native half, or from Media Controls' when this
 * one isn't loaded (installed without restarting Discord) or hasn't heard Media Bridge yet.
 * Throws when neither native half is running.
 */
async function readState(): Promise<{ raw: any; via: 'own' | 'media-controls' }> {
	let own: any
	try {
		own = await call('nowPlayingStatus.state', [])
	} catch {}
	if (own?.heard) return { raw: own, via: 'own' }
	if (own && Date.now() - helloAt > HELLO_EVERY_MS) {
		helloAt = Date.now()
		call('nowPlayingStatus.hello', []).catch(() => {})
	}
	try {
		const theirs = await call('mediaControls.state', [])
		if (theirs?.heard || !own) return { raw: theirs, via: 'media-controls' }
	} catch (e) {
		if (!own) throw e
	}
	return { raw: own, via: 'own' }
}

export function kindFor(s: Settings, m: Media): Exclude<Kind, 'auto'> {
	if (s.kind !== 'auto') return s.kind
	return VIDEO_APPS.test(m.pkg) || VIDEO_APPS.test(m.app) ? 'watching' : 'listening'
}

/** The activity for [m], without the cover. */
export function buildActivity(s: Settings, m: Media, now = Date.now()): any {
	const kind = kindFor(s, m)
	// Discord handles a Listening activity named "Spotify" as its own Spotify integration (which
	// needs Spotify linked and playing on a computer) and drops it otherwise, so never use exactly
	// that name.
	const label = (m.app || m.pkg || 'Music').trim()
	// A word joiner after it: looks the same, but isn't taken for Discord's own Spotify.
	const appName = /^spotify$/i.test(label) ? `${label}\u2060` : label
	const activity: any = {
		name: appName,
		type: ACTIVITY_TYPE[kind],
		details: fit(m.title),
		application_id: s.appId.trim() || DEFAULT_APP_ID,
		flags: 0,
		status_display_type: STATUS_DISPLAY[s.line],
	}
	const by = m.artist.trim()
	if (!m.playing) activity.state = fit(by ? `Paused · ${by}` : 'Paused')
	else if (by) activity.state = fit(by)
	if (s.line === 'artist' && !by) activity.status_display_type = STATUS_DISPLAY.song
	if (s.progress && m.playing && m.position >= 0) {
		const start = now - m.position
		activity.timestamps = m.duration > 0 ? { start, end: start + m.duration } : { start }
	}
	return activity
}

/** Discord wants 2 to 128 characters; a one-letter title gets an invisible second one. */
function fit(text: string): string {
	const t = text.trim()
	const chars = [...t]
	if (chars.length > 128) return `${chars.slice(0, 127).join('')}…`
	return chars.length < 2 ? `${t}\u200b` : t
}

function toMedia(s: any): Media | null {
	if (!s?.active || !s?.title) return null
	return {
		app: String(s.app ?? ''),
		pkg: String(s.package ?? ''),
		title: String(s.title ?? ''),
		artist: String(s.artist ?? ''),
		album: String(s.album ?? ''),
		playing: !!s.playing,
		// Already moved forward to now by the native side.
		position: Number(s.position ?? 0),
		duration: Number(s.duration ?? 0),
		artUrl: String(s.artUrl ?? ''),
	}
}

function dispatch(activity: any) {
	try {
		;(Dispatcher as any).dispatch({ type: 'LOCAL_ACTIVITY_UPDATE', activity, pid: PID, socketId: SOCKET })
	} catch (e: any) {
		update({ error: `Couldn't set the activity: ${e?.message ?? e}` })
	}
}

let lastKey = ''
let lastSent = 0
let pending: ReturnType<typeof setTimeout> | undefined
let coverFor = ''
let coverId: string | undefined
let logoId: string | undefined
/** When a cover search hit an unreachable site: search again at this time (0: don't). */
let retryAt = 0
const RETRY_MS = 30_000

/** Without timestamps, and the start rounded, so normal progress doesn't count as a change. */
function keyOf(a: any): string {
	if (!a) return 'none'
	const { timestamps, ...rest } = a
	return JSON.stringify([rest, timestamps ? Math.round(timestamps.start / 3000) : 0, timestamps?.end ? 1 : 0])
}

function send(activity: any, reason: string) {
	const key = keyOf(activity)
	if (key === lastKey) return
	const wait = lastSent + MIN_SEND_MS - Date.now()
	clearTimeout(pending)
	if (wait > 0) {
		pending = setTimeout(() => send(activity, reason), wait)
		return
	}
	lastKey = key
	lastSent = Date.now()
	dispatch(activity)
	update({ sent: activity, sentAt: lastSent })
	log(activity ? `Sent: ${activity.details}${activity.state ? ` · ${activity.state}` : ''} (${reason})` : `Cleared (${reason})`)
}

export function clear(reason: string) {
	send(null, reason)
}

async function withCover(s: Settings, m: Media, activity: any) {
	if (!s.cover) return activity
	const want = `${m.pkg}|${m.title}|${m.artist}|${m.album}|${m.artUrl}`
	if (want !== coverFor || (retryAt && Date.now() >= retryAt)) {
		coverFor = want
		coverId = undefined
		logoId = undefined
		retryAt = 0
		let url = m.artUrl.startsWith('https://') ? m.artUrl : ''
		let from = 'the player'
		let unreachable: string[] = []
		if (!url) {
			const f = await findCover(m.title, m.artist)
			url = f.url
			from = f.from
			unreachable = f.unreachable
			if (unreachable.length) log(`Cover search: couldn't reach ${unreachable.join(', ')}`, !url)
			if (!url && unreachable.length) retryAt = Date.now() + RETRY_MS
		}
		const logo = appLogo(m.pkg, m.app)
		// The picture shown big first, as Discord image requests are limited.
		const wanted: ['cover' | 'logo', string][] = (
			s.picture === 'app' ? [['logo', logo], ['cover', url]] : [['cover', url], ['logo', logo]]
		).filter(([, link]) => !!link) as any
		let waitUntil = 0
		const notes: Record<string, string> = {}
		for (const [what, link] of wanted) {
			const r = await discordImage(activity.application_id, link)
			if (r.id) {
				if (what === 'cover') coverId = r.id
				else logoId = r.id
			} else if (r.waitUntil) {
				waitUntil = waitUntil ? Math.min(waitUntil, r.waitUntil) : r.waitUntil
				notes[what] = `in ${Math.max(1, Math.round((r.waitUntil - Date.now()) / 60_000))} min`
			} else if (r.error) {
				notes[what] = r.error
				log(`${what === 'cover' ? 'Cover' : 'App logo'}: ${r.error}`, true)
			}
		}
		if (waitUntil) {
			retryAt = retryAt ? Math.min(retryAt, waitUntil) : waitUntil
			save({ ...read(), images: rememberedImages() })
		} else if (coverId || logoId) save({ ...read(), images: rememberedImages() })
		const cover = coverId
			? `Cover from ${from}`
			: url && notes.cover?.startsWith('in ')
				? `Cover from ${from} ${notes.cover} (Discord image requests are limited)`
				: url
					? `Cover from ${from}: ${notes.cover ?? 'not shown'}`
					: retryAt
						? 'No cover yet: searching again in 30 s'
						: 'No cover found anywhere'
		const badge = logoId
			? 'app logo ready'
			: logo
				? notes.logo?.startsWith('in ')
					? `app logo ${notes.logo}`
					: "Discord didn't take the app logo"
				: 'no logo known for this app'
		update({ coverNote: `${cover} · ${badge}` })
		if (coverFor !== want) return activity
	}
	const appText = (m.app || m.pkg).slice(0, 128)
	if (s.picture === 'app' && logoId) {
		// App icon big, the song's cover as the badge.
		activity.assets = { large_image: logoId, large_text: fit(appText) }
		if (coverId) Object.assign(activity.assets, { small_image: coverId, small_text: fit(m.album || m.title) })
	} else if (coverId) {
		activity.assets = { large_image: coverId }
		if (m.album) activity.assets.large_text = fit(m.album)
		if (logoId) Object.assign(activity.assets, { small_image: logoId, small_text: fit(appText) })
	} else if (logoId) activity.assets = { large_image: logoId, large_text: fit(appText) }
	return activity
}

async function tick() {
	const s = read()
	if (!s.on) {
		if (monitor.phase !== 'off') clear('turned off')
		return update({ phase: 'off', detail: 'Turned off' })
	}
	let raw: any
	try {
		;({ raw } = await readState())
	} catch {
		if (monitor.sent) clear('native part stopped')
		return update({
			phase: 'no-native',
			detail:
				"This plugin's native part isn't running yet. Fully close Discord and open it again (native parts only load when Discord starts).",
			media: null,
		})
	}
	if (!raw?.heard) {
		if (monitor.sent) clear('Media Bridge stopped')
		return update({
			phase: 'no-bridge',
			detail: "Media Bridge hasn't answered. Install the Media Bridge app, open it once and allow notification access.",
			media: null,
		})
	}
	if (raw.access === false) {
		if (monitor.sent) clear('no notification access')
		return update({ phase: 'no-access', detail: 'Media Bridge needs notification access (open it and allow).', media: null })
	}
	const m = toMedia(raw)
	update({ media: m, error: '' })
	if (!m) {
		if (monitor.phase !== 'nothing-playing') clear('nothing playing')
		return update({ phase: 'nothing-playing', detail: 'Nothing is playing' })
	}
	if (m.pkg && s.seen[m.pkg] !== (m.app || m.pkg)) save({ ...s, seen: { ...s.seen, [m.pkg]: m.app || m.pkg } })
	if (m.pkg && s.off.includes(m.pkg)) {
		if (monitor.phase !== 'app-off') clear(`${m.app || m.pkg} is switched off`)
		return update({ phase: 'app-off', detail: `${m.app || m.pkg} is switched off in the apps list` })
	}
	if (!m.playing && !s.showPaused) {
		if (monitor.phase !== 'paused-hidden') clear('paused')
		return update({ phase: 'paused-hidden', detail: 'Paused: hidden until it plays again' })
	}
	const activity = await withCover(s, m, buildActivity(s, m))
	update({ phase: 'showing', detail: m.playing ? 'Showing' : 'Showing (paused)' })
	send(activity, m.playing ? 'playing' : 'paused')
}

/** How Discord sees your activities right now (what it sends to everyone). */
export function discordView(): { accepted: boolean; ours: any; others: any[] } {
	const get = (store: string): any[] => {
		try {
			return (Stores as any)[store]?.getActivities?.() ?? []
		} catch {
			return []
		}
	}
	const sent = monitor.sent
	const mine = (a: any) => !!sent && a?.application_id === sent.application_id && a?.details === sent.details
	// Step 1: Discord's activity list took it. Step 2: it passed the filter into your presence.
	const accepted = get('LocalActivityStore').some(mine)
	const list = get('SelfPresenceStore')
	const ours = list.find(mine)
	return { accepted, ours, others: list.filter(a => a !== ours && a?.type !== 4) }
}

let timer: ReturnType<typeof setInterval> | undefined
let busy = false

/** Re-reads now (after a setting changes). */
export function refresh() {
	lastKey = lastKey === 'none' ? 'none' : `${lastKey}*`
	void run()
}

async function run() {
	if (busy) return
	busy = true
	try {
		await tick()
	} catch (e: any) {
		update({ error: e?.message ?? String(e) })
	} finally {
		busy = false
	}
}

export function start(getSettings: () => Settings, setSettings: (s: Settings) => void) {
	read = getSettings
	save = setSettings
	rememberImages(getSettings().images)
	log('Started')
	void run()
	timer = setInterval(run, POLL_MS)
	return () => {
		clearInterval(timer)
		clearTimeout(pending)
		dispatch(null)
		lastKey = ''
		update({ phase: 'off', sent: null })
	}
}
