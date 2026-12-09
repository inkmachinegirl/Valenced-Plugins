import {
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { useEffect, useState } from 'react'
import { Image, ScrollView, View } from 'react-native'
import { subscribeRelationships } from './relationships'
import {
	act,
	bindStorage,
	checkMessage,
	checkProfile,
	DEFAULTS,
	inScope,
	isAllowed,
	matcher,
	onQueueChange,
	promptClosed,
	promptWatched,
	pump,
	save,
	setPresenter,
	settings,
	useSettings,
	waitingCount,
} from './watch'
import type { Match, Scope, Settings } from './watch'

/**
 * Keyword Block: when someone's message, role name or About me has one of your keywords, a prompt
 * asks whether to block them (a real Discord block), ignore them (Discord's Ignore: their messages
 * hidden, nothing they can see) or leave them be. Nothing is ever blocked without your tap.
 */

const ALERT = 'keyword-block'
const S = () => Stores as any
const toast = (text: string) =>
	(ToastActionCreators as any).open('keyword-block', { text })

const SOURCE_LABEL = {
	message: 'message',
	role: 'role',
	bio: 'About me',
} as const

function Avatar({ url, size = 40 }: { url?: string; size?: number }) {
	return url ? (
		<Image
			source={{ uri: url }}
			style={{ width: size, height: size, borderRadius: size / 2 }}
		/>
	) : (
		<View
			style={{
				width: size,
				height: size,
				borderRadius: size / 2,
				backgroundColor: '#5865f2',
			}}
		/>
	)
}

/** The person, and how many more are waiting. Its unmount is how we learn the prompt closed. */
function PromptExtra({ m }: { m: Match }) {
	const { Text } = Design as any
	const [waiting, setWaiting] = useState(waitingCount)
	useEffect(() => onQueueChange(() => setWaiting(waitingCount())), [])
	useEffect(() => {
		promptWatched()
		return () => promptClosed()
	}, [])
	return (
		<View style={{ gap: 8 }}>
			<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
				<Avatar url={m.avatar} />
				<View style={{ flex: 1 }}>
					<Text variant="text-md/semibold" numberOfLines={1}>
						{m.name}
					</Text>
					{m.username ? (
						<Text variant="text-sm/medium" color="text-muted" numberOfLines={1}>
							@{m.username}
						</Text>
					) : null}
				</View>
			</View>
			{waiting ? (
				<Text variant="text-xs/medium" color="text-muted">
					{waiting} more waiting
				</Text>
			) : null}
		</View>
	)
}

function describe(m: Match): string {
	if (m.source === 'role') return `They have the role ${m.text} in ${m.where}.`
	if (m.source === 'bio') return `Their About me:\n“${m.text}”`
	return `In ${m.where}:\n“${m.text}”`
}

function showPrompt(m: Match) {
	const { AlertModal, AlertActionButton, Stack } = Design as any
	const who = { userId: m.userId, name: m.name }
	;(AlertActionCreators as any).openAlert(
		ALERT,
		<AlertModal
			title={`“${m.keyword}” in ${m.name}'s ${SOURCE_LABEL[m.source]}`}
			content={describe(m)}
			extraContent={<PromptExtra m={m} />}
			actions={
				<Stack>
					<AlertActionButton
						text="Block"
						variant="destructive"
						onPress={() => act('block', who, toast)}
					/>
					<AlertActionButton
						text="Ignore (hide, no block)"
						variant="secondary"
						onPress={() => act('ignore', who, toast)}
					/>
					<AlertActionButton
						text="Not them, don't ask again"
						variant="secondary"
						onPress={() => act('allow', who, toast)}
					/>
					<AlertActionButton text="Later" variant="secondary" />
				</Stack>
			}
		/>,
	)
}

// ---- Settings ----------------------------------------------------------------------------------

function ago(at: number): string {
	const s = Math.max(0, Math.round((Date.now() - at) / 1000))
	if (s < 60) return 'just now'
	if (s < 3600) return `${Math.round(s / 60)} min ago`
	if (s < 86400) return `${Math.round(s / 3600)} h ago`
	return `${Math.round(s / 86400)} d ago`
}

function useRelationshipTick() {
	const [, tick] = useState(0)
	useEffect(() => subscribeRelationships(() => tick(n => n + 1)), [])
}

function SettingsPage() {
	const {
		Stack,
		Text,
		TableRowGroup,
		TableRow,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
		TextInput,
		Button,
	} = Design as any
	const s = useSettings()
	useRelationshipTick()
	const [input, setInput] = useState('')
	const [test, setTest] = useState('')
	const m = matcher(s)
	const bad = new Map(m.errors.map(e => [e.keyword, e.error]))

	const addKeyword = () => {
		const k = input.trim()
		if (!k) return
		if (!s.keywords.some(x => x.toLowerCase() === k.toLowerCase()))
			save({ keywords: [...s.keywords, k] })
		setInput('')
	}
	const hit = test.trim() ? m.find(test) : undefined

	const status = (id: string) =>
		S().RelationshipStore?.isBlocked?.(id)
			? 'Blocked'
			: S().RelationshipStore?.isIgnored?.(id)
				? 'Ignored'
				: isAllowed(id, s)
					? 'Not them'
					: undefined

	return (
		<ScrollView
			style={{ flex: 1 }}
			contentContainerStyle={{ padding: 16 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={24}>
				<TableRowGroup>
					<TableSwitchRow
						label="Watch for keywords"
						subLabel="When one shows up you're asked whether to block, ignore or leave them. Nobody is blocked without your tap."
						value={s.on}
						onValueChange={(on: boolean) => {
							save({ on })
							if (on) setTimeout(pump, 0)
						}}
					/>
				</TableRowGroup>

				<TableRowGroup title={`Keywords (${s.keywords.length})`}>
					<View style={{ padding: 12, gap: 8 }}>
						<TextInput
							placeholder="Word, phrase, scam* or /regex/"
							value={input}
							onChange={setInput}
							onSubmitEditing={addKeyword}
							returnKeyType="done"
							autoCapitalize="none"
							autoCorrect={false}
							isClearable
						/>
						<Button
							text="Add keyword"
							size="sm"
							disabled={!input.trim()}
							onPress={addKeyword}
						/>
					</View>
					{s.keywords.map(k => (
						<TableRow
							key={k}
							label={k}
							subLabel={bad.get(k)}
							trailing={
								<Button
									size="sm"
									variant="destructive"
									text="✕"
									onPress={() =>
										save({ keywords: s.keywords.filter(x => x !== k) })
									}
								/>
							}
						/>
					))}
					{!s.keywords.length ? (
						<TableRow
							label="No keywords yet"
							subLabel="Add a word or phrase above."
						/>
					) : null}
				</TableRowGroup>

				<Text variant="text-sm/medium" color="text-muted">
					Case, accents and fancy letters (𝐬𝐜𝐚𝐦, ｓｃａｍ) don't matter. A
					keyword matches whole words: “scam” finds “a scam!” but not “scampi”.
					Use * as a wildcard (scam* finds scammer), or /…/ for a regular
					expression.
				</Text>

				<TableRowGroup title="Try it">
					<View style={{ padding: 12, gap: 6 }}>
						<TextInput
							placeholder="Type a message to test"
							value={test}
							onChange={setTest}
							autoCapitalize="none"
							autoCorrect={false}
							isClearable
						/>
						{test.trim() ? (
							<Text
								variant="text-sm/semibold"
								color={hit ? 'text-danger' : 'text-muted'}
							>
								{hit ? `Matches “${hit}”` : 'No keyword matches'}
							</Text>
						) : null}
					</View>
				</TableRowGroup>

				<TableRowGroup title="Look in">
					<TableSwitchRow
						label="Message text"
						value={s.messages}
						onValueChange={(messages: boolean) => save({ messages })}
					/>
					<TableSwitchRow
						label="Role names"
						subLabel="The roles of people whose messages you see"
						value={s.roles}
						onValueChange={(roles: boolean) => save({ roles })}
					/>
					<TableSwitchRow
						label="About me"
						subLabel="When a profile loads (opening it, or Discord fetching it)"
						value={s.bio}
						onValueChange={(bio: boolean) => save({ bio })}
					/>
					<TableSwitchRow
						label="Match parts of words"
						subLabel="“scam” would also find “scampi”"
						value={s.partial}
						onValueChange={(partial: boolean) => save({ partial })}
					/>
				</TableRowGroup>

				<TableRadioGroup
					title="Where"
					value={s.scope}
					onChange={(scope: Scope) => save({ scope })}
				>
					<TableRadioRow
						label="Chats I open, and DMs"
						subLabel="Messages in the chat on screen and in your DMs"
						value="open"
					/>
					<TableRadioRow
						label="Everywhere"
						subLabel="Every message Discord sends this phone, in all your servers"
						value="everywhere"
					/>
				</TableRadioGroup>

				<TableRowGroup title="Never ask about">
					<TableSwitchRow
						label="Friends"
						value={s.skipFriends}
						onValueChange={(skipFriends: boolean) => save({ skipFriends })}
					/>
					<TableSwitchRow
						label="Bots"
						value={s.skipBots}
						onValueChange={(skipBots: boolean) => save({ skipBots })}
					/>
				</TableRowGroup>

				<TableRowGroup title={`Recent matches (${s.log.length})`}>
					{s.log.map(e => {
						const st = status(e.userId)
						const who = { userId: e.userId, name: e.name }
						return (
							<TableRow
								key={e.key}
								icon={<Avatar url={e.avatar} size={32} />}
								label={e.name}
								subLabel={`“${e.keyword}” in ${SOURCE_LABEL[e.source]}${e.source === 'bio' ? '' : ` · ${e.where}`} · ${ago(e.at)}${st ? ` · ${st}` : ''}\n${e.text}`}
								trailing={
									st ? null : (
										<View style={{ flexDirection: 'row', gap: 6 }}>
											<Button
												size="sm"
												variant="destructive"
												text="Block"
												onPress={() => act('block', who, toast)}
											/>
											<Button
												size="sm"
												variant="secondary"
												text="Ignore"
												onPress={() => act('ignore', who, toast)}
											/>
										</View>
									)
								}
							/>
						)
					})}
					{s.log.length ? (
						<TableRow
							label="Clear the list"
							variant="danger"
							onPress={() => save({ log: [] })}
						/>
					) : (
						<TableRow label="Nothing yet" />
					)}
				</TableRowGroup>

				<TableRowGroup title={`“Not them” (${s.allowed.length})`}>
					{s.allowed.map(a => (
						<TableRow
							key={a.id}
							label={S().UserStore?.getUser?.(a.id)?.globalName ?? a.name}
							subLabel={a.id}
							trailing={
								<Button
									size="sm"
									variant="secondary"
									text="Remove"
									onPress={() =>
										save({ allowed: s.allowed.filter(x => x.id !== a.id) })
									}
								/>
							}
						/>
					))}
					{!s.allowed.length ? (
						<TableRow
							label="Nobody"
							subLabel="People you answer “Not them” for show up here."
						/>
					) : null}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

// ---- Wiring ------------------------------------------------------------------------------------

/** Runs [fn] after Discord finishes the current dispatch (opening an alert inside one throws). */
const later = (fn: () => void) =>
	setTimeout(() => {
		try {
			fn()
		} catch {}
	}, 0)

const active = (s: Settings) => s.on && matcher(s).size > 0

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		bindStorage(jsonStorage)
		setPresenter(showPrompt)

		for (const type of ['MESSAGE_CREATE', 'MESSAGE_UPDATE'])
			cleanup(
				onFluxEventDispatched(type, (payload: any) => {
					const s = settings()
					const msg = payload?.message
					if (active(s) && msg && (s.messages || s.roles)) {
						const cid = msg.channel_id ?? payload.channelId
						if (inScope(cid, false))
							later(() => checkMessage(msg, cid, payload.guildId))
					}
					return payload
				}),
			)

		cleanup(
			onFluxEventDispatched('LOAD_MESSAGES_SUCCESS', (payload: any) => {
				const s = settings()
				const list = payload?.messages
				if (active(s) && Array.isArray(list) && (s.messages || s.roles))
					later(() => {
						for (const msg of list) checkMessage(msg, payload.channelId)
					})
				return payload
			}),
		)

		cleanup(
			onFluxEventDispatched('USER_PROFILE_FETCH_SUCCESS', (payload: any) => {
				const s = settings()
				if (active(s) && (s.bio || s.roles)) later(() => checkProfile(payload))
				return payload
			}),
		)
	},
	SettingsComponent: SettingsPage,
})
