/**
 * Satou's Cloud Backup: where Plugin Exporter keeps your backup, so restoring on a new phone is
 * "Authorize with Discord", then "Restore from cloud". A Cloudflare Worker with one KV namespace.
 *
 * Sign-in: the plugin opens Discord's own authorize screen (scope `identify`, the same flow
 * CloudSync uses) with redirect_uri = <this worker>/callback. Discord hands the plugin that address
 * with a one-time `code`; the plugin opens it, and this worker swaps the code for the person's
 * Discord ID (Discord's /users/@me) and answers with a random sign-in token. Only a hash of the
 * token is stored. The Discord access token is used once and thrown away.
 *
 * Storage: one backup per Discord account (KV key `backup:<user id>`), replaced on each upload.
 *
 *   GET    /                  { clientId }: the Discord app the plugin authorizes
 *   GET    /callback?code=…   sign in: { token, user: { id, username } }
 *   GET    /backup            your backup (404 if none), with X-Updated-At
 *   PUT    /backup            store it (a Plugin Exporter backup, up to 5 MB)
 *   DELETE /backup            delete your backup
 *   POST   /logout            forget this sign-in token
 *
 * Settings (Cloudflare dashboard → the worker → Settings → Variables and Secrets):
 *   DISCORD_CLIENT_ID      plain text: the Discord application's ID
 *   DISCORD_CLIENT_SECRET  secret: the application's client secret (OAuth2 page)
 *   BACKUPS                KV namespace binding
 */

const MAX_BYTES = 5 * 1024 * 1024
/** Uploads per account: at most one every this long (KV's free tier allows 1000 writes a day). */
const UPLOAD_GAP_MS = 60_000
/** Sign-ins last a year; after that, Authorize with Discord again. */
const TOKEN_TTL_S = 365 * 24 * 3600

const json = (body, status = 200, headers = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json',
			'cache-control': 'no-store',
			...headers,
		},
	})
const fail = (status, error) => json({ error }, status)

async function sha256(text) {
	const hash = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return [...new Uint8Array(hash)]
		.map(b => b.toString(16).padStart(2, '0'))
		.join('')
}

function newToken() {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')
}

/** The signed-in Discord user ID for this request, or undefined. */
async function userOf(request, env) {
	const auth = request.headers.get('authorization') ?? ''
	const token = /^Bearer (\S{20,})$/.exec(auth)?.[1]
	if (!token) return undefined
	const key = `token:${await sha256(token)}`
	const userId = await env.BACKUPS.get(key)
	return userId ?? undefined
}

async function signIn(url, env) {
	const code = url.searchParams.get('code')
	if (!code)
		return fail(400, url.searchParams.get('error_description') ?? 'no code')
	const redirectUri = `${url.origin}/callback`
	const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: redirectUri,
			client_id: env.DISCORD_CLIENT_ID,
			client_secret: env.DISCORD_CLIENT_SECRET,
		}),
	})
	if (!tokenRes.ok)
		return fail(401, `Discord refused the sign-in (HTTP ${tokenRes.status})`)
	const { access_token } = await tokenRes.json()
	const meRes = await fetch('https://discord.com/api/v10/users/@me', {
		headers: { authorization: `Bearer ${access_token}` },
	})
	if (!meRes.ok)
		return fail(401, `Discord didn't say who you are (HTTP ${meRes.status})`)
	const me = await meRes.json()
	// The access token isn't needed again: give it back to Discord.
	fetch('https://discord.com/api/v10/oauth2/token/revoke', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			token: access_token,
			client_id: env.DISCORD_CLIENT_ID,
			client_secret: env.DISCORD_CLIENT_SECRET,
		}),
	}).catch(() => {})
	const token = newToken()
	await env.BACKUPS.put(`token:${await sha256(token)}`, String(me.id), {
		expirationTtl: TOKEN_TTL_S,
	})
	return json({
		token,
		user: { id: String(me.id), username: me.global_name ?? me.username },
	})
}

async function handle(request, env) {
	const url = new URL(request.url)
	const route = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`

	// The plugin reads the Discord app to authorize from here, so only the address is built in.
	if (route === 'GET /')
		return json({
			service: "Satou's Cloud Backup for Plugin Exporter",
			clientId: env.DISCORD_CLIENT_ID ?? null,
		})
	if (route === 'GET /callback') return signIn(url, env)

	const userId = await userOf(request, env)
	if (!userId) return fail(401, 'sign in again (Authorize with Discord)')
	const key = `backup:${userId}`

	if (route === 'GET /backup') {
		const { value, metadata } = await env.BACKUPS.getWithMetadata(key)
		if (value == null) return fail(404, 'no backup in the cloud yet')
		return new Response(value, {
			headers: {
				'content-type': 'application/json',
				'cache-control': 'no-store',
				'x-updated-at': String(metadata?.updatedAt ?? ''),
			},
		})
	}
	if (route === 'PUT /backup') {
		const text = await request.text()
		if (text.length > MAX_BYTES) return fail(413, 'backup too big (over 5 MB)')
		let backup
		try {
			backup = JSON.parse(text)
		} catch {
			return fail(400, "that isn't JSON")
		}
		if (backup?.format !== 'plugin-exporter' || !Array.isArray(backup.plugins))
			return fail(400, "that isn't a Plugin Exporter backup")
		// Only the metadata is needed: don't read the old backup itself.
		const old = await env.BACKUPS.getWithMetadata(key, { type: 'stream' })
		old.value?.cancel?.().catch?.(() => {})
		const last = old.metadata?.updatedAt
		if (last && Date.now() - last < UPLOAD_GAP_MS)
			return fail(
				429,
				'backed up less than a minute ago, try again in a moment',
			)
		const updatedAt = Date.now()
		await env.BACKUPS.put(key, text, {
			metadata: { updatedAt, size: text.length },
		})
		return json({ ok: true, updatedAt, size: text.length })
	}
	if (route === 'DELETE /backup') {
		await env.BACKUPS.delete(key)
		return json({ ok: true })
	}
	if (route === 'POST /logout') {
		const token = /^Bearer (\S+)$/.exec(
			request.headers.get('authorization') ?? '',
		)?.[1]
		if (token) await env.BACKUPS.delete(`token:${await sha256(token)}`)
		return json({ ok: true })
	}
	return fail(404, 'not found')
}

export default {
	async fetch(request, env) {
		try {
			return await handle(request, env)
		} catch (e) {
			return fail(500, `server error: ${e?.message ?? e}`)
		}
	},
}
