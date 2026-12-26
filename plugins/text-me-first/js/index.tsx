import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { useMemo, useState } from 'react'
import { Image, Pressable, ScrollView, View } from 'react-native'
import { gateStatus, installGate } from './gate'
import { closeRecords, openRecords } from './history'
import { DEFAULTS } from './rules'
import type { Settings } from './rules'

/**
 * Text Me First: in one-to-one DMs, locks the message box when you're always the one starting the
 * chat, keep writing without a reply, or the chat went quiet, until they write.
 */

const S = () => Stores as any
let storage: any
function useSettings(): Settings {
	return { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
}

interface Person {
	id: string
	name: string
	avatar?: string
	search: string
}

/** Everyone you have a DM with, most recent first. */
function people(): Person[] {
	try {
		const ids: string[] =
			S().PrivateChannelSortStore?.getPrivateChannelIds?.() ??
			Object.keys(S().ChannelStore?.getMutablePrivateChannels?.() ?? {})
		const out = new Map<string, Person>()
		for (const channelId of ids) {
			const c = S().ChannelStore?.getChannel?.(channelId)
			if (c?.type !== 1) continue
			const id = c.getRecipientId?.() ?? c.recipients?.[0]
			const u = S().UserStore?.getUser?.(id)
			if (!u || u.bot || out.has(id)) continue
			const name =
				S().RelationshipStore?.getNickname?.(id) || u.globalName || u.username
			out.set(id, {
				id,
				name,
				avatar: u.getAvatarURL?.(undefined, 64, false),
				search: `${name} ${u.username} ${id}`.toLowerCase(),
			})
		}
		return [...out.values()]
	} catch {
		return []
	}
}

/** Rows drawn at once; searching reaches the rest. */
const PICKER_MAX = 40

function PeoplePicker({
	chosen,
	onChange,
}: {
	chosen: string[]
	onChange: (ids: string[]) => void
}) {
	const { Text, TextInput } = Design as any
	const [query, setQuery] = useState('')
	const all = useMemo(people, [])
	const q = query.trim().toLowerCase()
	const found = all.filter(p => !q || p.search.includes(q))
	const picked = new Set(chosen)
	const rows = [
		...found.filter(p => picked.has(p.id)),
		...found.filter(p => !picked.has(p.id)),
	]
	return (
		<View style={{ gap: 8 }}>
			<TextInput
				placeholder="Search your DMs"
				value={query}
				onChange={setQuery}
				isClearable
			/>
			{rows.slice(0, PICKER_MAX).map(p => {
				const on = picked.has(p.id)
				return (
					<Pressable
						key={p.id}
						accessibilityRole="checkbox"
						accessibilityState={{ checked: on }}
						accessibilityLabel={p.name}
						onPress={() =>
							onChange(
								on ? chosen.filter(id => id !== p.id) : [...chosen, p.id],
							)
						}
						style={{
							flexDirection: 'row',
							alignItems: 'center',
							gap: 12,
							padding: 8,
							borderRadius: 12,
							backgroundColor: on ? 'rgba(88,101,242,0.25)' : 'transparent',
						}}
					>
						<Image
							source={{ uri: p.avatar }}
							style={{
								width: 32,
								height: 32,
								borderRadius: 16,
								backgroundColor: 'rgba(127,127,127,0.25)',
							}}
						/>
						<Text
							variant="text-md/medium"
							numberOfLines={1}
							style={{ flex: 1 }}
						>
							{p.name}
						</Text>
						{on ? <Text variant="text-md/semibold">✓</Text> : null}
					</Pressable>
				)
			})}
			{rows.length > PICKER_MAX ? (
				<Text variant="text-sm/medium" color="text-muted">
					{`${rows.length - PICKER_MAX} more. Search to find them.`}
				</Text>
			) : null}
			{rows.length ? null : (
				<Text variant="text-sm/medium" color="text-muted">
					No DMs found.
				</Text>
			)}
		</View>
	)
}

function SettingsPage() {
	const {
		Stack,
		Text,
		TableRow,
		TableRowGroup,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
	} = Design as any
	const s = useSettings()
	const set = (patch: Partial<Settings>) =>
		storage?.set?.({ ...s, ...patch }, true)
	const list = s.onlyChosen ? 'only' : 'skip'
	return (
		<ScrollView
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
		>
			<Stack spacing={24}>
				<Text variant="text-md/normal">
					Locks the message box in a DM when it's always you texting first, or
					when the chat has gone quiet. It opens again when they text you.
				</Text>
				<TableRadioGroup
					title="They don't text first"
					value={String(s.starts)}
					defaultValue={String(s.starts)}
					onChange={(v: string) => set({ starts: Number(v) })}
				>
					<TableRadioRow
						label="Lock after I started 1 chat"
						subLabel="Strict: you take turns"
						value="1"
					/>
					<TableRadioRow label="After 2 in a row" value="2" />
					<TableRadioRow label="After 3 in a row" value="3" />
					<TableRadioRow label="After 5 in a row" value="5" />
					<TableRadioRow label="Never" value="0" />
				</TableRadioGroup>
				<TableRadioGroup
					title="They don't reply"
					value={String(s.unanswered)}
					defaultValue={String(s.unanswered)}
					onChange={(v: string) => set({ unanswered: Number(v) })}
				>
					<TableRadioRow label="Lock after 3 messages in a row" value="3" />
					<TableRadioRow label="After 5 in a row" value="5" />
					<TableRadioRow label="After 10 in a row" value="10" />
					<TableRadioRow label="Never" value="0" />
				</TableRadioGroup>
				<TableRadioGroup
					title="The chat went quiet"
					value={String(s.staleHours)}
					defaultValue={String(s.staleHours)}
					onChange={(v: string) => set({ staleHours: Number(v) })}
				>
					<TableRadioRow
						label="Lock after 12 hours"
						subLabel="Counts from the last message, also in chats from before you installed this"
						value="12"
					/>
					<TableRadioRow label="After 1 day" value="24" />
					<TableRadioRow label="After 2 days" value="48" />
					<TableRadioRow label="After 3 days" value="72" />
					<TableRadioRow label="After 1 week" value="168" />
					<TableRadioRow label="After 2 weeks" value="336" />
					<TableRadioRow label="After 30 days" value="720" />
					<TableRadioRow label="Never" value="0" />
				</TableRadioGroup>
				<TableRadioGroup
					title="A new chat starts after"
					value={String(s.quietHours)}
					defaultValue={String(s.quietHours)}
					onChange={(v: string) => set({ quietHours: Number(v) })}
				>
					<TableRadioRow label="4 quiet hours" value="4" />
					<TableRadioRow label="8 quiet hours" value="8" />
					<TableRadioRow label="12 quiet hours" value="12" />
					<TableRadioRow label="24 quiet hours" value="24" />
				</TableRadioGroup>
				<TableRowGroup title="Options">
					<TableSwitchRow
						label="Keep quiet chats open if they wrote last"
						subLabel="So you can still answer someone you forgot to reply to"
						value={s.staleKeepTheirs}
						onValueChange={(staleKeepTheirs: boolean) =>
							set({ staleKeepTheirs })
						}
					/>
					<TableSwitchRow
						label="Show “Text anyway”"
						subLabel="Opens a locked chat for 15 minutes, after a second tap"
						value={s.allowUnlock}
						onValueChange={(allowUnlock: boolean) => set({ allowUnlock })}
					/>
					<TableSwitchRow
						label="Only people I choose"
						subLabel="Off: every DM, except the people you pick below"
						value={s.onlyChosen}
						onValueChange={(onlyChosen: boolean) => set({ onlyChosen })}
					/>
					<TableRow
						label="Message box"
						subLabel={
							gateStatus.hooked ? 'Hooked' : 'Not found yet (open a chat)'
						}
					/>
				</TableRowGroup>
				<Text variant="text-md/semibold">
					{s.onlyChosen
						? `Can lock (${s.only.length})`
						: `Never lock (${s.skip.length})`}
				</Text>
				<PeoplePicker
					key={list}
					chosen={s[list]}
					onChange={ids => set({ [list]: ids })}
				/>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage, plugin: self }: any) {
		storage = jsonStorage
		cleanup(() => {
			storage = undefined
		})
		try {
			openRecords(self?.manifest?.id ?? 'dev.ketsuyumi.text-me-first')
			cleanup(closeRecords, installGate(useSettings))
		} catch {}
	},
	SettingsComponent: SettingsPage,
})
