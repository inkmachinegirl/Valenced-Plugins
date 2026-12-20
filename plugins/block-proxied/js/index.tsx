import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { softInstead as instead } from './patch'

/**
 * Block Proxied Messages.
 *
 * Some servers run apps/bots/webhooks that repost (or "replace") people's
 * messages. When someone you've blocked/ignored posts, Discord's own block
 * doesn't catch the app's copy — because that message's author is the APP, not
 * the blocked person — so you still see it.
 *
 * Discord decides whether to hide a message with
 * RelationshipStore.isBlockedForMessage / isIgnoredForMessage (it checks
 * message.author.id). We wrap those: if Discord already hides it, leave it; if
 * not, and the message is an app/bot/webhook message that belongs to a blocked
 * or ignored person, return true so Discord hides it exactly as it hides that
 * person's own messages (follows your "show blocked messages" setting).
 *
 * How we tie an app message back to a person, in order:
 *   1. interactionMetadata.user.id — the user who triggered the app/command.
 *   2. messageReference — the author of the message it replies to.
 *   3. (optional) display-name match — for webhook reposts that impersonate the
 *      person and carry no user id. Off by default: a shared name could misfire.
 *
 * We only ever consider app/bot/webhook/interaction messages, so a normal
 * person's reply to a blocked user is never touched.
 */

const {
	Stack,
	Text,
	Button,
	TextInput,
	TableRowGroup,
	TableSwitchRow,
	TableRow,
} = Design

interface Settings {
	/** Hide app messages that belong to people you've blocked. */
	hideBlocked: boolean
	/** Hide app messages that belong to people you've ignored. */
	hideIgnored: boolean
	/** Also match webhook/app messages by the blocked person's display name. */
	matchByName: boolean
	/**
	 * Proxy / webhook display names to always hide. Some repost apps (PluralKit,
	 * Tupperbox…) carry no link back to the real person — only the name they post
	 * under. Any app/bot/webhook message whose author name contains one of these
	 * (case-insensitive) is hidden.
	 */
	hiddenNames: string[]
	/**
	 * Also remove the "N blocked messages" / "N ignored messages" placeholder row,
	 * so hidden content leaves no trace at all (instead of a collapsed count).
	 */
	hidePlaceholder: boolean
}

const DEFAULTS: Settings = {
	hideBlocked: true,
	hideIgnored: true,
	matchByName: false,
	hiddenNames: [],
	hidePlaceholder: true,
}

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

const rel = () => (Stores as any).RelationshipStore
const userStore = () => (Stores as any).UserStore
const messageStore = () => (Stores as any).MessageStore
const selectedChannelStore = () => (Stores as any).SelectedChannelStore

// ---- Diagnostics: dump what app messages actually carry, to find the link ----

function safe(v: unknown): string {
	if (v == null) return String(v)
	if (typeof v === 'string')
		return v.length > 80
			? `${JSON.stringify(v.slice(0, 80))}…`
			: JSON.stringify(v)
	if (typeof v !== 'object') return String(v)
	try {
		const s = JSON.stringify(v)
		return s.length > 160 ? `${s.slice(0, 160)}…` : s
	} catch {
		return '[object]'
	}
}

function dumpEmbed(e: any, i: number): string {
	const a = e?.author
	const f = e?.footer
	const parts = [`  embed#${i} type=${e?.type ?? '-'}`]
	if (a?.name) parts.push(`author.name=${safe(a.name)}`)
	if (a?.url) parts.push(`author.url=${safe(a.url)}`)
	if (a?.iconURL ?? a?.icon_url ?? a?.proxyIconURL)
		parts.push(`author.icon=${safe(a.iconURL ?? a.icon_url ?? a.proxyIconURL)}`)
	if (f?.text) parts.push(`footer=${safe(f.text)}`)
	if (e?.url) parts.push(`url=${safe(e.url)}`)
	if (e?.description) parts.push(`desc=${safe(e.description)}`)
	if (Array.isArray(e?.fields) && e.fields.length)
		parts.push(`fields=${e.fields.map((fl: any) => safe(fl?.name)).join(',')}`)
	return parts.join(' ')
}

