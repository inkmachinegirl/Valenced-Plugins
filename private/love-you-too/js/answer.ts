import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { whatTheySaid } from './phrases'
import type { Said } from './phrases'

export interface Settings {
	on: boolean
	/** The answer to "ily". */
	ily: string
	/** The answer to "love you" and "i love you". */
	love: string
	/** Send it as a reply to their message. */
	asReply: boolean
	/** Only the people in [only]; otherwise every friend but the people in [skip]. */
	onlyChosen: boolean
	/** User ids. */
	only: string[]
	skip: string[]
}
export const DEFAULTS: Settings = {
	on: true,
	ily: 'ilyt',
	love: 'i love you too',
	asReply: true,
	onlyChosen: false,
	only: [],
	skip: [],
}

/** Time to answer yourself first (your message cancels it). */
export const WAIT_MS = 4000
/** One answer per person in this time. */
export const GAP_MS = 2 * 60_000
/** Older messages (Discord catching up after being closed) aren't answered. */
const FRESH_MS = 60_000

export const status = { last: 'Nothing yet' }

const S = () => Stores as any
const waiting = new Map<string, ReturnType<typeof setTimeout>>()
const answered = new Map<string, number>()
let settings: () => Settings = () => DEFAULTS

function sender(): any {
	const [mod] = lookupModule(
		(withProps as any)('sendMessage', 'receiveMessage'),
	) as unknown as [any?]
	return typeof mod?.sendMessage === 'function' ? mod : mod?.default
}

const nameOf = (id: string) => {
	const u = S().UserStore?.getUser?.(id)
	return u?.globalName || u?.username || 'them'
}

function applies(s: Settings, userId: string): boolean {
	const rel = S().RelationshipStore
	if (rel?.isBlocked?.(userId) || rel?.isIgnored?.(userId)) return false
	if (s.onlyChosen) return s.only.includes(userId)
	return !!rel?.isFriend?.(userId) && !s.skip.includes(userId)
}

function send(
	channelId: string,
	userId: string,
	messageId: string,
	said: Said,
) {
	const s = settings()
	const content = (said === 'ily' ? s.ily : s.love).trim()
	// Switched off, or changed, while waiting.
	if (!s.on || !content || !applies(s, userId)) return
	const host = sender()
	if (typeof host?.sendMessage !== 'function') {
		status.last = "Couldn't find Discord's way to send messages"
		return
	}
	answered.set(userId, Date.now())
	status.last = `Sent “${content}” to ${nameOf(userId)}`
	Promise.resolve(
		host.sendMessage(
			channelId,
			{ content, tts: false, invalidEmojis: [], validNonShortcutEmojis: [] },
			// Don't wait for the chat to be opened.
			false,
			s.asReply
				? {
						messageReference: { channel_id: channelId, message_id: messageId },
						allowedMentions: {
							parse: ['users', 'roles', 'everyone'],
							replied_user: false,
						},
					}
				: {},
		),
	).catch(() => {
		status.last = `Couldn't send it to ${nameOf(userId)}`
	})
}

const cancel = (channelId: string) => {
	const t = waiting.get(channelId)
	if (t === undefined) return
	clearTimeout(t)
	waiting.delete(channelId)
}

export function onMessage(e: any) {
	const m = e?.message
	const channelId = e?.channelId ?? m?.channel_id
	const from = m?.author?.id
	const me = S().UserStore?.getCurrentUser?.()?.id
	if (!channelId || !from || !me) return
	// You wrote something yourself: that's the answer.
	if (from === me) return cancel(channelId)
	const s = settings()
	if (!s.on || e.optimistic || m.author.bot || m.webhook_id) return
	if ((m.type ?? 0) !== 0 && m.type !== 19) return
	// One-to-one DMs only.
	if (S().ChannelStore?.getChannel?.(channelId)?.type !== 1) return
	if (waiting.has(channelId) || !applies(s, from)) return
	const sent = Date.parse(String(m.timestamp))
	if (Number.isFinite(sent) && Date.now() - sent > FRESH_MS) return
	if (Date.now() - (answered.get(from) ?? 0) < GAP_MS) return
	const said = whatTheySaid(String(m.content ?? ''))
	if (!said) return
	waiting.set(
		channelId,
		setTimeout(() => {
			waiting.delete(channelId)
			try {
				send(channelId, from, String(m.id), said)
			} catch {}
		}, WAIT_MS),
	)
}

export function startAnswers(read: () => Settings): () => void {
	settings = read
	const off = onFluxEventDispatched('MESSAGE_CREATE', (payload: any) => {
		try {
			onMessage(payload)
		} catch {}
		return payload
	})
	return () => {
		off()
		for (const id of [...waiting.keys()]) cancel(id)
		answered.clear()
		settings = () => ({ ...DEFAULTS, on: false })
	}
}
