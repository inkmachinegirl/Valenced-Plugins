import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import type { Target } from './remove'

/** Discord's REST helper (it adds authentication itself). */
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

/** The matched messages in one search response (Discord sends hits as context groups). */
function hitsOf(body: any): any[] {
	const out: any[] = []
	const groups = body?.messages
	if (!Array.isArray(groups)) return out
	for (const group of groups) {
		if (Array.isArray(group)) {
			const hit = group.find(m => m?.hit) ?? group[0]
			if (hit) out.push(hit)
		} else if (group?.id) out.push(group)
	}
	return out
}

export interface SearchOptions {
	guildId: string
	/** Text the message must contain (also sent to Discord's search as the query). */
	content: string
	/** Only messages by this user id (your own). Omit to match anyone. */
	authorId?: string
}

export interface SearchProgress {
	found: number
	scanned: number
	total?: number
}

const PAGE = 25
/** Discord refuses search offsets past 5000. */
const MAX_OFFSET = 5000

/**
 * Searches a guild for messages containing `content`, page by page, and returns the ones whose text
 * actually contains it (case-insensitive) so Discord's word-tokenised search can't delete a false
 * positive. Stops early if `shouldStop` turns true. Throws with a readable message on failure.
 */
export async function searchGuild(
	opts: SearchOptions,
	onProgress?: (p: SearchProgress) => void,
	shouldStop?: () => boolean,
): Promise<Target[]> {
	const h = getHttp()
	if (!h?.get) throw new Error("Couldn't find Discord's search API.")
	const needle = opts.content.trim().toLowerCase()
	if (!needle) throw new Error('Type a word or phrase to search for first.')

	const results: Target[] = []
	const seen = new Set<string>()
	let offset = 0
	let total: number | undefined
	let indexWaits = 0

	while (offset <= MAX_OFFSET) {
		if (shouldStop?.()) break
		const query = [
			`content=${encodeURIComponent(opts.content.trim())}`,
			opts.authorId ? `author_id=${encodeURIComponent(opts.authorId)}` : '',
			`offset=${offset}`,
			'include_nsfw=true',
			'sort_by=timestamp',
			'sort_order=desc',
		]
			.filter(Boolean)
			.join('&')

		let res: any
		try {
			res = await h.get({
				url: `/guilds/${opts.guildId}/messages/search`,
				query,
				retries: 0,
			})
		} catch (e: any) {
			const retry = Number(e?.body?.retry_after ?? e?.retry_after)
			if (retry > 0) {
				await wait(retry * 1000 + 500)
				continue
			}
			if (e?.status === 403)
				throw new Error("You don't have permission to search this server.")
			throw new Error(e?.body?.message ?? e?.message ?? 'Search failed.')
		}

		const body = res?.body
		total = typeof body?.total_results === 'number' ? body.total_results : total
		if (res?.status === 202 || typeof body?.total_results !== 'number') {
			// The search index is still building — wait and retry the same page.
			if (++indexWaits > 20)
				throw new Error(
					'Search index is still building. Try again in a minute.',
				)
			await wait(3000)
			continue
		}

		const hits = hitsOf(body)
		for (const m of hits) {
			const id = String(m?.id ?? '')
			if (!id || seen.has(id)) continue
			seen.add(id)
			const text = String(m?.content ?? '')
			if (!text.toLowerCase().includes(needle)) continue
			results.push({
				channelId: String(m?.channel_id ?? m?.channelId ?? ''),
				messageId: id,
				authorId: m?.author?.id ? String(m.author.id) : undefined,
				content: text,
			})
		}

		onProgress?.({
			found: results.length,
			scanned: offset + hits.length,
			total,
		})

		if (hits.length < PAGE) break
		offset += PAGE
		// Gentle pacing so the search endpoint's own limit isn't hit.
		await wait(700)
	}

	return results
}

export const currentGuildId = (): string | undefined =>
	(Stores as any).SelectedGuildStore?.getGuildId?.() ?? undefined

export function guildName(id: string | undefined): string | undefined {
	if (!id) return undefined
	const g = (Stores as any).GuildStore?.getGuild?.(id)
	return g?.name
}