function dumpMessage(m: any, i: number): string {
	const au = m?.author
	const lines: string[] = []
	lines.push(
		`#${i} author=${safe(au?.username)} id=${au?.id} bot=${au?.bot} global=${safe(au?.globalName)}`,
	)
	lines.push(
		`  webhookId=${m?.webhookId ?? m?.webhook_id ?? '-'} applicationId=${m?.applicationId ?? m?.application_id ?? '-'}`,
	)
	const im = m?.interactionMetadata ?? m?.interaction
	lines.push(
		`  interaction.user=${im?.user?.id ?? '-'} interaction.name=${safe(im?.name)}`,
	)
	const ref = m?.messageReference ?? m?.message_reference
	if (ref)
		lines.push(
			`  reply ch=${ref.channel_id ?? ref.channelId} msg=${ref.message_id ?? ref.messageId}`,
		)
	if (m?.content) lines.push(`  content=${safe(m.content)}`)
	const embeds = m?.embeds
	if (Array.isArray(embeds))
		for (let j = 0; j < embeds.length; j++) lines.push(dumpEmbed(embeds[j], j))
	try {
		lines.push(
			`  keys=${Object.keys(m)
				.filter(k => !['author', 'embeds', 'content'].includes(k))
				.join(',')}`,
		)
	} catch {}
	return lines.join('\n')
}

function scanLastChannel(): string {
	try {
		const chId = selectedChannelStore()?.getChannelId?.()
		if (!chId)
			return 'No channel open. Open the server channel first, then come back and scan.'
		const msgs = messageStore()?.getMessages?.(chId)
		const arr: any[] =
			msgs?.toArray?.() ?? msgs?._array ?? (Array.isArray(msgs) ? msgs : [])
		const app = arr.filter(isAppMessage)
		if (!app.length)
			return `Channel ${chId}: ${arr.length} messages loaded, 0 app/webhook messages found. Scroll the app messages into view, then scan again.`
		// Unique identities these app messages post under — the names to hide.
		const identities = [...new Set(app.map(authorName).filter(Boolean))]
		const recent = app.slice(-12)
		return [
			`Channel ${chId}: ${app.length} app messages`,
			'',
			`App identities seen (${identities.length}) — copy a name below into "Hide these app identities" to hide that person:`,
			...identities.map(n => `  • ${n}`),
			'',
			'--- raw dump (last 12) ---',
			...recent.map(dumpMessage),
		].join('\n')
	} catch (e: any) {
		return `Scan failed: ${e?.message ?? e}`
	}
}

let lastReport = 'Open the server channel, come here, and tap "Scan".'
const reportListeners = new Set<() => void>()

/** Whether a message is one an app/bot/webhook produced (never a plain human post). */
function isAppMessage(m: any): boolean {
	return !!(
		m &&
		(m.webhookId != null ||
			m.webhook_id != null ||
			m.applicationId != null ||
			m.application_id != null ||
			m.interactionMetadata != null ||
			m.interaction != null ||
			m.author?.bot)
	)
}

/** Lowercased display names of blocked / ignored users, rebuilt at most every 15s. */
let nameCache: {
	at: number
	blocked: Set<string>
	ignored: Set<string>
} | null = null
function nameSets() {
	const now = Date.now()
	if (nameCache && now - nameCache.at < 15_000) return nameCache
	const r = rel()
	const us = userStore()
	const build = (ids: string[] | undefined) => {
		const set = new Set<string>()
		for (const id of ids ?? []) {
			const u = us?.getUser?.(id)
			for (const n of [u?.username, u?.globalName, r?.getNickname?.(id)])
				if (n) set.add(String(n).toLowerCase())
		}
		return set
	}
	nameCache = {
		at: now,
		blocked: build(r?.getBlockedIDs?.()),
		ignored: build(r?.getIgnoredIDs?.()),
	}
	return nameCache
}

/** The display name an app/webhook message is posted under (the proxy identity). */
function authorName(message: any): string {
	return String(
		message?.author?.username ??
			message?.nick ??
			message?.author?.globalName ??
			'',
	).trim()
}

