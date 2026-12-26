import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { after } from '@valenced/patcher'
import {
	cloneElement,
	isValidElement,
	useEffect,
	useRef,
	useState,
} from 'react'
import { View } from 'react-native'
import { surfaceColor } from './color'
import { findModule } from './find'
import { newestId, recordOf, sync } from './history'
import { applies, lockOf, span, staleOf } from './rules'
import type { Lock, Settings } from './rules'

const S = () => Stores as any
const PASS_MINUTES = 15
/** "Text anyway": chat → until when. Forgotten on restart. */
const passes = new Map<string, number>()

export const gateStatus = { hooked: false }

function nameOf(id: string): string {
	const u = S().UserStore?.getUser?.(id)
	return (
		S().RelationshipStore?.getNickname?.(id) ||
		u?.globalName ||
		u?.username ||
		'them'
	)
}

/** The newest message Discord knows of in the chat, whether or not its messages are loaded. */
const lastMessageOf = (channelId: string): string | undefined =>
	S().ReadStateStore?.lastMessageId?.(channelId) ??
	S().ChannelStore?.getChannel?.(channelId)?.lastMessageId

const isEditing = (channelId: string): boolean =>
	!!S().EditMessageStore?.isEditingAny?.(channelId)

/**
 * Whether one of your messages here is being edited. That happens in the same text field, so it has
 * to be there for it. Read while drawing: Discord fills the field in right after the draw that an
 * edit causes, so the field must come back in that same one.
 */
function useEditing(channelId: string): boolean {
	const [, redraw] = useState(0)
	useEffect(() => {
		const store = S().EditMessageStore
		let was = isEditing(channelId)
		const onChange = () => {
			const is = isEditing(channelId)
			if (is === was) return
			was = is
			redraw(n => n + 1)
		}
		store?.addChangeListener?.(onChange)
		return () => store?.removeChangeListener?.(onChange)
	}, [channelId])
	return isEditing(channelId)
}

function useLock(
	channelId: string,
	userId: string,
	s: Settings,
): Lock | undefined {
	const [, redraw] = useState(0)
	const synced = useRef('')
	const key = `${channelId}:${s.quietHours}`
	useEffect(() => {
		let alive = true
		let seen: string | undefined
		const check = () => {
			seen = newestId(channelId)
			void sync(channelId, userId, s.quietHours).then(ok => {
				if (!alive) return
				synced.current = ok ? key : ''
				redraw(n => n + 1)
			})
		}
		const onMessages = () => {
			if (newestId(channelId) !== seen) check()
		}
		check()
		const store = S().MessageStore
		store?.addChangeListener?.(onMessages)
		// A chat goes quiet, and "Text anyway" runs out, without anything happening in it.
		const timer = setInterval(() => redraw(n => n + 1), 30000)
		return () => {
			alive = false
			store?.removeChangeListener?.(onMessages)
			clearInterval(timer)
		}
	}, [channelId, userId, s.quietHours])
	if ((passes.get(channelId) ?? 0) > Date.now()) return undefined
	// Until the count is known to be up to date, the chat stays open, unless Discord's own
	// last-message time already says it is too old (who wrote last isn't known yet).
	if (synced.current !== key)
		return s.staleKeepTheirs
			? undefined
			: staleOf(lastMessageOf(channelId), s, Date.now())
	return lockOf(recordOf(channelId), s, Date.now())
}

function Bar({
	lock,
	name,
	onPass,
}: {
	lock: Lock
	name: string
	onPass?: () => void
}) {
	const { Text, Button } = Design as any
	const [sure, setSure] = useState(false)
	useEffect(() => {
		if (!sure) return
		const t = setTimeout(() => setSure(false), 4000)
		return () => clearTimeout(t)
	}, [sure])
	const why =
		lock.why === 'unanswered'
			? `You sent ${lock.n} messages with no reply.`
			: lock.why === 'stale'
				? `Nobody has written here for ${span(lock.n)}.`
				: lock.n === 1
					? 'You started the last chat.'
					: `You started the last ${lock.n} chats.`
	return (
		<View
			style={{
				marginHorizontal: 12,
				marginBottom: 8,
				padding: 14,
				gap: 10,
				borderRadius: 16,
				backgroundColor: surfaceColor(),
			}}
		>
			<Text variant="text-md/semibold" style={{ textAlign: 'center' }}>
				{`🔒 Waiting for ${name} to text`}
			</Text>
			<Text
				variant="text-sm/medium"
				color="text-muted"
				style={{ textAlign: 'center' }}
			>
				{`${why} It opens when they message you.`}
			</Text>
			{onPass ? (
				<Button
					size="sm"
					variant="secondary"
					text={
						sure ? `Tap again to open for ${PASS_MINUTES} min` : 'Text anyway'
					}
					onPress={() => (sure ? onPass() : setSure(true))}
				/>
			) : null}
		</View>
	)
}

