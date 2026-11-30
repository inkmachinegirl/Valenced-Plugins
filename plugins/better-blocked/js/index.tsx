import { ToastActionCreators } from '@valenced/discord/actions'
import { onModuleFinishedImporting } from '@valenced/discord/utils/modules/metro/subscriptions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import {
	getModuleWithImportedPath,
	lookupModuleWithImportedPath,
} from '@valenced/discord/utils/modules/finders'
import { instead } from '@valenced/patcher'
import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import { DeviceEventEmitter, FlatList, Image, Pressable, Text as RNText, View } from 'react-native'
import {
	errorMessage,
	fetchUserInfo,
	isBlocked,
	subscribeRelationships,
	type UserInfo,
	unblockUser,
} from './relationships'

/**
 * Better Blocked: Discord's Blocked page (Settings › Content & Social › Blocked) with a search
 * bar, sorting (newest blocked first by default) and jump-to-top / bottom buttons.
 *
 * The page's module isn't known by path ahead of time, so modules are watched as Discord loads
 * them (onModuleFinishedImporting: each module's path as it finishes loading; Discord loads the
 * page the first time it's opened, after plugins start) and a screen whose file
 * name says it's the blocked-users page (Blocked… + Users/List/Settings/Screen/Page, not a row,
 * alert or sheet) has its default export answered with this list instead. The paths it took
 * are shown in the plugin's settings, where the same list is available too.
 */

interface Settings {
	/** Replace Discord's Blocked page. */
	replace: boolean
	sort: 'newest' | 'oldest' | 'name'
}
const DEFAULTS: Settings = { replace: true, sort: 'newest' }
let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

/** Paths taken as the Blocked page, and other block-related ones seen (for the settings page). */
const taken: string[] = []
const seen: string[] = []

const PAGE = /(^|\/)[^/]*block[^/]*(users?|list|settings|screen|page)[^/]*\.tsx$/i
const NOT_PAGE = /(row|item|alert|modal|sheet|notice|banner|message|bar|button|icon|header|toast|store|utils?|actions?|creators?)[^/]*\.tsx$/i

// ---- the list ----

const S = () => Stores as any

/** Everyone you blocked. */
function blockedIds(): string[] {
	const store = S().RelationshipStore
	const direct = store?.getBlockedIDs?.()
	if (Array.isArray(direct)) return direct.map(String)
	const all = store?.getMutableRelationships?.() ?? store?.getRelationships?.() ?? {}
	const ids: string[] = all instanceof Map ? [...all.keys()] : Object.keys(all)
	return ids.filter(id => isBlocked(id))
}

/** When the relationship started (for a blocked person: when you blocked them), ms or 0. */
function sinceOf(id: string): number {
	const raw = S().RelationshipStore?.getSince?.(id)
	const t = raw ? Date.parse(String(raw)) : Number.NaN
	return Number.isFinite(t) ? t : 0
}

function useBlocked() {
	const [ids, setIds] = useState(blockedIds)
	useEffect(() => subscribeRelationships(() => setIds(blockedIds())), [])
	return ids
}

function useUsers(ids: string[]) {
	const [users, setUsers] = useState<Record<string, UserInfo | null>>({})
	useEffect(() => {
		let alive = true
		for (const id of ids) {
			if (id in users) continue
			fetchUserInfo(id).then(u => alive && setUsers(prev => ({ ...prev, [id]: u })))
		}
		return () => {
			alive = false
		}
	}, [ids.join(',')])
	return users
}

function toast(text: string, critical = false) {
	try {
		ToastActionCreators.open('better-blocked', { text, variant: critical ? 'critical' : 'success' } as any)
	} catch {}
}

/**
 * Opens someone's profile: Discord's own profile sheet once Discord has loaded it (the first
 * profile opened in chat; a plugin can only reach loaded modules), and until then the profile link
 * handed straight to Discord's deep-link handler (as in Block by ID 1.3.5).
 */
const PROFILE_SHEET = 'modules/user_profile/native/showUserProfileActionSheet.tsx'
let profileSheet: ((options: { userId: string }) => void) | undefined
let hinted = false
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
		if (!hinted) {
			hinted = true
			toast("If no profile opens, open anyone's profile in chat once, then try again")
		}
	} catch {
		toast("Couldn't open the profile", true)
	}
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