/** 'blocked' | 'ignored' | null — whether an app message belongs to such a user. */
function proxyVerdict(message: any): 'blocked' | 'ignored' | null {
	if (!isAppMessage(message)) return null
	const s = settings()

	// 0. Manual list: hide any app identity whose name contains a listed string.
	//    This is the only thing that works for repost apps that expose no user id.
	const list = s.hiddenNames
	if (Array.isArray(list) && list.length) {
		const name = authorName(message).toLowerCase()
		if (name) {
			for (const raw of list) {
				const needle = String(raw ?? '')
					.trim()
					.toLowerCase()
				if (needle && name.includes(needle)) return 'blocked'
			}
		}
	}

	const r = rel()
	if (!r) return null
	if (!s.hideBlocked && !s.hideIgnored) return null

	const check = (id: string | undefined): 'blocked' | 'ignored' | null => {
		if (!id) return null
		if (s.hideBlocked && r.isBlocked?.(id)) return 'blocked'
		if (s.hideIgnored && r.isIgnored?.(id)) return 'ignored'
		return null
	}

	// 1. The user who triggered the app / ran the command.
	const byTrigger = check(
		message?.interactionMetadata?.user?.id ?? message?.interaction?.user?.id,
	)
	if (byTrigger) return byTrigger

	// 2. The author of the message this one replies to.
	const ref = message?.messageReference ?? message?.message_reference
	const refChannel = ref?.channel_id ?? ref?.channelId
	const refMessage = ref?.message_id ?? ref?.messageId
	if (refChannel && refMessage) {
		const original = messageStore()?.getMessage?.(refChannel, refMessage)
		const byReply = check(original?.author?.id)
		if (byReply) return byReply
	}

	// 3. Opt-in: the webhook/app display name equals a blocked person's name.
	if (s.matchByName) {
		const name = String(
			message?.author?.username ?? message?.author?.globalName ?? '',
		)
			.trim()
			.toLowerCase()
		if (name) {
			const sets = nameSets()
			if (s.hideBlocked && sets.blocked.has(name)) return 'blocked'
			if (s.hideIgnored && sets.ignored.has(name)) return 'ignored'
		}
	}

	return null
}

/**
 * Whether the "N blocked/ignored messages" placeholder for a collapsed row's
 * first message should be dropped entirely. True when its real author is a
 * blocked/ignored user we hide, or when it's an app message this plugin hides.
 * `rowMsg` is the trimmed message off a blocked-group row; we resolve the full
 * record from MessageStore so proxyVerdict sees the webhook/app fields.
 */
function shouldHidePlaceholder(rowMsg: any): boolean {
	if (!rowMsg) return false
	const s = settings()
	const r = rel()
	const aid = rowMsg.authorId ?? rowMsg.author?.id
	if (aid && r) {
		if (s.hideBlocked && r.isBlocked?.(aid)) return true
		if (s.hideIgnored && r.isIgnored?.(aid)) return true
	}
	try {
		const cid = rowMsg.channelId ?? rowMsg.channel_id
		const id = rowMsg.id
		const full =
			(cid && id ? messageStore()?.getMessage?.(cid, id) : null) ?? rowMsg
		if (proxyVerdict(full)) return true
	} catch {}
	return false
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage

		// Everything here is best-effort: a throw during the cold-boot sequence would make
		// Valenced disable the plugin, so no failure is ever allowed to escape start().
		try {
			const r = rel()
			for (const [method, kind] of [
				['isBlockedForMessage', 'blocked'],
				['isIgnoredForMessage', 'ignored'],
			] as const) {
				if (typeof r?.[method] !== 'function') continue
				cleanup(
					instead(r, method, function (this: unknown, args: any[], orig: any) {
						const original = Reflect.apply(orig, this, args)
						// Discord already hides it (or there's no message) — leave as is.
						if (original) return original
						try {
							return proxyVerdict(args?.[0]) === kind
						} catch {
							return original
						}
					}),
				)
			}

			// Re-evaluate messages already on screen.
			try {
				r?.emitChange?.()
			} catch {}

			// Remove the "N blocked/ignored messages" placeholder rows entirely, so
			// hidden content leaves no trace. The chat's row builder calls createRow
			// per row; a blocked group is type 2, an ignored group type 6, and the
			// collapsed message sits in row.content[0].message. Skipping the original
			// means the row is never added — no placeholder.
			cleanup(
				getModules(
					withName<any>('ChatManager'),
					(ChatManager: any) => {
						try {
							const proto = ChatManager?.prototype
							if (typeof proto?.createRow !== 'function') return
							cleanup(
								instead(
									proto,
									'createRow',
									function (this: unknown, args: any[], orig: any) {
										try {
											const row = args?.[0]
											const type = row?.type
											if (
												(type === 2 || type === 6) &&
												settings().hidePlaceholder &&
												shouldHidePlaceholder(row?.content?.[0]?.message)
											)
												return undefined
										} catch {}
										return Reflect.apply(orig, this, args)
									},
								),
							)
						} catch {}
					},
					{ max: 10 },
				),
			)
		} catch {}

		cleanup(() => {
			storage = undefined
			nameCache = null
			try {
				rel()?.emitChange?.()
			} catch {}
		})
	},
	SettingsComponent,
})