function Gate({
	channelId,
	userId,
	useSettings,
	children,
}: {
	channelId: string
	userId: string
	useSettings: () => Settings
	children: any
}) {
	const s = useSettings()
	const lock = useLock(channelId, userId, s)
	const editing = useEditing(channelId)
	const [, redraw] = useState(0)
	if (!lock || editing || !applies(s, userId)) return children
	const bar = (
		<Bar
			lock={lock}
			name={nameOf(userId)}
			onPass={
				s.allowUnlock
					? () => {
							passes.set(channelId, Date.now() + PASS_MINUTES * 60000)
							redraw(n => n + 1)
						}
					: undefined
			}
		/>
	)
	// Discord's own box around the input is kept (it places it and tells the chat how tall it is);
	// only what is inside goes, so there is no text field left to type in.
	const p = isValidElement(children) ? (children as any).props : undefined
	return p && typeof p.onLayout === 'function' && p.collapsable === false
		? cloneElement(children, { children: bar })
		: bar
}

/** The person in a one-to-one DM, or nothing for bots, groups and servers. */
function personIn(channel: any): string | undefined {
	if (channel?.type !== 1 || channel.isSystemDM?.()) return undefined
	const id = channel.getRecipientId?.() ?? channel.recipients?.[0]
	if (typeof id !== 'string' || S().UserStore?.getUser?.(id)?.bot)
		return undefined
	return id
}

/**
 * ChatInput draws `<ChatInputGuardWrapper channel canSendMessages …>{the input}</…>` (Discord
 * 360.7). The gate goes inside it, so Discord's own notices (blocked, message request) come first.
 */
function addGate(tree: any, useSettings: () => Settings, depth = 0): any {
	if (!isValidElement(tree) || depth > 4) return tree
	const p = (tree as any).props
	if (p?.channel && 'canSendMessages' in p && 'isReadonly' in p) {
		const userId = personIn(p.channel)
		if (!userId || !isValidElement(p.children) || p.children.type === Gate)
			return tree
		return cloneElement(tree as any, {
			children: (
				<Gate
					key={p.channel.id}
					channelId={p.channel.id}
					userId={userId}
					useSettings={useSettings}
				>
					{p.children}
				</Gate>
			),
		})
	}
	const kids = p?.children
	if (Array.isArray(kids)) {
		const next = kids.map((k: any) => addGate(k, useSettings, depth + 1))
		return next.every((k: any, i: number) => k === kids[i])
			? tree
			: cloneElement(tree as any, undefined, ...next)
	}
	const next = addGate(kids, useSettings, depth + 1)
	return next === kids ? tree : cloneElement(tree as any, undefined, next)
}

export function installGate(useSettings: () => Settings): () => void {
	const undo: Array<() => void> = []
	undo.push(
		findModule('modules/chat_input/native/ChatInput.tsx', [], (mod: any) => {
			const target = mod?.default
			const host =
				typeof target?.type === 'function'
					? { o: target, k: 'type' }
					: typeof target === 'function'
						? { o: mod, k: 'default' }
						: undefined
			if (!host) return
			undo.push(
				after(host.o, host.k, ((tree: any) => {
					try {
						return addGate(tree, useSettings)
					} catch {
						return tree
					}
				}) as never),
			)
			gateStatus.hooked = true
		}),
	)
	return () => {
		for (const u of undo.splice(0))
			try {
				u()
			} catch {}
		passes.clear()
		gateStatus.hooked = false
	}
}
