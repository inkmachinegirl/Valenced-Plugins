import { Stores } from '@valenced/discord/flux'

/** Tweet links: x.com, twitter.com and the usual fixer / mirror sites. */
const LINK =
	/https?:\/\/(?:[\w-]+\.)?(?:twitter\.com|x\.com|vxtwitter\.com|fxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com|nitter\.net|xcancel\.com)\/(?:i(?:\/web)?|(\w{1,15}))\/status(?:es)?\/(\d{1,20})(?:\/(?:photo|video)\/([1-4]))?/i

export interface TweetLink {
	id: string
	user?: string
	/** 1-based media number from /video/N, if given. */
	index?: number
}

export function parseLink(text: string): TweetLink | undefined {
	const m = LINK.exec(text ?? '')
	if (!m) return undefined
	return { id: m[2], user: m[1] || undefined, index: m[3] ? Number(m[3]) : undefined }
}

/** '3', '3.5', '0:03', '1:02.5' -> seconds; empty -> undefined; NaN if it can't be read. */
export function parseTime(value: unknown): number | undefined {
	const s = String(value ?? '').trim()
	if (!s) return undefined
	const parts = s.split(':')
	if (parts.length > 3) return NaN
	let t = 0
	for (const p of parts) {
		if (!/^\d+(\.\d+)?$/.test(p)) return NaN
		t = t * 60 + Number(p)
	}
	return t
}

export interface Video {
	url: string
	author?: string
	/** How many videos the post has. */
	count: number
	/** Which one this is (1-based). */
	number: number
}

/** The tweet's video (or the one asked for with /video/N), from the fxtwitter API. */
export async function findVideo(link: TweetLink): Promise<Video> {
	let data: any
	try {
		const r = await fetch(`https://api.fxtwitter.com/status/${link.id}`, {
			headers: { Accept: 'application/json' },
		})
		if (r.status === 404) throw new Error("That post wasn't found. It may be deleted or private.")
		if (!r.ok) throw new Error(`Couldn't get the post (HTTP ${r.status})`)
		data = await r.json()
	} catch (e: any) {
		if (e?.message?.startsWith?.("That post") || e?.message?.startsWith?.("Couldn't get")) throw e
		throw new Error("Couldn't reach the post. Check your connection.")
	}
	const tweet = data?.tweet ?? data?.status
	const media = (t: any) =>
		((t?.media?.all ?? []) as any[]).filter(m => (m?.type === 'video' || m?.type === 'gif') && m?.url)
	let videos = media(tweet)
	if (!videos.length) videos = media(tweet?.quote)
	if (!videos.length) throw new Error('That post has no video or GIF.')
	const number = link.index && link.index <= videos.length ? link.index : 1
	const v = videos[number - 1]
	return { url: pickVariant(v), author: tweet?.author?.screen_name, count: videos.length, number }
}

/** A copy at least 640 wide if there is one (enough for the GIF, smaller to download). */
function pickVariant(m: any): string {
	const list = ((m?.variants ?? []) as any[])
		.filter(v => v?.url && /mp4/i.test(`${v.content_type ?? v.url}`))
		.map(v => ({ url: v.url as string, w: Number(/\/(\d+)x(\d+)\//.exec(v.url)?.[1] ?? 0) }))
		.filter(v => v.w > 0)
		.sort((a, b) => a.w - b.w)
	return (list.find(v => v.w >= 640) ?? list[list.length - 1])?.url ?? m.url
}

/** Downloads [url] and returns it as base64. */
export async function download(url: string): Promise<string> {
	const r = await fetch(url)
	if (!r.ok) throw new Error(`Couldn't download the video (HTTP ${r.status})`)
	const blob = await r.blob()
	if (blob.size > 200 * 1024 * 1024) throw new Error('That video is too big to download')
	const dataUrl: string = await new Promise((ok, no) => {
		const reader = new FileReader()
		reader.onload = () => ok(String(reader.result))
		reader.onerror = () => no(new Error("Couldn't read the video"))
		reader.readAsDataURL(blob)
	})
	return dataUrl.slice(dataUrl.indexOf(',') + 1)
}

/** Your upload limit here, in MB: Nitro and the server's boosts both raise it. */
export function uploadLimit(channelId?: string): number {
	const S = Stores as any
	let mb = 10
	try {
		const tier = S.UserStore?.getCurrentUser?.()?.premiumType
		if (tier === 2) mb = 500
		else if (tier === 1 || tier === 3) mb = 50
	} catch {}
	try {
		const guildId = channelId ? S.ChannelStore?.getChannel?.(channelId)?.guild_id : undefined
		const boost = guildId ? S.GuildStore?.getGuild?.(guildId)?.premiumTier : 0
		if (boost === 2) mb = Math.max(mb, 50)
		else if (boost === 3) mb = Math.max(mb, 100)
	} catch {}
	return mb
}
