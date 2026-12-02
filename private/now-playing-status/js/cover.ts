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
const refused = new Set<string>()

/** The Discord image id for an https cover link, or undefined. */
export async function discordImage(appId: string, url: string): Promise<{ id?: string; error?: string }> {
	if (!url.startsWith('https://')) return { error: 'cover is not a web link' }
	const known = ids.get(url)
	if (known) return { id: known }
	if (refused.has(url)) return { error: 'Discord refused this cover earlier' }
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
		refused.add(url)
		return { error: `Discord refused the cover${e?.status ? ` (HTTP ${e.status})` : ''}` }
	}
}

const found = new Map<string, string>()

/** A cover link from the iTunes search, for players that don't give one ('' when none). */
export async function lookUpCover(artist: string, title: string, album: string): Promise<string> {
	const lead = artist.split(/\s*(?:•|·|;|\/|,|&|\bfeat\.?|\bft\.?|\bx\b)\s*/i)[0]?.trim() || artist
	const song = title
		.replace(/\s*[([][^)\]]*(?:feat|ft\.|remaster|version|edit|mix|official|video|lyric|audio|visuali[sz]er|\bhd\b|\b4k\b|\bmv\b)[^)\]]*[)\]]/gi, '')
		.trim()
	const term = `${lead} ${album || song}`.trim()
	if (!lead || !term) return ''
	if (found.has(term)) return found.get(term)!
	let url = ''
	try {
		const entity = album ? 'album' : 'song'
		const r = await fetch(`https://itunes.apple.com/search?media=music&limit=5&entity=${entity}&term=${encodeURIComponent(term)}`)
		if (r.ok) {
			const data = await r.json()
			const want = lead.toLowerCase()
			const hit =
				(data?.results ?? []).find((x: any) => String(x?.artistName ?? '').toLowerCase().includes(want)) ??
				(data?.results ?? [])[0]
			url = String(hit?.artworkUrl100 ?? '').replace(/\/\d+x\d+bb\./, '/512x512bb.')
		}
	} catch {}
	if (found.size >= LIMIT) found.clear()
	found.set(term, url)
	return url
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
