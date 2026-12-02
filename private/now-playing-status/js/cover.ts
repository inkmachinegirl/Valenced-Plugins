import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { lookupModule } from '@valenced/modules/finders'
import { withDependencies, withProps } from '@valenced/modules/finders/filters'

/**
 * Covers for the status. Discord only shows images it has proxied, so a cover link is turned
 * into an `mp:external/…` id with Discord's own helper (utils/ApplicationAssetUtils.tsx), which
 * sends the request with Discord's own login; this plugin never touches it.
 *
 * Finding the helper is from bleelblep's Multi Scrobbler (js/lib/modules.ts, GPL-3.0): Discord
 * only loads it for app embeds, so when it isn't loaded it's found by its dependency list.
 */

const PATH = 'utils/ApplicationAssetUtils.tsx'
let helper: any
let triedLoading = false

const withFetch = (mod: any): any =>
	typeof mod?.fetchAssetIds === 'function'
		? mod
		: typeof mod?.default?.fetchAssetIds === 'function'
			? mod.default
			: undefined

function assetHelper(): any {
	if (helper) return helper
	try {
		helper = withFetch(((lookupModuleWithImportedPath as any)(PATH) ?? [])[0])
	} catch {}
	if (!helper)
		try {
			helper = withFetch(((lookupModule as any)((withProps as any)('getAssetIds', 'fetchAssetIds'), { returnNamespace: true }) ?? [])[0])
		} catch {}
	if (!helper && !triedLoading) {
		triedLoading = true
		try {
			const { relative } = withDependencies as any
			const filter = (withProps as any)('fetchAssetIds', 'getAssetIds').and(
				(withDependencies as any)([32, 5, relative(1), null, 38, 3, null, null, null, 2]),
			)
			helper = withFetch(((lookupModule as any)(filter, { returnNamespace: true }) ?? [])[0])
		} catch {}
	}
	return helper
}

const LIMIT = 128
const ids = new Map<string, string>()
const refused = new Map<string, number>()
const RETRY_REFUSED_MS = 5 * 60_000

/** The Discord image id for an https cover link, or undefined. */
export async function discordImage(appId: string, url: string): Promise<{ id?: string; error?: string }> {
	if (!url.startsWith('https://')) return { error: 'cover is not a web link' }
	const known = ids.get(url)
	if (known) return { id: known }
	if (Date.now() - (refused.get(url) ?? -Infinity) < RETRY_REFUSED_MS) return { error: 'Discord refused this image a moment ago' }
	const h = assetHelper()
	if (typeof h?.fetchAssetIds !== 'function') return { error: "Discord's image helper wasn't found" }
	try {
		const [id] = (await h.fetchAssetIds(appId, [url])) ?? []
		if (!id) return { error: 'Discord returned no image' }
		if (ids.size >= LIMIT) ids.clear()
		ids.set(url, id)
		return { id }
	} catch (e: any) {
		if (refused.size >= LIMIT) refused.clear()
		refused.set(url, Date.now())
		return { error: `Discord refused the cover${e?.status ? ` (HTTP ${e.status})` : ''}` }
	}
}

/** A search site that couldn't be reached or refused (not "nothing found"): try again later. */
class Unreachable extends Error {}

async function getJson(url: string, init?: any): Promise<any> {
	const r = await fetch(url, init)
	if (!r.ok) throw new Unreachable(`HTTP ${r.status}`)
	return r.json()
}

const enc = encodeURIComponent
const norm = (s: string) =>
	String(s ?? '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
/** Loosely the same name: one contains the other ("Kai Wachi" / "Kai Wachi & Fytch"). */
const same = (a: string, b: string) => {
	const x = norm(a).replace(/ /g, '')
	const y = norm(b).replace(/ /g, '')
	return !!x && !!y && (x.includes(y) || y.includes(x))
}

/** The song without "(Official Video)", "[Lyrics]", "| Channel" and the like. */
export function cleanSong(title: string): string {
	return title
		.replace(/\s*[([][^)\]]*(?:feat|ft\.|remaster|version|edit|mix|official|video|lyric|audio|visuali[sz]er|\bhd\b|\b4k\b|\bmv\b|explicit|clean)[^)\]]*[)\]]/gi, '')
		.replace(/\s+(?:feat\.?|ft\.?)\s.*$/i, '')
		.replace(/\s*[|｜].*$/, '')
		.trim()
}

/** The first artist, without YouTube's " - Topic" / "VEVO" channel suffixes. */
export function leadArtist(artist: string): string {
	const a = artist.replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, '').trim()
	return a.split(/\s*(?:•|·|;|\/|,|&|\+|\bfeat\.?|\bft\.?|\bx\b|\bvs\.?|\band\b)\s*/i)[0]?.trim() || a
}

async function itunes(artist: string, song: string): Promise<string> {
	const d = await getJson(`https://itunes.apple.com/search?media=music&limit=10&entity=song&term=${enc(`${artist} ${song}`)}`)
	const list: any[] = d?.results ?? []
	const hit =
		list.find(x => same(x?.artistName, artist) && same(x?.trackName, song)) ?? list.find(x => same(x?.artistName, artist))
	return String(hit?.artworkUrl100 ?? '').replace(/\/\d+x\d+bb\./, '/600x600bb.')
}

