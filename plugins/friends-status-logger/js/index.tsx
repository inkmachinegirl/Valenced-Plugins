import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import {
	getModuleWithImportedPath,
	lookupModuleWithImportedPath,
} from '@valenced/discord/utils/modules/finders'
import { useEffect, useMemo, useRef, useState } from 'react'
import { DeviceEventEmitter, FlatList, Image, Pressable, Text as RNText, View } from 'react-native'
import {
	clearLog,
	DEFAULTS,
	type Entry,
	friends,
	getEntries,
	type Kind,
	type Settings,
	startLog,
	subscribe,
	when,
} from './log'

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
const S = () => Stores as any

function toast(text: string, critical = false) {
	try {
		;(ToastActionCreators as any).open('friends-status-logger', { text, variant: critical ? 'critical' : 'success' })
	} catch {}
}

/** Discord's profile sheet once it has loaded, the profile link until then (as in Better Blocked). */
const PROFILE_SHEET = 'modules/user_profile/native/showUserProfileActionSheet.tsx'
let profileSheet: ((options: { userId: string }) => void) | undefined
function openProfile(userId: string) {
	if (!profileSheet)
		try {
			const show = lookupModuleWithImportedPath<any>(PROFILE_SHEET)?.[0]?.default
			if (typeof show === 'function') profileSheet = show
		} catch {}
	if (profileSheet)
		try {
			return void profileSheet({ userId })
		} catch {}
	try {
		DeviceEventEmitter.emit('url', { url: `https://discord.com/users/${userId}` })
	} catch {
		toast("Couldn't open the profile", true)
	}
}

function avatarOf(id: string): string | undefined {
	try {
		return S().UserStore?.getUser?.(id)?.getAvatarURL?.(undefined, 64, false)
	} catch {
		return undefined
	}
}

function useEntries(): Entry[] {
	const [, bump] = useState(0)
	useEffect(() => subscribe(() => bump(n => n + 1)), [])
	return getEntries()
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
	return (
		<Pressable
			onPress={onPress}
			style={{
				paddingHorizontal: 14,
				paddingVertical: 7,
				borderRadius: 16,
				backgroundColor: on ? 'rgba(88,101,242,0.9)' : 'rgba(127,127,127,0.18)',
			}}
		>
			<RNText style={{ color: on ? '#fff' : '#bbb', fontWeight: '600' }}>{label}</RNText>
		</Pressable>
	)
}

function JumpButton({ label, onPress }: { label: string; onPress: () => void }) {
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={label === '↑' ? 'Scroll to top' : 'Scroll to bottom'}
			style={{
				width: 46,
				height: 46,
				borderRadius: 23,
				alignItems: 'center',
				justifyContent: 'center',
				backgroundColor: 'rgba(88,101,242,0.95)',
				elevation: 4,
			}}
		>
			<RNText style={{ color: '#fff', fontSize: 22, fontWeight: '700' }}>{label}</RNText>
		</Pressable>
	)
}

const DOT: Record<Kind, string> = { status: '●', custom: '💬', activity: '🎮' }

/** Rows drawn at once; searching reaches the rest. */
const PICKER_MAX = 40