/** The Blocked list with search, sorting and jump buttons. */
export function BlockedList() {
	const { Text, TextInput, Button } = Design as any
	const ids = useBlocked()
	const users = useUsers(ids)
	const [query, setQuery] = useState('')
	const [sort, setSort] = useState<Settings['sort']>(settings().sort)
	const [busy, setBusy] = useState<string | null>(null)
	const [offset, setOffset] = useState(0)
	const list = useRef<any>(null)

	const rows = useMemo(() => {
		const q = query.trim().toLowerCase()
		const withInfo = ids.map(id => ({ id, user: users[id], since: sinceOf(id) }))
		const shown = q
			? withInfo.filter(({ id, user }) =>
					id.includes(q) || user?.name.toLowerCase().includes(q) || user?.username.toLowerCase().includes(q),
				)
			: withInfo
		const nameOf = (r: (typeof shown)[number]) => (r.user?.name ?? r.id).toLowerCase()
		// Without dates, the store's own order (oldest first) stands in.
		const order = new Map(ids.map((id, i) => [id, i]))
		return [...shown].sort((a, b) =>
			sort === 'name'
				? nameOf(a).localeCompare(nameOf(b))
				: sort === 'newest'
					? b.since - a.since || order.get(b.id)! - order.get(a.id)!
					: a.since - b.since || order.get(a.id)! - order.get(b.id)!,
		)
	}, [ids, users, query, sort])

	const pickSort = (s: Settings['sort']) => {
		setSort(s)
		storage?.set?.({ ...settings(), sort: s }, true)
		list.current?.scrollToOffset?.({ offset: 0, animated: false })
	}

	const unblock = async (id: string, name: string) => {
		setBusy(id)
		try {
			await unblockUser(id)
			toast(`Unblocked ${name}`)
		} catch (e) {
			toast(errorMessage(e), true)
		}
		setBusy(null)
	}

	return (
		<View style={{ flex: 1 }}>
			<FlatList
				ref={list}
				data={rows}
				keyExtractor={r => r.id}
				keyboardShouldPersistTaps="handled"
				onScroll={e => setOffset(e.nativeEvent.contentOffset.y)}
				scrollEventThrottle={64}
				contentContainerStyle={{ padding: 16, paddingBottom: 96 }}
				ListHeaderComponent={
					<View style={{ gap: 12, marginBottom: 12 }}>
						{TextInput ? (
							<TextInput placeholder="Search blocked people" value={query} onChange={setQuery} isClearable />
						) : null}
						<View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
							<Chip label="Newest" on={sort === 'newest'} onPress={() => pickSort('newest')} />
							<Chip label="Oldest" on={sort === 'oldest'} onPress={() => pickSort('oldest')} />
							<Chip label="A–Z" on={sort === 'name'} onPress={() => pickSort('name')} />
						</View>
						<Text variant="text-sm/medium" color="text-muted">
							{query ? `${rows.length} of ${ids.length} blocked` : `${ids.length} blocked`}
						</Text>
					</View>
				}
				ListEmptyComponent={
					<Text variant="text-md/medium" color="text-muted">
						{ids.length ? 'No one matches your search.' : "You haven't blocked anyone."}
					</Text>
				}
				renderItem={({ item }) => {
					const name = item.user?.name ?? item.id
					return (
						<View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 12 }}>
							{/* Picture and name open their profile. */}
							<Pressable
								onPress={() => openProfile(item.id)}
								accessibilityRole="button"
								accessibilityLabel={`Open ${name}'s profile`}
								style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}
							>
							{item.user?.avatarUrl ? (
								<Image source={{ uri: item.user.avatarUrl }} style={{ width: 40, height: 40, borderRadius: 20 }} />
							) : (
								<View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(127,127,127,0.25)' }} />
							)}
							<View style={{ flex: 1 }}>
								<Text variant="text-md/semibold" numberOfLines={1}>
									{name}
								</Text>
								<Text variant="text-xs/medium" color="text-muted" numberOfLines={1}>
									{item.user ? `@${item.user.username} · ` : ''}
									{item.since ? `Blocked ${new Date(item.since).toLocaleDateString()}` : item.id}
								</Text>
							</View>
							</Pressable>
							{Button ? (
								<Button
									text="Unblock"
									size="sm"
									variant="secondary"
									loading={busy === item.id}
									onPress={() => unblock(item.id, name)}
								/>
							) : null}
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

/** What Discord's page renders instead: the list, or the original when replacing is off. */
function Replacement({ original, props }: { original: any; props: any }) {
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	return s.replace ? <BlockedList /> : createElement(original, props)
}

// ---- finding Discord's page ----

let cleanupFn: ((undo: () => void) => void) | undefined

function consider(path: string) {
	if (!/block/i.test(path)) return
	if (!seen.includes(path)) seen.push(path)
	// Not a screen that also lists ignored people: that would hide them.
	if (!PAGE.test(path) || NOT_PAGE.test(path) || /ignor/i.test(path) || taken.includes(path)) return
	const mod = lookupModuleWithImportedPath<any>(path)?.[0]
	if (typeof mod?.default !== 'function') return
	taken.push(path)
	cleanupFn?.(
		instead(mod, 'default', (args: any[], orig: any) => <Replacement original={orig} props={args?.[0]} />),
	)
}

function SettingsPage() {
	const { Stack, Text, TableRowGroup, TableSwitchRow, TableRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	return (
		<View style={{ flex: 1 }}>
			<View style={{ padding: 16, paddingBottom: 0 }}>
				<Stack spacing={12}>
					<TableRowGroup>
						<TableSwitchRow
							label="Replace Discord's Blocked page"
							subLabel="Settings › Content & Social › Blocked shows this list instead. Off: Discord's own page."
							value={s.replace}
							onValueChange={(replace: boolean) => storage?.set?.({ ...s, replace }, true)}
						/>
						<TableRow
							label="Found"
							subLabel={
								taken.length
									? taken.join('\n')
									: "Not yet: open Discord's Blocked page once. (The list below works either way.)"
							}
						/>
					</TableRowGroup>
					{seen.length > taken.length ? (
						<Text variant="text-xs/medium" color="text-muted">
							Other block screens seen: {seen.filter(p => !taken.includes(p)).join(', ')}
						</Text>
					) : null}
				</Stack>
			</View>
			<BlockedList />
		</View>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanupFn = undo => cleanup(undo)
		// Each module as Discord loads it.
		cleanup(
			getModuleWithImportedPath<any>(PROFILE_SHEET, mod => {
				if (typeof mod?.default === 'function') profileSheet = mod.default
			}),
			() => {
				profileSheet = undefined
			},
		)
		cleanup(
			onModuleFinishedImporting((_id: unknown, path: string) => {
				try {
					consider(path)
				} catch {}
			}),
		)
		cleanup(() => {
			taken.length = 0
			seen.length = 0
			cleanupFn = undefined
			storage = undefined
		})
	},
	SettingsComponent: SettingsPage,
})
