import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { findModule } from './find'
import { softInstead } from './patch'

/**
 * Sends GIFs and stickers from the picker as replies.
 *
 * The chat box (modules/chat_input/native/useChatInputRefs.tsx, Discord 360.7) sends them with
 * `sendMessage(channelId, message, true, options)` and `sendStickers(channelId, ids, message,
 * options)`. `options.location` is `gif_reply` or `sticker_reply` for these sends only (reply or
 * not), and `options.messageReference` is the message you pressed Reply on, if any. When there is
 * none, it's filled in here; Discord sends it as it would any reply.
 */

const S = () => Stores as any

export interface ReplySettings {
	/** newest: the latest message from someone else. same: only who you pressed Reply on. */
	reply: 'off' | 'newest' | 'same'
	/** Notify them, like Discord's @ ON. */
	replyPing: boolean
}

export const replyDiag = {
	hook: 'Not found yet (open a chat)',
	last: 'Nothing sent yet',
}

/** After you press Reply, more GIFs and stickers go to that same message for this long. */
const SAME_FOR = 60_000
let same: { channelId: string; ref: any; until: number } | undefined
let canReply: ((channel: any, message: any) => boolean) | undefined
let settings: () => ReplySettings = () => ({ reply: 'off', replyPing: false })

const LOCATIONS = new Set(['gif_reply', 'sticker_reply'])

function mayReply(channel: any, message: any): boolean {
	if (canReply) return !!canReply(channel, message)
	// Before Discord's own check is loaded: its main rules.
	if (![0, 19, 20, 23].includes(message.type ?? 0)) return false
	if (message.state != null && message.state !== 'SENT') return false
	if ((Number(message.flags ?? 0) & 64) !== 0) return false
	// READ_MESSAGE_HISTORY: Discord refuses replies without it.
	return (
		!channel.guild_id || S().PermissionStore?.can?.(1n << 16n, channel) === true
	)
}

/** The newest message here from a person other than you that can be replied to. */
export function newestFromOther(channelId: string): any {
	const channel = S().ChannelStore?.getChannel?.(channelId)
	const list = S().MessageStore?.getMessages?.(channelId)
	const me = S().UserStore?.getCurrentUser?.()?.id
	// Scrolled far up, the loaded messages aren't the newest ones.
	if (!channel || !list || !me || list.hasMoreAfter) return undefined
	const all: any[] = list.toArray?.() ?? list._array ?? []
	const rel = S().RelationshipStore
	for (let i = all.length - 1; i >= 0; i--) {
		const m = all[i]
		const a = m?.author
		if (!a?.id || a.id === me || a.bot || m.webhookId) continue
		if (rel?.isBlocked?.(a.id) || rel?.isIgnored?.(a.id)) continue
		if (mayReply(channel, m)) return m
	}
	return undefined
}

/** [options] with a reply filled in, or as they are. */
export function withReply(channelId: string, options: any): any {
	const s = settings()
	if (s.reply === 'off') return options
	const now = Date.now()
	if (options?.messageReference) {
		same = {
			channelId,
			ref: options.messageReference,
			until: now + SAME_FOR,
		}
		replyDiag.last = 'Replied to the message you picked'
		return options
	}
	if (options?.scheduledTimestamp) return options
	let ref: any
	if (same && same.channelId === channelId && now < same.until) {
		// Not if it was deleted since.
		if (S().MessageStore?.getMessage?.(channelId, same.ref.message_id)) {
			ref = same.ref
			same.until = now + SAME_FOR
			replyDiag.last = 'Replied to the same message again'
		}
	}
	if (!ref && s.reply === 'newest') {
		const m = newestFromOther(channelId)
		if (m) {
			ref = {
				guild_id: S().ChannelStore.getChannel(channelId).guild_id ?? undefined,
				channel_id: channelId,
				message_id: m.id,
			}
			replyDiag.last = `Replied to ${m.author.globalName || m.author.username}`
		}
	}
	if (!ref) {
		replyDiag.last = 'Sent without a reply (no message to reply to)'
		return options
	}
	return {
		...options,
		messageReference: ref,
		// What Discord sends for @ OFF.
		allowedMentions: s.replyPing
			? undefined
			: { parse: ['users', 'roles', 'everyone'], replied_user: false },
	}
}

/** Hooks both sends; [onSticker] is told about each sticker sent. */
export function startReplies(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	read: () => ReplySettings,
	onSticker: () => void,
) {
	settings = read
	cleanup(
		findModule(
			'modules/replies/canReplyToMessage.tsx',
			['canReplyToMessage'],
			(mod: any) => {
				if (typeof mod?.canReplyToMessage === 'function')
					canReply = (c, m) => mod.canReplyToMessage(c, m)
			},
		),
	)
	let done = false
	const hook = (host: any, key: 'sendMessage' | 'sendStickers') =>
		softInstead(host, key, function (this: any, args, orig) {
			let next = args
			try {
				if (key === 'sendStickers') onSticker()
				if (LOCATIONS.has(args[3]?.location)) {
					next = [...args]
					next[3] = withReply(String(args[0]), args[3])
				} else if (same?.channelId === String(args[0])) same = undefined
			} catch {
				next = args
			}
			return Reflect.apply(orig, this, next)
		})
	cleanup(
		getModules(
			(withProps as any)('sendStickers', 'sendMessage'),
			(mod: any) => {
				const host =
					typeof mod?.sendStickers === 'function' ? mod : mod?.default
				if (done || typeof host?.sendStickers !== 'function') return
				done = true
				replyDiag.hook = 'Ready'
				cleanup(hook(host, 'sendMessage'), hook(host, 'sendStickers'))
			},
		) as any,
	)
	cleanup(() => {
		same = undefined
		canReply = undefined
		settings = () => ({ reply: 'off', replyPing: false })
	})
}