/** Choose the friends to log: chosen ones first, search for the others. */
function FriendPicker({ chosen, onChange }: { chosen: string[]; onChange: (ids: string[]) => void }) {
	const { Text, TextInput } = Design as any
	const [query, setQuery] = useState('')
	const all = useMemo(friends, [])
	const q = query.trim().toLowerCase()
	const found = all.filter(f => !q || f.search.includes(q))
	const picked = new Set(chosen)
	const rows = [...found.filter(f => picked.has(f.id)), ...found.filter(f => !picked.has(f.id))]
	const count = all.filter(f => picked.has(f.id)).length
	return (
		<View style={{ gap: 8 }}>
			<Text variant="text-sm/medium" color="text-muted">
				{count ? `${count} chosen. Tap a friend to add or remove them.` : 'Nobody chosen yet, so nothing is logged. Tap a friend to add them.'}
			</Text>
			<TextInput placeholder="Search your friends" value={query} onChange={setQuery} isClearable />
			{rows.slice(0, PICKER_MAX).map(f => {
				const on = picked.has(f.id)
				const avatar = avatarOf(f.id)
				return (
					<Pressable
						key={f.id}
						accessibilityRole="checkbox"
						accessibilityState={{ checked: on }}
						accessibilityLabel={f.name}
						onPress={() => onChange(on ? chosen.filter(id => id !== f.id) : [...chosen, f.id])}
						style={{
							flexDirection: 'row',
							alignItems: 'center',
							gap: 12,
							padding: 8,
							borderRadius: 12,
							backgroundColor: on ? 'rgba(88,101,242,0.25)' : 'transparent',
						}}
					>
						{avatar ? (
							<Image source={{ uri: avatar }} style={{ width: 32, height: 32, borderRadius: 16 }} />
						) : (
							<View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(127,127,127,0.25)' }} />
						)}
						<Text variant="text-md/medium" numberOfLines={1} style={{ flex: 1 }}>
							{f.name}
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
					No friends found.
				</Text>
			)}
		</View>
	)
}

function Options() {
	const { TableRowGroup, TableSwitchRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) => storage?.set?.({ ...s, ...patch }, true)
	const [open, setOpen] = useState(false)
	return (
		<View style={{ gap: 12 }}>
			<Chip label={open ? 'Hide options' : 'Options'} on={open} onPress={() => setOpen(!open)} />
			{open ? (
				<TableRowGroup title="Log">
					<TableSwitchRow label="Status changes" subLabel="Online, Idle, Do Not Disturb, Offline" value={s.status} onValueChange={(status: boolean) => set({ status })} />
					<TableSwitchRow label="Show the device" subLabel="(on mobile), (on PC)…" value={s.devices} onValueChange={(devices: boolean) => set({ devices })} />
					<TableSwitchRow label="Custom statuses" value={s.custom} onValueChange={(custom: boolean) => set({ custom })} />
					<TableSwitchRow label="Games, Spotify and streams" subLabel="Starting and stopping" value={s.activity} onValueChange={(activity: boolean) => set({ activity })} />
					<TableSwitchRow label="Every Spotify song" subLabel="Each new song, not only starting Spotify" value={s.songs} onValueChange={(songs: boolean) => set({ songs })} />
					<TableSwitchRow label="Pop-up for each change" value={s.notify} onValueChange={(notify: boolean) => set({ notify })} />
					<TableSwitchRow label="Only chosen friends" subLabel="Log the friends you pick below, not everyone" value={s.onlyChosen} onValueChange={(onlyChosen: boolean) => set({ onlyChosen })} />
				</TableRowGroup>
			) : null}
			{open && s.onlyChosen ? <FriendPicker chosen={s.chosen} onChange={chosen => set({ chosen })} /> : null}
		</View>
	)
}

function LogPage() {
	const { Text, TextInput, Button } = Design as any
	const all = useEntries()
	const [query, setQuery] = useState('')
	const [kind, setKind] = useState<Kind | 'all'>('all')
	const [confirm, setConfirm] = useState(false)
	const [offset, setOffset] = useState(0)
	const list = useRef<any>(null)

	const rows = useMemo(() => {
		const q = query.trim().toLowerCase()
		const out: Entry[] = []
		for (let i = all.length - 1; i >= 0; i--) {
			const e = all[i]
			if (kind !== 'all' && e.k !== kind) continue
			if (q && !e.n.toLowerCase().includes(q) && !e.x.toLowerCase().includes(q) && e.u !== q) continue
			out.push(e)
		}
		return out
	}, [all, all.length, query, kind])

	const pickKind = (k: Kind | 'all') => {
		setKind(k)
		list.current?.scrollToOffset?.({ offset: 0, animated: false })
	}

	return (
		<View style={{ flex: 1 }}>
			<FlatList
				ref={list}
				data={rows}
				keyExtractor={(e, i) => `${e.t}:${e.u}:${i}`}
				keyboardShouldPersistTaps="handled"
				onScroll={e => setOffset(e.nativeEvent.contentOffset.y)}
				scrollEventThrottle={64}
				contentContainerStyle={{ padding: 16, paddingBottom: 96 }}
				ListHeaderComponent={
					<View style={{ gap: 12, marginBottom: 12 }}>
						<Options />
						{TextInput ? (
							<TextInput placeholder="Search friends or changes" value={query} onChange={setQuery} isClearable />
						) : null}
						<View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
							<Chip label="All" on={kind === 'all'} onPress={() => pickKind('all')} />
							<Chip label="Status" on={kind === 'status'} onPress={() => pickKind('status')} />
							<Chip label="Custom" on={kind === 'custom'} onPress={() => pickKind('custom')} />
							<Chip label="Activity" on={kind === 'activity'} onPress={() => pickKind('activity')} />
						</View>
						<View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
							<Text variant="text-sm/medium" color="text-muted">
								{rows.length === all.length ? `${all.length} changes` : `${rows.length} of ${all.length} changes`}
							</Text>
							{Button && all.length ? (
								<Button
									text={confirm ? 'Tap again to clear' : 'Clear log'}
									size="sm"
									variant={confirm ? 'destructive' : 'secondary'}
									onPress={() => {
										if (!confirm) {
											setConfirm(true)
											setTimeout(() => setConfirm(false), 3000)
											return
										}
										setConfirm(false)
										clearLog()
									}}
								/>
							) : null}
						</View>
					</View>
				}
				ListEmptyComponent={
					<Text variant="text-md/medium" color="text-muted">
						{all.length ? 'Nothing matches.' : 'No changes yet. Your friends’ status changes show up here as they happen.'}
					</Text>
				}
				renderItem={({ item }) => {
					const avatar = avatarOf(item.u)
					return (
						<View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, gap: 12 }}>
							<Pressable onPress={() => openProfile(item.u)} accessibilityRole="button" accessibilityLabel={`Open ${item.n}'s profile`}>
								{avatar ? (
									<Image source={{ uri: avatar }} style={{ width: 38, height: 38, borderRadius: 19 }} />
								) : (
									<View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(127,127,127,0.25)' }} />
								)}
							</Pressable>
							{/* Tapping the text shows only this friend. */}
							<Pressable style={{ flex: 1 }} onPress={() => setQuery(item.n)}>
								<View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
									<Text variant="text-md/semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
										{item.n}
									</Text>
									<Text variant="text-xs/medium" color="text-muted">
										{when(item.t)}
									</Text>
								</View>
								<Text variant="text-sm/medium" color="text-muted" numberOfLines={2}>
									{DOT[item.k]} {item.x}
								</Text>
							</Pressable>
						</View>
					)
				}}
			/>
			{rows.length > 12 ? (
				<View style={{ position: 'absolute', right: 16, bottom: 24, gap: 10 }}>
					{offset > 300 ? (
						<JumpButton label="↑" onPress={() => list.current?.scrollToOffset?.({ offset: 0, animated: true })} />
					) : null}
					<JumpButton label="↓" onPress={() => list.current?.scrollToEnd?.({ animated: true })} />
				</View>
			) : null}
		</View>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage, plugin: self }: any) {
		storage = jsonStorage
		cleanup(
			getModuleWithImportedPath<any>(PROFILE_SHEET, mod => {
				if (typeof mod?.default === 'function') profileSheet = mod.default
			}),
			() => {
				profileSheet = undefined
				storage = undefined
			},
		)
		startLog(cleanup, self?.manifest?.id ?? 'dev.ketsuyumi.friends-status-logger', settings, e =>
			toast(`${e.n}: ${e.x}`),
		)
	},
	SettingsComponent: LogPage,
})