function SettingsComponent({ api }: { api: any }) {
	const [, bump] = useState(0)
	const [draft, setDraft] = useState('')
	useEffect(() => {
		const fn = () => bump(n => n + 1)
		reportListeners.add(fn)
		return () => {
			reportListeners.delete(fn)
		}
	}, [])
	const s: Settings = { ...DEFAULTS, ...(api.jsonStorage.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) => {
		api.jsonStorage.set({ ...s, ...patch }, true)
		nameCache = null
		try {
			rel()?.emitChange?.()
		} catch {}
	}

	const names = Array.isArray(s.hiddenNames) ? s.hiddenNames : []
	const addName = () => {
		const v = draft.trim()
		if (!v) return
		if (names.some(n => n.toLowerCase() === v.toLowerCase())) {
			setDraft('')
			return
		}
		set({ hiddenNames: [...names, v] })
		setDraft('')
	}
	const removeName = (v: string) => {
		set({ hiddenNames: names.filter(n => n !== v) })
	}

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/semibold">Block Proxied Messages</Text>
				<Text variant="text-sm/normal" color="text-muted">
					Hides messages that apps, bots or webhooks post on behalf of people
					you've blocked or ignored — so a blocked person can't reach you
					through a server's repost/replace app. Hidden the same way Discord
					hides a blocked user's own messages, and (below) it can also remove
					the "N blocked messages" placeholder so there's no trace at all.
					Normal people's messages are never touched.
				</Text>

				<TableRowGroup title="Hide app messages from">
					<TableSwitchRow
						label="Blocked users"
						subLabel="App/bot/webhook messages triggered by, replying to, or (optionally) named after someone you blocked"
						value={s.hideBlocked}
						onValueChange={(hideBlocked: boolean) => set({ hideBlocked })}
					/>
					<TableSwitchRow
						label="Ignored users"
						subLabel="Same, for people you've ignored"
						value={s.hideIgnored}
						onValueChange={(hideIgnored: boolean) => set({ hideIgnored })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Extra matching">
					<TableSwitchRow
						label="Also match by display name"
						subLabel="Catches webhook reposts that impersonate the person (their name & avatar) with no user ID attached. Off by default: if two people share a name, the other could be hidden too."
						value={s.matchByName}
						onValueChange={(matchByName: boolean) => set({ matchByName })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Placeholder">
					<TableSwitchRow
						label='Remove the "N blocked messages" row'
						subLabel="Hide the collapsed placeholder entirely, so hidden content leaves no trace instead of a tappable count. Reopen the channel after changing this."
						value={s.hidePlaceholder}
						onValueChange={(hidePlaceholder: boolean) =>
							set({ hidePlaceholder })
						}
					/>
				</TableRowGroup>

				<Text variant="text-md/semibold">Hide these app identities</Text>
				<Text variant="text-sm/normal" color="text-muted">
					Some repost apps (PluralKit, Tupperbox…) carry no link to the real
					person — only the name they post under. Add that name here and every
					app/webhook message posted under it is hidden. Matching is
					case-insensitive and "contains", so a short unique part of the name is
					enough (e.g. "ILLUSIONARY"). Use Scan below to see the exact names.
				</Text>
				{TextInput ? (
					<TextInput
						placeholder="Paste or type the name to hide"
						value={draft}
						onChange={setDraft}
						returnKeyType="done"
						isClearable
					/>
				) : null}
				<Button
					text={draft.trim() ? `Add "${draft.trim()}"` : 'Add name'}
					variant="primary"
					onPress={addName}
				/>
				{names.length ? (
					<TableRowGroup title={`Hidden (${names.length})`}>
						{names.map(n => (
							<TableRow
								key={n}
								label={n}
								trailing={
									<Button
										text="Remove"
										variant="destructive"
										size="sm"
										onPress={() => removeName(n)}
									/>
								}
							/>
						))}
					</TableRowGroup>
				) : (
					<Text variant="text-xs/normal" color="text-muted">
						No names added yet.
					</Text>
				)}

				<Text variant="text-xs/normal" color="text-muted">
					Still can't catch a repost that carries no user link and whose name
					you haven't added here.
				</Text>

				<Text variant="text-md/semibold">Diagnostics</Text>
				<Text variant="text-sm/normal" color="text-muted">
					If an app message still shows through, open that server channel,
					scroll so the app message is on screen, come back here and tap Scan.
					Then Copy and send me the dump — it shows what those messages carry
					(embed author, footer, link…) so I can tie them to the blocked person.
				</Text>
				<Stack direction="horizontal" spacing={8}>
					<Button
						text="Scan last channel"
						variant="primary"
						size="sm"
						onPress={() => {
							lastReport = scanLastChannel()
							for (const fn of reportListeners) fn()
						}}
					/>
					<Button
						text="Copy report"
						variant="secondary"
						size="sm"
						onPress={() => {
							try {
								Clipboard.setString(lastReport)
							} catch {}
						}}
					/>
				</Stack>
				<Text variant="text-xs/normal" selectable>
					{lastReport}
				</Text>
			</Stack>
		</ScrollView>
	)
}
