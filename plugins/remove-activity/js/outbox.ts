import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/** Your Recent activity entries: loading them and clearing one, with Discord's own requests. */

export interface Entry {
	id: string
	content_type?: number
	extra?: any
	started_at?: string
	ended_at?: string
	updated_at?: string
}

const S = () => Stores as any
/** Cleared here: Discord's own copy still has them until it loads again. */
const cleared = new Set<string>()

function http(): any {
	const [mod] = lookupModule(
		withProps<any>('getAPIBaseURL', 'get', 'put', 'del'),
	)
	if (!mod) throw new Error("Couldn't find Discord's connection")
	return mod
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
/** Discord's side failed (5xx), as opposed to it refusing the request. */
const serverFailed = (e: any) => e?.status >= 500

export function errorText(e: any): string {
	if (serverFailed(e))
		return `Discord's server had a problem (error ${e.status}). Try Refresh again in a few minutes.`
	return e?.body?.message ?? e?.message ?? String(e)
}

/**
 * Asks with your user ID, as Discord's app does (Discord 360.7): "@me" is only for clearing, and
 * loading with it has answered 500. If it still fails, [note] says why and the entries are the ones
 * Discord last loaded for your profile, if any.
 */
export async function fetchEntries(
	retryMs = 1500,
): Promise<{ entries: Entry[]; note?: string }> {
	const me = S().UserStore?.getCurrentUser?.()?.id
	if (!me) throw new Error("Discord hasn't finished signing in yet")
	const keep = (list: any): Entry[] =>
		(Array.isArray(list) ? list : []).filter(e => e?.id && !cleared.has(e.id))
	const load = async () => {
		const res = await http().get({
			url: `/content-inventory/users/${me}/outbox`,
		})
		return { entries: keep(res?.body?.entries) }
	}
	try {
		return await load().catch(async e => {
			if (!serverFailed(e)) throw e
			await wait(retryMs)
			return load()
		})
	} catch (e) {
		const saved = keep(
			S().ContentInventoryOutboxStore?.getUserOutbox?.(me)?.entries,
		)
		if (!saved.length) throw e
		return {
			entries: saved,
			note: `${errorText(e)} Showing what Discord loaded earlier.`,
		}
	}
}

export async function clearEntry(id: string) {
	await http().del({
		url: `/content-inventory/users/@me/outbox/entries/id/${id}/history`,
		oldFormErrors: true,
	})
	cleared.add(id)
}
