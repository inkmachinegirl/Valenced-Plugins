import { Stores } from '@valenced/discord/flux'

/**
 * The message to answer in the open chat: the one you pressed Reply on, or else the other person's
 * latest messages in a row (people often send a thought in several), skipping your own.
 */

const S = () => Stores as any

export interface Target {
	channelId: string
	/** Their name as shown (server nickname, display name or username). */
	name: string
	/** Their message(s), oldest first, joined by newlines. */
	text: string
	/** A picture, file, embed or sticker came with it. */
	extra: boolean
	/** True when it's the message you pressed Reply on. */
	replying: boolean
}

const MAX_BURST = 4
/** Messages further apart than this aren't one thought. */
const BURST_GAP_MS = 5 * 60_000

function list(channelId: string): any[] {
	const messages = S().MessageStore?.getMessages?.(channelId)
	const arr =
		messages?.toArray?.() ??
		messages?._array ??
		(Array.isArray(messages) ? messages : [])
	return Array.isArray(arr) ? arr : []
}

function time(m: any): number {
	const t = m?.timestamp
	if (typeof t?.valueOf === 'function') {
		const v = Number(t.valueOf())
		if (Number.isFinite(v)) return v
	}
	const d = Date.parse(String(t ?? ''))
	return Number.isFinite(d) ? d : 0
}

function hasExtra(m: any): boolean {
	return (
		(m?.attachments?.length ?? 0) > 0 ||
		(m?.embeds?.length ?? 0) > 0 ||
		(m?.stickerItems?.length ?? m?.sticker_items?.length ?? 0) > 0
	)
}

function nameOf(m: any, channelId: string): string {
	const a = m?.author ?? {}
	try {
		const guildId = S().ChannelStore?.getChannel?.(channelId)?.guild_id
		const nick = guildId
			? S().GuildMemberStore?.getNick?.(guildId, a.id)
			: undefined
		if (nick) return nick
		const friendNick = S().RelationshipStore?.getNickname?.(a.id)
		if (friendNick) return friendNick
	} catch {}
	return a.globalName ?? a.global_name ?? a.username ?? 'them'
}

const isMine = (m: any, me?: string) => !!me && String(m?.author?.id) === me

export function findTarget(channelId?: string): Target | undefined {
	const cid = channelId ?? S().SelectedChannelStore?.getChannelId?.()
	if (!cid) return undefined
	const me: string | undefined = S().UserStore?.getCurrentUser?.()?.id

	const pending = S().PendingReplyStore?.getPendingReply?.(cid)?.message
	if (pending && !isMine(pending, me))
		return {
			channelId: cid,
			name: nameOf(pending, cid),
			text: String(pending.content ?? ''),
			extra: hasExtra(pending),
			replying: true,
		}

	const all = list(cid)
	const burst: any[] = []
	for (let i = all.length - 1; i >= 0; i--) {
		const m = all[i]
		// Only real messages and replies (not joins, pins, calls…).
		if (!m?.author || (m.type != null && m.type !== 0 && m.type !== 19))
			continue
		if (isMine(m, me)) {
			if (burst.length) break
			continue
		}
		if (burst.length) {
			const newer = burst[burst.length - 1]
			if (String(m.author.id) !== String(newer.author.id)) break
			if (time(newer) - time(m) > BURST_GAP_MS) break
		}
		burst.push(m)
		if (burst.length >= MAX_BURST) break
	}
	if (!burst.length) return undefined
	burst.reverse()
	return {
		channelId: cid,
		name: nameOf(burst[0], cid),
		text: burst
			.map(m => String(m.content ?? '').trim())
			.filter(Boolean)
			.join('\n'),
		extra: burst.some(hasExtra),
		replying: false,
	}
}
