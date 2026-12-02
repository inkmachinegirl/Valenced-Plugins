import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { useEffect, useMemo, useState } from 'react'
import { FlatList, Image, Text as RNText, View } from 'react-native'
import { apply, current, guilds, settingsWriter } from './privacy'

/**
 * Activity Per Server: which servers see your activity (games, Spotify, what you're doing).
 * Every switch writes Discord's own per-server setting (see privacy.ts), so it really applies,
 * on every device, until you change it.
 */

interface Saved {
	syncJoining: boolean
	/** Servers this plugin put on Discord's no-joining list. */
	addedJoining: string[]
}
const DEFAULTS: Saved = { syncJoining: true, addedJoining: [] }

let storage: any
const saved = (): Saved => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

function toast(text: string, critical = false) {
	try {
		;(ToastActionCreators as any).open('activity-per-server', { text, variant: critical ? 'critical' : 'success' })
	} catch {}
}

/** Re-renders when your synced settings change (here or on another device). */
function useSettingsVersion() {
	const [, bump] = useState(0)
	useEffect(() => {
		const store = (Stores as any).UserSettingsProtoStore
		const fn = () => bump(n => n + 1)
		store?.addChangeListener?.(fn)
		return () => store?.removeChangeListener?.(fn)
	}, [])
}

async function write(hidden: Set<string>, newHidden?: boolean, message?: string) {
	const s = saved()
	try {
		const added = await apply({ hidden, newHidden, syncJoining: s.syncJoining, addedJoining: new Set(s.addedJoining) })
		storage?.set?.({ ...s, addedJoining: [...added] }, true)
		if (message) toast(message)
	} catch (e: any) {
		toast(e?.message ?? "Couldn't save it", true)
	}
}

function SettingsPage() {
	const { Text, TextInput, Button, TableRowGroup, TableSwitchRow, Stack } = Design as any
	useSettingsVersion()
	const s: Saved = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const state = current()
	const list = useMemo(guilds, [])
	const [query, setQuery] = useState('')
	const writer = !!settingsWriter()

	const rows = useMemo(() => {
		const q = query.trim().toLowerCase()
		return q ? list.filter(g => g.name.toLowerCase().includes(q)) : list
	}, [list, query])
	const sharing = list.filter(g => !state.hidden.has(g.id)).length

	const toggle = (id: string, share: boolean) => {
		const next = new Set(state.hidden)
		share ? next.delete(id) : next.add(id)
		void write(next)
	}

	return (
		<FlatList
			data={rows}
			keyExtractor={g => g.id}
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
			ListHeaderComponent={
				<Stack spacing={16} style={{ marginBottom: 12 }}>
					<Text variant="text-sm/medium" color="text-muted">
						Choose which servers' members see your activity (games, Spotify, what you're doing). To share it with only
						some servers: tap Hide everywhere, then turn those servers on. This is Discord's own per-server setting
						(Server › Privacy Settings › Activity Status on PC), saved to your account.
					</Text>
					{!writer ? (
						<Text variant="text-sm/semibold" color="text-feedback-critical">
							Discord's settings writer wasn't found yet: open Discord's settings once, then come back.
						</Text>
					) : null}
					<View style={{ flexDirection: 'row', gap: 8 }}>
						{Button ? (
							<>
								<Button
									text="Hide everywhere"
									size="sm"
									variant="secondary"
									onPress={() => write(new Set([...state.hidden, ...list.map(g => g.id)]), true, 'Activity hidden in every server')}
								/>
								<Button
									text="Share everywhere"
									size="sm"
									variant="secondary"
									onPress={() => write(new Set(), false, 'Activity shared in every server')}
								/>
							</>
						) : null}
					</View>
					<TableRowGroup>
						<TableSwitchRow
							label="New servers start hidden"
							subLabel="Servers you join later don't see your activity until you turn them on here"
							value={state.newHidden}
							onValueChange={(v: boolean) => write(new Set(state.hidden), v)}
						/>
						<TableSwitchRow
							label="Hidden servers can't join your activity"
							subLabel="Also stops members there from joining your game or activity"
							value={s.syncJoining}
							onValueChange={(syncJoining: boolean) => storage?.set?.({ ...s, syncJoining }, true)}
						/>
					</TableRowGroup>
					{TextInput ? <TextInput placeholder="Search servers" value={query} onChange={setQuery} isClearable /> : null}
					<Text variant="text-sm/medium" color="text-muted">
						Sharing with {sharing} of {list.length} servers
					</Text>
				</Stack>
			}
			renderItem={({ item }) => {
				const share = !state.hidden.has(item.id)
				return (
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 }}>
						{item.icon ? (
							<Image source={{ uri: item.icon }} style={{ width: 36, height: 36, borderRadius: 12 }} />
						) : (
							<View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: 'rgba(127,127,127,0.25)', alignItems: 'center', justifyContent: 'center' }}>
								<RNText style={{ color: '#ccc', fontWeight: '700' }}>{item.name.slice(0, 1)}</RNText>
							</View>
						)}
						<View style={{ flex: 1 }}>
							<TableSwitchRow
								label={item.name}
								subLabel={share ? 'Sees your activity' : 'Hidden'}
								value={share}
								onValueChange={(v: boolean) => toggle(item.id, v)}
							/>
						</View>
					</View>
				)
			}}
			ListFooterComponent={
				<Text variant="text-xs/medium" color="text-muted" style={{ marginTop: 20 }}>
					Invisible to only some people isn't possible: Discord's servers send your status (online, idle, invisible)
					to everyone the same way, and no app or plugin can choose what each person gets. Friends may still see your
					activity outside servers.
				</Text>
			}
		/>
	)
}

export default plugin<{ jsonStorage: Saved }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(() => {
			storage = undefined
		})
	},
	SettingsComponent: SettingsPage,
})
