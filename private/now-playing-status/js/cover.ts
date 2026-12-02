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
	const song = title.replace(/\s*[([][^)\]]*(?:feat|ft\.|remaster|version|edit|mix)[^)\]]*[)\]]/gi, '').trim()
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