async function deezer(artist: string, song: string): Promise<string> {
	const d = await getJson(`https://api.deezer.com/search?limit=10&q=${enc(`${artist} ${song}`)}`)
	if (d?.error) throw new Unreachable(String(d.error?.message ?? 'error'))
	const list: any[] = d?.data ?? []
	const hit =
		list.find(x => same(x?.artist?.name, artist) && same(x?.title, song)) ?? list.find(x => same(x?.artist?.name, artist))
	return String(hit?.album?.cover_xl ?? hit?.album?.cover_big ?? '')
}

/** The thumbnail of the first YouTube video for the search (YouTube's own web search, no key). */
async function youtube(query: string): Promise<string> {
	const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en' } },
			query,
			params: 'EgIQAQ%3D%3D', // videos only
		}),
	})
	if (!r.ok) throw new Unreachable(`HTTP ${r.status}`)
	const id = /"videoRenderer":\{"videoId":"([\w-]{11})"/.exec(await r.text())?.[1]
	return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : ''
}

export interface Found {
	url: string
	/** Where it came from (iTunes, Deezer, YouTube). */
	from: string
	/** Sites that couldn't be reached: the search is tried again later. */
	unreachable: string[]
}

const found = new Map<string, Found>()

/**
 * A cover for a song whose player gives none: iTunes, then Deezer (by "Artist - Song" from a
 * video title, then by the player's artist), then the thumbnail of the YouTube video, which
 * nearly every song has. Only complete searches are remembered.
 */
export async function findCover(title: string, artist: string): Promise<Found> {
	const key = `${artist}|${title}`
	const known = found.get(key)
	if (known) return known
	const pairs: [string, string][] = []
	const split = splitTitle(title)
	if (split) pairs.push([leadArtist(split.artist), cleanSong(split.song)])
	if (artist.trim()) pairs.push([leadArtist(artist), cleanSong(title)])
	const unreachable: string[] = []
	const attempt = async (name: string, run: () => Promise<string>) => {
		if (unreachable.includes(name)) return ''
		try {
			return await run()
		} catch {
			unreachable.push(name)
			return ''
		}
	}
	let result: Found | undefined
	for (const [name, site] of [['iTunes', itunes], ['Deezer', deezer]] as const) {
		for (const [a, song] of pairs) {
			if (!a || !song) continue
			const url = await attempt(name, () => site(a, song))
			if (url) {
				result = { url, from: name, unreachable }
				break
			}
		}
		if (result) break
	}
	if (!result) {
		const query = [cleanSong(title), artist.replace(/\s*-\s*topic$/i, '')].filter(Boolean).join(' ')
		const url = query ? await attempt('YouTube', () => youtube(query)) : ''
		result = { url, from: url ? 'YouTube' : '', unreachable }
	}
	if (!unreachable.length || result.url) {
		if (found.size >= LIMIT) found.clear()
		found.set(key, result)
	}
	return result
}

/**
 * "Artist - Song" from a video title ("ATB & Armin van Buuren - Vice Versa (Official Video)"),
 * where the player's artist is only the uploader. Undefined when the title isn't like that.
 */
export function splitTitle(title: string): { artist: string; song: string } | undefined {
	const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title.trim())
	if (!m) return undefined
	return { artist: m[1].trim(), song: m[2].trim() }
}

/** Sites whose logo stands for an app (package or name), most specific first. */
const SITES: [RegExp, string][] = [
	[/youtube.*music|apps\.youtube\.music|\bytmusic/i, 'music.youtube.com'],
	[/youtube|revanced|morphe|newpipe|vanced|libretube|grayjay/i, 'youtube.com'],
	[/spotify/i, 'open.spotify.com'],
	[/soundcloud/i, 'soundcloud.com'],
	[/deezer/i, 'deezer.com'],
	[/apple.*music|com\.apple\.android\.music/i, 'music.apple.com'],
	[/tidal/i, 'tidal.com'],
	[/amazon.*music|amazonmp3/i, 'music.amazon.com'],
	[/pandora/i, 'pandora.com'],
	[/audiomack/i, 'audiomack.com'],
	[/bandcamp/i, 'bandcamp.com'],
	[/netflix/i, 'netflix.com'],
	[/twitch/i, 'twitch.tv'],
	[/tiktok|musically/i, 'tiktok.com'],
	[/crunchyroll/i, 'crunchyroll.com'],
	[/vlc|videolan/i, 'videolan.org'],
	[/poweramp|maxmpz/i, 'powerampapp.com'],
]

/** Apps with their own logo, kept in this repo (logos/), checked before SITES. */
const RAW = 'https://raw.githubusercontent.com/inkmachinegirl/Valenced-Plugins/main/private/now-playing-status/logos/'
const OWN: [RegExp, string][] = [[/morphe/i, `${RAW}morphe.png`]]

/** A logo link for the app (its own logo, else Google's public site-icon service), or '' for apps it doesn't know. */
export function appLogo(pkg: string, app: string): string {
	const both = `${pkg} ${app}`
	const own = OWN.find(([re]) => re.test(both))?.[1]
	if (own) return own
	const site = SITES.find(([re]) => re.test(both))?.[1]
	return site ? `https://www.google.com/s2/favicons?domain=${site}&sz=256` : ''
}
