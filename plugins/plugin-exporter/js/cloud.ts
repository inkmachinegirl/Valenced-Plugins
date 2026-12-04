import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Cloud backup: the backup kept on Satou's Cloud Backup server (apps/cloud-backup in the plugin
 * repo, a Cloudflare Worker), tied to your Discord account, so a new phone only needs
 * "Authorize with Discord" and "Restore from cloud". No file, no clipboard.
 *
 * Signing in works like any "Authorize" button for a Discord app (CloudSync's idea): Discord's
 * own authorize request (POST /oauth2/authorize, the one Discord's Authorize screen sends, scope
 * `identify` only) is sent through Discord's own request helper, which signs it as you. Discord
 * answers with the app's redirect address carrying a one-time code; the server swaps that code
 * for your Discord ID and gives back a sign-in token, which this plugin keeps in its own settings
 * (never in a backup).
 */

/** The server. Empty until it's deployed: the cloud buttons then say so. */
export const CLOUD_URL = ''

export interface CloudSignIn {
	token: string
	user: { id: string; username: string }
}

interface Http {
	post(req: {
		url: string
		query?: Record<string, string>
		body?: unknown
	}): Promise<{ body?: any }>
}
function http(): Http {
	const [found] = lookupModule(
		(withProps as any)('getAPIBaseURL', 'get', 'post'),
	) as unknown as [Http | undefined]
	if (!found) throw new Error("couldn't find Discord's request helper")
	return found
}

const errorOf = (e: any) =>
	e?.body?.message ??
	(e?.status ? `HTTP ${e.status}` : (e?.message ?? String(e)))

function needServer() {
	if (!CLOUD_URL) throw new Error("cloud backup isn't set up yet")
}

/** The server's answer as JSON, or its error as an Error. */
async function call(path: string, init: RequestInit = {}, token?: string) {
	needServer()
	let res: Response
	try {
		res = await fetch(CLOUD_URL + path, {
			...init,
			headers: {
				...(init.headers as Record<string, string>),
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
		})
	} catch (e: any) {
		throw new Error(`couldn't reach the cloud (${e?.message ?? e})`)
	}
	const text = await res.text()
	let body: any
	try {
		body = JSON.parse(text)
	} catch {}
	if (!res.ok) {
		const err: any = new Error(
			body?.error ?? `the cloud answered HTTP ${res.status}`,
		)
		err.status = res.status
		throw err
	}
	return { body, text, res }
}

/** Authorize with Discord: Discord confirms who you are to the server, which signs you in. */
export async function signIn(): Promise<CloudSignIn> {
	const { body: info } = await call('/')
	const clientId = String(info?.clientId ?? '')
	if (!/^\d{15,}$/.test(clientId))
		throw new Error(
			"the cloud server isn't finished setting up (no Discord app ID)",
		)
	let location: string | undefined
	try {
		const res = await http().post({
			url: '/oauth2/authorize',
			query: {
				client_id: clientId,
				response_type: 'code',
				redirect_uri: `${CLOUD_URL}/callback`,
				scope: 'identify',
			},
			body: { permissions: '0', authorize: true },
		})
		location = res?.body?.location
	} catch (e) {
		throw new Error(`Discord didn't authorize it (${errorOf(e)})`)
	}
	if (!location)
		throw new Error('Discord gave no answer to the authorize request')
	// React Native's URL can't read query strings, so split it by hand.
	const q = location.indexOf('?')
	const base = q < 0 ? location : location.slice(0, q)
	const params: Record<string, string> = {}
	for (const pair of (q < 0 ? '' : location.slice(q + 1))
		.split('#')[0]
		.split('&')) {
		const eq = pair.indexOf('=')
		if (eq > 0)
			params[decodeURIComponent(pair.slice(0, eq))] = decodeURIComponent(
				pair.slice(eq + 1).replace(/\+/g, ' '),
			)
	}
	if (!params.code)
		throw new Error(
			`Discord refused: ${params.error_description ?? params.error ?? 'no code'}`,
		)
	if (base !== `${CLOUD_URL}/callback`)
		throw new Error('Discord sent the sign-in somewhere else')
	const { body } = await call(
		`/callback?code=${encodeURIComponent(params.code)}`,
	)
	if (!body?.token || !body?.user?.id)
		throw new Error('the cloud gave no sign-in')
	return { token: String(body.token), user: body.user }
}

export async function upload(token: string, text: string): Promise<number> {
	const { body } = await call(
		'/backup',
		{
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: text,
		},
		token,
	)
	return Number(body?.updatedAt) || Date.now()
}

/** The backup in the cloud, or undefined when there's none yet. */
export async function download(
	token: string,
): Promise<{ text: string; updatedAt?: number } | undefined> {
	try {
		const { text, res } = await call('/backup', {}, token)
		return {
			text,
			updatedAt: Number(res.headers.get('x-updated-at')) || undefined,
		}
	} catch (e: any) {
		if (e?.status === 404) return undefined
		throw e
	}
}

export async function remove(token: string) {
	await call('/backup', { method: 'DELETE' }, token)
}

export async function signOut(token: string) {
	await call('/logout', { method: 'POST' }, token).catch(() => {})
}

/** A 401 from the server: the sign-in is gone (expired or signed out elsewhere). */
export const signedOut = (e: any) => e?.status === 401
