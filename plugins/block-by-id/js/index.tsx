import {
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched } from '@valenced/discord/flux'
import {
	onSettingsModulesLoaded,
	refreshSettings,
	registerSettingsItem,
} from '@valenced/discord/modules/settings'
import {
	getModuleWithImportedPath,
	lookupModuleWithImportedPath,
} from '@valenced/discord/utils/modules/finders'
import { ReactNavigationNative } from '@valenced/externals/react-navigation'
import { useEffect, useMemo, useState } from 'react'
import {
	ActivityIndicator,
	DeviceEventEmitter,
	FlatList,
	Image,
	Pressable,
	ScrollView,
	View,
} from 'react-native'
import { checkFriends, onRelationshipRemove } from './friends'
import { matchScore, normalize } from './fuzzy'
import {
	blockedOnAccount,
	blockUser,
	currentUserId,
	errorMessage,
	fetchUserInfo,
	findByName,
	ignoreUser,
	isBlocked,
	isCurrentUser,
	isFriend,
	isIgnored,
	knownUserInfo,
	ownAccountIds,
	parseNameQuery,
	parseUserId,
	subscribeRelationships,
	toUserInfo,
	unblockUser,
	unignoreUser,
} from './relationships'
import { loadRemembered } from './remembered'
import { describeResult, syncAccount } from './sync'
import type { PluginApi } from '@valenced/plugins/types'
import type { FriendsState, FriendsStorage, LostFriend } from './friends'
import type {
	ExtraPerson,
	NameMatches,
	NameQuery,
	UserInfo,
} from './relationships'
import type { RememberedPerson } from './remembered'
import type { SyncedMap } from './sync'

interface BlockedEntry {
	id: string
	/** Name at the time of blocking (the ID if it couldn't be looked up). */
	label: string
	/** Profile picture at the time of blocking. */
	avatarUrl?: string
	/** Unix time in milliseconds. */
	blockedAt: number
}

interface Settings extends FriendsState {
	history: BlockedEntry[]
	/** Block everyone on the list on every account you switch to. */
	syncAcrossAccounts?: boolean
	/** Per account: list entries already checked there. */
	synced?: SyncedMap
	/** Taken off the list with ✕: not added back from Discord's blocks. */
	removed?: string[]
}

type Api = PluginApi<{ jsonStorage: Settings }>

const ALERT_KEY = 'block-by-id-confirm'

function toast(text: string, variant: 'default' | 'success' | 'critical') {
	ToastActionCreators.open('block-by-id', { text, variant })
}

/** Writes some settings, keeping the rest. */
async function save(api: Api, patch: (current: Settings) => Partial<Settings>) {
	const stored = await api.jsonStorage.get()
	const current = { ...stored, history: stored?.history ?? [] }
	await api.jsonStorage.set({ ...current, ...patch(current) }, true)
}

async function addToHistory(api: Api, entry: BlockedEntry) {
	await save(api, ({ history, removed = [] }) => ({
		history: [entry, ...history.filter(e => e.id !== entry.id)],
		removed: removed.filter(id => id !== entry.id),
	}))
}

async function removeFromHistory(api: Api, id: string) {
	// Also forget it per account, so re-adding it applies everywhere again.
	await save(api, ({ history, synced = {}, removed = [] }) => ({
		history: history.filter(e => e.id !== id),
		removed: [...new Set([...removed, id])],
		synced: Object.fromEntries(
			Object.entries(synced).map(([account, ids]) => [
				account,
				ids.filter(i => i !== id),
			]),
		),
	}))
}

// ---- People blocked outside the plugin -------------------------------------

/**
 * Adds everyone the current account has blocked (from Discord's own menus, other apps, before
 * the plugin) to the list, with when they were blocked if Discord knows. Not added back: anyone
 * taken off the list with ✕, and your own accounts.
 */
async function importBlocked(api: Api): Promise<number> {
	const account = currentUserId()
	if (!account) return 0
	const blocked = blockedOnAccount()
	if (!blocked.length) return 0
	const own = new Set([account, ...ownAccountIds()])
	let added = 0
	await save(api, ({ history, removed = [], synced = {} }) => {
		const skip = new Set([...history.map(e => e.id), ...removed, ...own])
		const fresh: BlockedEntry[] = blocked
			.filter(b => !skip.has(b.id))
			.map(b => {
				const user = knownUserInfo(b.id)
				return {
					id: b.id,
					label: user?.name ?? b.id,
					avatarUrl: user?.avatarUrl,
					blockedAt: b.since ?? Date.now(),
				}
			})
		added = fresh.length
		if (!fresh.length) return {}
		return {
			history: [...history, ...fresh].sort((a, b) => b.blockedAt - a.blockedAt),
			// Already blocked here: nothing for this account to do.
			synced: {
				...synced,
				[account]: [
					...new Set([...(synced[account] ?? []), ...fresh.map(e => e.id)]),
				],
			},
		}
	})
	return added
}

function scheduleImport(api: Api, delayMs: number) {
	const timer = setTimeout(() => {
		timers.delete(timer)
		if (stopped) return
		importBlocked(api)
			.then(n => n && api.logger.log(`Added ${n} blocked user(s) from Discord`))
			.catch(e => api.logger.error('Adding blocked users failed', e))
	}, delayMs)
	timers.add(timer)
}

// ---- Applying the list on other accounts -----------------------------------

let stopped = true
let running = false
let rerun = false
const timers = new Set<ReturnType<typeof setTimeout>>()

async function runSync(api: Api, manual: boolean) {
	if (stopped) return
	if (!manual && (await api.jsonStorage.get()).syncAcrossAccounts !== true)
		return
	if (running) {
		rerun = true
		return
	}
	running = true
	try {
		const result = await syncAccount({
			listIds: async () =>
				((await api.jsonStorage.get()).history ?? []).map(e => e.id),
			getSynced: async () => (await api.jsonStorage.get()).synced ?? {},
			saveSynced: synced => save(api, () => ({ synced })),
			isStopped: () => stopped,
		})
		if (result) {
			api.logger.log(
				`Account sync for ${result.accountId}: blocked ${result.blocked.length}, already ${result.alreadyBlocked}, friends skipped ${result.skippedFriends.length}, failed ${result.failed.length}`,
			)
			for (const f of result.failed)
				api.logger.warn(`Couldn't block ${f.id}: ${f.error}`)
			const text = describeResult(result, manual)
			if (text && !result.interrupted)
				toast(text, result.failed.length ? 'critical' : 'success')
		}
	} catch (e) {
		api.logger.error('Account sync failed', e)
		if (manual) toast(`Couldn't check: ${errorMessage(e)}`, 'critical')
	} finally {
		running = false
		if (rerun) {
			rerun = false
			schedule(api, 0)
		}
	}
}

/** Runs the sync after Discord has had time to load the account's relationships. */
function schedule(api: Api, delayMs: number) {
	const timer = setTimeout(() => {
		timers.delete(timer)
		runSync(api, false)
	}, delayMs)
	timers.add(timer)
}

// ---- Lost friends -------------------------------------------------------------

const friendsStorage = (api: Api): FriendsStorage => ({
	get: () => api.jsonStorage.get(),
	update: patch => save(api, current => patch(current)),
})

/** Compares the account's friends with the saved list, after Discord has had time to load them. */
function scheduleFriends(api: Api, delayMs: number) {
	const timer = setTimeout(() => {
		timers.delete(timer)
		if (stopped) return
		checkFriends(friendsStorage(api))
			.then(n => n && api.logger.log(`${n} friend(s) lost since last time`))
			.catch(e => api.logger.error('Friends check failed', e))
	}, delayMs)
	timers.add(timer)
}

/** `undefined` while loading, `null` if the user couldn't be found. */
function useUserInfo(id: string | null) {
	const [info, setInfo] = useState<{ id: string; user: UserInfo | null }>()

	useEffect(() => {
		if (!id) return
		let active = true
		fetchUserInfo(id).then(user => active && setInfo({ id, user }))
		return () => {
			active = false
		}
	}, [id])

	return id && info?.id === id ? info.user : undefined
}

/**
 * Discord's own profile sheet for a user (the one a tap on someone's picture in chat opens).
 * Discord loads it the first time a profile is opened, and a plugin can only reach it after that
 * (an imported-path lookup sees loaded modules only). Until then, the profile link
 * (https://discord.com/users/<id>) is handed straight to Discord's own deep-link handler, the
 * listener for links Android opens Discord with ("url" events), without going through Android, so
 * no browser is involved. (Linking.openURL with discord://-/users/ was refused on 1.3.4.) A wait
 * started with the plugin picks the sheet up as soon as Discord loads it.
 */
const PROFILE_SHEET =
	'modules/user_profile/native/showUserProfileActionSheet.tsx'
let profileSheet: ((options: { userId: string }) => void) | undefined
function sheetNow() {
	if (profileSheet) return profileSheet
	try {
		const show = lookupModuleWithImportedPath<any>(PROFILE_SHEET)?.[0]?.default
		if (typeof show === 'function') profileSheet = show
	} catch {}
	return profileSheet
}
function openProfile(userId: string) {
	const show = sheetNow()
	if (show) {
		try {
			return void show({ userId })
		} catch {}
	}
	try {
		DeviceEventEmitter.emit('url', {
			url: `https://discord.com/users/${userId}`,
		})
		if (!hinted) {
			hinted = true
			toast(
				"If no profile opens, open anyone's profile in chat once, then try again",
				'default',
			)
		}
	} catch {
		toast("Couldn't open the profile", 'critical')
	}
}
let hinted = false

/** A profile picture; with [userId], tapping it opens their profile. */
function Avatar({
	url,
	size,
	userId,
}: {
	url?: string
	size: number
	userId?: string
}) {
	if (!url) return null
	const image = (
		<Image
			source={{ uri: url }}
			style={{ width: size, height: size, borderRadius: size / 2 }}
		/>
	)
	if (!userId) return image
	return (
		<Pressable
			onPress={() => openProfile(userId)}
			hitSlop={6}
			accessibilityRole="button"
			accessibilityLabel="Open profile"
		>
			{image}
		</Pressable>
	)
}

/** People found for [query], after a short pause in typing; `undefined` while searching. */
function useNameSearch(query: NameQuery | null, extra: ExtraPerson[]) {
	const text = query?.text ?? null
	const [found, setFound] = useState<{ text: string; matches: NameMatches }>()
	useEffect(() => {
		if (!query) return
		let active = true
		const timer = setTimeout(() => {
			findByName(query, extra, () => !active).then(
				matches => active && setFound({ text: query.text, matches }),
				() =>
					active && setFound({ text: query.text, matches: { similar: [] } }),
			)
		}, 400)
		return () => {
			active = false
			clearTimeout(timer)
		}
	}, [text])
	return text && found?.text === text ? found.matches : undefined
}

/** Lost friends, newest first, once each (they may be lost on several accounts). */
function lostPeople(settings: Settings | undefined): LostFriend[] {
	const seen = new Set<string>()
	return (settings?.lostFriends ?? []).filter(l =>
		seen.has(l.id) ? false : (seen.add(l.id), true),
	)
}

/** Someone in the People list. */
interface Person {
	id: string
	name: string
	username: string
	avatarUrl: string
	/** "Lost friend", "Not your friend now", "Blocked", or empty. */
	status: string
	/** Where they were met: "Friends", "DMs", group DM and server names. */
	where: string[]
	/** When they were lost or last seen (Unix ms), 0 if unknown. */
	at: number
	/** Was your friend and isn't now. */
	lost: boolean
	/** For the filter: name and username, and [where], normalized. */
	nameKeys: string[]
	whereKeys: string[]
}

/** Everything I Remember You saved, read once each time the page opens. */
function useRemembered() {
	const [people, setPeople] = useState<RememberedPerson[] | null>()
	useEffect(() => {
		let active = true
		loadRemembered().then(
			p => active && setPeople(p ?? null),
			() => active && setPeople(null),
		)
		return () => {
			active = false
		}
	}, [])
	return people
}

const dayOf = (ms: number) => (ms ? new Date(ms).toLocaleDateString() : '')

/**
 * The People list: friends you lost (the plugin's own record, and anyone in I Remember You's
 * Friends group who isn't your friend now) and everyone I Remember You saved.
 */
function peopleOf(
	lost: LostFriend[],
	remembered: RememberedPerson[] | null | undefined,
): Person[] {
	const me = currentUserId()
	const own = new Set(ownAccountIds())
	const saved = new Map((remembered ?? []).map(r => [r.id, r]))
	const out = new Map<string, Person>()
	const add = (p: Omit<Person, 'nameKeys' | 'whereKeys'>) =>
		out.set(p.id, {
			...p,
			nameKeys: [normalize(p.name), normalize(p.username)],
			whereKeys: p.where.map(normalize),
		})
	for (const l of lost) {
		if (isBlocked(l.id)) continue
		add({
			id: l.id,
			name: l.name,
			username: l.username,
			avatarUrl: toUserInfo(l).avatarUrl,
			status: 'Lost friend',
			// Where I Remember You met them, if it did.
			where: saved.get(l.id)?.where ?? [],
			at: l.at,
			lost: true,
		})
	}
	for (const r of remembered ?? []) {
		if (out.has(r.id) || r.id === me || own.has(r.id)) continue
		const known = knownUserInfo(r.id)
		const lostNow = r.wasFriend && !isFriend(r.id)
		const blocked = isBlocked(r.id)
		add({
			id: r.id,
			name: known?.name ?? r.tag,
			username: known?.username ?? r.username,
			avatarUrl:
				known?.avatarUrl ??
				r.iconURL ??
				toUserInfo({ id: r.id, username: r.username }).avatarUrl,
			status: blocked ? 'Blocked' : lostNow ? 'Not your friend now' : '',
			where: r.where,
			at: r.seenAt,
			lost: lostNow && !blocked,
		})
	}
	return [...out.values()]
}

/** [people] matching [query] loosely by name, username or where they were met, best first. */
function filterPeople(people: Person[], query: string): Person[] {
	const q = normalize(query)
	if (!q) return people
	const scored: Array<[number, number, Person]> = []
	people.forEach((p, i) => {
		const byName = matchScore(q, p.nameKeys)
		const byWhere = matchScore(q, p.whereKeys)
		// A name match ranks a little above the same match on a server.
		const score =
			byName >= 0 && (byWhere < 0 || byName <= byWhere)
				? byName
				: byWhere >= 0
					? byWhere + 0.5
					: -1
		if (score >= 0) scored.push([score, i, p])
	})
	scored.sort((a, b) => a[0] - b[0] || a[1] - b[1])
	return scored.map(([, , p]) => p)
}

/** The row's second line; with a filter, the places it matched come first. */
function detailOf(p: Person, query: string): string {
	const q = normalize(query)
	const where = q
		? [...p.where].sort(
				(a, b) =>
					Number(matchScore(q, [normalize(b)]) >= 0) -
					Number(matchScore(q, [normalize(a)]) >= 0),
			)
		: p.where
	const places =
		where.slice(0, 2).join(', ') +
		(where.length > 2 ? ` +${where.length - 2}` : '')
	return [p.status, places, p.at ? dayOf(p.at) : ''].filter(Boolean).join(' · ')
}

// ---- The People page ---------------------------------------------------------

/**
 * People is a page of its own (registered like Pronouns+'s pages: registerSettingsItem with a
 * route, opened with navigation.navigate), not a list inside the settings page: a scrolling
 * list inside a scrolling page made Android scroll the page up and down by itself.
 */
const PEOPLE_ROUTE = 'ketsuyumi.block-by-id.people'

/** The running plugin's API, for the People page (Discord renders it, not the plugin). */
let currentApi: Api | undefined

function registerPeoplePage(): () => void {
	let unregister: () => void = () => {}
	const unsubscribe = onSettingsModulesLoaded(() => {
		unregister = registerSettingsItem(PEOPLE_ROUTE, {
			parent: null,
			type: 'route',
			useTitle: () => 'People',
			screen: { route: PEOPLE_ROUTE, getComponent: () => PeoplePage },
		} as any)
		refreshSettings()
	})
	return () => {
		unsubscribe()
		unregister()
		refreshSettings()
	}
}

/** Everyone in the People list, kept while nothing they're made from changes. */
function usePeople(settings: Settings | undefined) {
	const remembered = useRemembered()
	const lostFriends = settings?.lostFriends
	const people = useMemo(
		() => peopleOf(lostPeople(settings), remembered),
		[lostFriends, remembered],
	)
	return { people, remembered }
}

function PeoplePage() {
	const { Stack, Button, Text, TextInput, TableRow } = Design
	const api = currentApi
	const settings = api?.jsonStorage.use()
	const { people, remembered } = usePeople(settings)
	const [tab, setTab] = useState<'lost' | 'all'>('lost')
	const [filter, setFilter] = useState('')
	const lostOnes = useMemo(() => people.filter(p => p.lost), [people])
	const shown = useMemo(
		() => filterPeople(tab === 'lost' ? lostOnes : people, filter),
		[tab, filter, people, lostOnes],
	)

	if (!api)
		return (
			<Text variant="text-md/medium" style={{ padding: 16 }}>
				Turn Block by ID on to see people here.
			</Text>
		)

	const pick = (p: Person) => {
		if (isBlocked(p.id)) return toast(`${p.name} is already blocked`, 'default')
		confirmBlock(api, p.id, {
			id: p.id,
			name: p.name,
			username: p.username,
			avatarUrl: p.avatarUrl,
		})
	}

	return (
		<View style={{ flex: 1 }}>
			<Stack spacing={12} style={{ padding: 16, paddingBottom: 8 }}>
				<Text variant="text-sm/medium" color="text-muted">
					{remembered === null
						? "Lost friends: friends who stopped being friends since Block by ID 1.5.0. Install I Remember You (MarkLong0467) to also see everyone you've talked to and friends from before. Tap someone to block them."
						: "Lost friends: friends who aren't anymore. Everyone: people I Remember You saved (friends, DMs, people you replied to, server owners and members of servers you own). Tap someone to block them."}
				</Text>
				<Stack direction="horizontal" spacing={8}>
					<Button
						text={`Lost friends (${lostOnes.length})`}
						size="sm"
						variant={tab === 'lost' ? 'primary' : 'secondary'}
						onPress={() => setTab('lost')}
					/>
					<Button
						text={`Everyone (${people.length})`}
						size="sm"
						variant={tab === 'all' ? 'primary' : 'secondary'}
						onPress={() => setTab('all')}
					/>
				</Stack>
				<TextInput
					placeholder="Filter by name or server"
					value={filter}
					onChange={setFilter}
					isClearable
				/>
			</Stack>
			<FlatList
				data={shown}
				keyExtractor={(p: Person) => p.id}
				style={{ flex: 1 }}
				contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
				keyboardShouldPersistTaps="handled"
				initialNumToRender={15}
				windowSize={9}
				renderItem={({ item }: { item: Person }) => (
					<TableRow
						label={item.name}
						subLabel={`@${item.username} · ${detailOf(item, filter)}`}
						icon={<Avatar url={item.avatarUrl} size={32} userId={item.id} />}
						onPress={() => pick(item)}
						arrow
					/>
				)}
				ListEmptyComponent={
					<Text variant="text-sm/medium" color="text-muted">
						{remembered === undefined
							? 'Loading…'
							: filter.trim()
								? 'No one matches.'
								: tab === 'lost'
									? 'No lost friends yet.'
									: 'No one saved yet.'}
					</Text>
				}
			/>
		</View>
	)
}

/** Others found by name: tap one to pick them. */
function Suggestions({
	users,
	onPick,
}: {
	users: UserInfo[]
	onPick(id: string): void
}) {
	const { TableRowGroup, TableRow } = Design
	return (
		<TableRowGroup title="Did you mean">
			{users.map(u => (
				<TableRow
					key={u.id}
					label={u.name}
					subLabel={`@${u.username}`}
					icon={<Avatar url={u.avatarUrl} size={32} />}
					onPress={() => onPick(u.id)}
					arrow
				/>
			))}
		</TableRowGroup>
	)
}

const nameOf = (id: string, user?: UserInfo | null) =>
	user ? `${user.name} (@${user.username})` : id

async function doBlock(api: Api, id: string, user: UserInfo | null) {
	const label = user?.name ?? id
	try {
		await blockUser(id)
		await addToHistory(api, {
			id,
			label,
			avatarUrl: user?.avatarUrl,
			blockedAt: Date.now(),
		})
		await markChecked(api, id)
		toast(`Blocked ${label}`, 'success')
	} catch (e) {
		api.logger.error(`Failed to block ${id}`, e)
		toast(`Couldn't block: ${errorMessage(e)}`, 'critical')
	}
}

/** Records that this account has dealt with `id`, so automatic mode leaves it alone. */
async function markChecked(api: Api, id: string) {
	const account = currentUserId()
	if (!account) return
	await save(api, ({ synced = {} }) => ({
		synced: {
			...synced,
			[account]: [...new Set([...(synced[account] ?? []), id])],
		},
	}))
}

/** Blocks someone already on the list, on the current account. */
async function doBlockHere(api: Api, id: string, label: string) {
	try {
		await blockUser(id)
		await markChecked(api, id)
		toast(`Blocked ${label} on this account`, 'success')
	} catch (e) {
		api.logger.error(`Failed to block ${id}`, e)
		toast(`Couldn't block: ${errorMessage(e)}`, 'critical')
	}
}

/** Unblocks on the current account only; they stay on the list for other accounts. */
async function doUnblock(api: Api, id: string, label: string) {
	try {
		await unblockUser(id)
		await markChecked(api, id)
		toast(`Unblocked ${label} on this account`, 'success')
	} catch (e) {
		api.logger.error(`Failed to unblock ${id}`, e)
		toast(`Couldn't unblock: ${errorMessage(e)}`, 'critical')
	}
}

function confirmBlock(api: Api, id: string, user: UserInfo | null) {
	const { AlertModal, AlertActionButton, Stack } = Design
	const label = nameOf(id, user)

	AlertActionCreators.openAlert(
		ALERT_KEY,
		<AlertModal
			title="Block user?"
			content={`${label}${label === id ? '' : `\nID: ${id}`}\n\nThey won't be able to message you, and their messages will be hidden.`}
			actions={
				<Stack>
					<AlertActionButton
						text="Block"
						variant="destructive"
						onPress={() => doBlock(api, id, user)}
					/>
					<AlertActionButton text="Cancel" variant="secondary" />
				</Stack>
			}
		/>,
	)
}

function UserPreview({ user }: { user: UserInfo | null | undefined }) {
	const { Card, Stack, Text } = Design
	return (
		<Card>
			<Stack direction="horizontal" spacing={12} align="center">
				{user ? (
					<Avatar url={user.avatarUrl} size={48} userId={user.id} />
				) : null}
				<Stack spacing={2} style={{ flex: 1 }}>
					<Text variant="text-md/semibold">
						{user === undefined
							? 'Looking up user…'
							: user
								? user.name
								: "Couldn't find this user"}
					</Text>
					{user ? (
						<Text variant="text-sm/medium" color="text-muted">
							@{user.username}
						</Text>
					) : null}
				</Stack>
			</Stack>
		</Card>
	)
}

/** Block / ignore status of `id` on the current account, kept up to date. */
function useRelationship(id: string) {
	const read = () => ({ blocked: isBlocked(id), ignored: isIgnored(id) })
	const [state, setState] = useState(read)
	useEffect(() => {
		const update = () => setState(read())
		update()
		return subscribeRelationships(update)
	}, [id])
	return state
}

async function doToggleIgnore(
	api: Api,
	id: string,
	label: string,
	ignored: boolean,
) {
	try {
		if (ignored) await unignoreUser(id)
		else await ignoreUser(id)
		toast(
			`${ignored ? 'Stopped ignoring' : 'Ignoring'} ${label} on this account`,
			'success',
		)
	} catch (e) {
		api.logger.error(`Failed to ${ignored ? 'unignore' : 'ignore'} ${id}`, e)
		toast(
			`Couldn't ${ignored ? 'unignore' : 'ignore'}: ${errorMessage(e)}`,
			'critical',
		)
	}
}

/** Small round ✕ that takes someone off the list. */
function RemoveButton({
	onPress,
	disabled,
}: {
	onPress(): void
	disabled: boolean
}) {
	const { Text } = Design
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel="Remove from list"
			hitSlop={8}
			disabled={disabled}
			onPress={onPress}
			style={{
				width: 28,
				height: 28,
				borderRadius: 14,
				alignItems: 'center',
				justifyContent: 'center',
				backgroundColor: 'rgba(255, 255, 255, 0.08)',
				opacity: disabled ? 0.5 : 1,
			}}
		>
			<Text variant="text-sm/bold" color="text-muted">
				✕
			</Text>
		</Pressable>
	)
}

function BlockedRow({ api, entry }: { api: Api; entry: BlockedEntry }) {
	const { TableRow, Button, Stack } = Design
	const user = useUserInfo(entry.id)
	const { blocked, ignored } = useRelationship(entry.id)
	const [busy, setBusy] = useState<'block' | 'ignore' | 'remove' | null>(null)
	const name = user?.name ?? (entry.label !== entry.id ? entry.label : entry.id)
	const run = async (
		kind: 'block' | 'ignore' | 'remove',
		action: () => Promise<void>,
	) => {
		setBusy(kind)
		await action()
		setBusy(null)
	}

	return (
		<TableRow
			label={name}
			subLabel={`${user ? `@${user.username} · ` : ''}${entry.id} · ${new Date(entry.blockedAt).toLocaleDateString()}`}
			icon={
				<Avatar
					url={user?.avatarUrl ?? entry.avatarUrl}
					size={40}
					userId={entry.id}
				/>
			}
			trailing={
				blocked ? (
					<Button
						text="Unblock"
						size="sm"
						variant="secondary"
						loading={busy === 'block'}
						onPress={() => run('block', () => doUnblock(api, entry.id, name))}
					/>
				) : (
					<Stack
						direction="horizontal"
						spacing={6}
						align="center"
						style={{ width: 'auto' }}
					>
						<RemoveButton
							disabled={!!busy}
							onPress={() =>
								run('remove', async () => {
									await removeFromHistory(api, entry.id)
									toast(`Removed ${name} from your list`, 'default')
								})
							}
						/>
						<Button
							text={ignored ? 'Unignore' : 'Ignore'}
							size="sm"
							variant="secondary"
							disabled={!!busy && busy !== 'ignore'}
							loading={busy === 'ignore'}
							onPress={() =>
								run('ignore', () =>
									doToggleIgnore(api, entry.id, name, ignored),
								)
							}
						/>
						<Button
							text="Block"
							size="sm"
							variant="destructive"
							disabled={!!busy && busy !== 'block'}
							loading={busy === 'block'}
							onPress={() =>
								run('block', () => doBlockHere(api, entry.id, name))
							}
						/>
					</Stack>
				)
			}
		/>
	)
}

function SettingsPage({ api }: { api: Api }) {
	const {
		Stack,
		Text,
		TextInput,
		Button,
		TableRowGroup,
		TableRow,
		TableSwitchRow,
	} = Design
	const settings = api.jsonStorage.use()
	const [input, setInput] = useState('')
	// Someone tapped in the "Did you mean" list.
	const [picked, setPicked] = useState<string | null>(null)

	const { people } = usePeople(settings)
	const navigation = ReactNavigationNative.useNavigation() as {
		navigate(route: string): void
	}
	const typedId = parseUserId(input)
	const query = typedId ? null : parseNameQuery(input)
	const search = useNameSearch(query, people)
	const id = typedId ?? picked ?? search?.exact?.id ?? null
	const looked = useUserInfo(id)
	// Someone only the plugin knows (a lost friend, someone I Remember You saved): what it saved,
	// if Discord can't say.
	const saved: UserInfo | undefined = (() => {
		if (!id) return undefined
		if (search?.exact?.id === id) return search.exact
		const p = people.find(x => x.id === id)
		return p
			? { id: p.id, name: p.name, username: p.username, avatarUrl: p.avatarUrl }
			: search?.similar.find(x => x.id === id)
	})()
	const user = looked ?? saved ?? looked
	const searching = !!query && !search
	const notFound =
		!!query && !!search && !search.exact && !search.similar.length
	const error =
		input.trim() && !typedId && !query
			? 'Type at least 2 characters of a name or username, or a user ID'
			: notFound
				? `No one called "${input.trim()}" among people you share a server, DM or friends list with, or lost friends. Use their ID instead.`
				: id && isCurrentUser(id)
					? "You can't block yourself"
					: id && isBlocked(id)
						? 'This user is already blocked'
						: undefined
	const suggestions =
		query && search && !search.exact && !picked ? search.similar : []

	const history = settings?.history ?? []
	const [checking, setChecking] = useState(false)

	return (
		<ScrollView
			style={{ flex: 1 }}
			contentContainerStyle={{ padding: 16 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={24}>
				<Stack spacing={12}>
					<TextInput
						label="Name, username or user ID"
						placeholder="Name, @username or 123456789012345678"
						value={input}
						onChange={(v: string) => {
							setInput(v)
							setPicked(null)
						}}
						isClearable
						status={error ? 'error' : 'default'}
						errorMessage={error}
						description={
							searching
								? `Looking for "${input.trim()}"…`
								: id || suggestions.length
									? undefined
									: 'Type their name or username to find people you share a server, DM or friends list with, or lost friends. For anyone else, paste their ID (turn on Developer Mode, then long-press them and copy their ID).'
						}
					/>
					{id && !error ? <UserPreview user={user} /> : null}
					{suggestions.length ? (
						<Suggestions users={suggestions} onPick={setPicked} />
					) : null}
					<Button
						text="Block"
						variant="destructive"
						disabled={!id || !!error}
						onPress={() => {
							if (!id) return
							confirmBlock(api, id, user ?? null)
							setInput('')
							setPicked(null)
						}}
					/>
				</Stack>

				<TableRowGroup title="People">
					<TableRow
						label="Lost friends and people you remember"
						subLabel={`${people.filter(p => p.lost).length} lost friend(s) · ${people.length} in all. Tap one there to block them.`}
						onPress={() => navigation.navigate(PEOPLE_ROUTE)}
						arrow
					/>
				</TableRowGroup>

				<TableRowGroup title="Other accounts">
					<TableSwitchRow
						label="Block automatically on every account"
						subLabel="When you switch accounts, block anyone on this list that account hasn't blocked yet. Each person is checked once per account, and friends are skipped. Off: use the Block buttons below."
						value={settings?.syncAcrossAccounts === true}
						onValueChange={(on: boolean) =>
							save(api, () => ({ syncAcrossAccounts: on }))
						}
					/>
					<TableRow
						label="Block everyone missing on this account"
						subLabel={
							currentUserId()
								? undefined
								: 'Not logged in to an account right now'
						}
						disabled={checking || !currentUserId()}
						onPress={async () => {
							setChecking(true)
							await runSync(api, true)
							setChecking(false)
						}}
						trailing={checking ? <ActivityIndicator /> : <TableRow.Arrow />}
					/>
				</TableRowGroup>

				{history.length ? (
					<TableRowGroup
						title="Your block list"
						description="Everyone you block here, and everyone already blocked on your accounts (from Discord's own menus too). Buttons show this account: Unblock if they're blocked here, Block if not. Unblocking keeps them on the list for your other accounts."
					>
						{history.map(entry => (
							<BlockedRow key={entry.id} api={api} entry={entry} />
						))}
					</TableRowGroup>
				) : (
					<Text variant="text-sm/medium" color="text-muted">
						Users you block, here or in Discord, will be listed here, so you can
						unblock them later.
					</Text>
				)}
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: {
		load: true,
		default: { history: [] },
	},
	start(api) {
		stopped = false
		currentApi = api
		api.cleanup(registerPeoplePage(), () => {
			currentApi = undefined
		})
		api.logger.log('Block by ID started')
		api.cleanup(
			// Discord's profile sheet, as soon as Discord loads it (see openProfile).
			getModuleWithImportedPath<any>(PROFILE_SHEET, mod => {
				if (typeof mod?.default === 'function') profileSheet = mod.default
			}),
			() => {
				profileSheet = undefined
			},
			// Fires when an account connects: app start, reconnects, account switches.
			onFluxEventDispatched('CONNECTION_OPEN', payload => {
				// Before the sync, so people already blocked here count as done.
				scheduleImport(api, 3500)
				schedule(api, 4000)
				scheduleFriends(api, 5000)
				return payload
			}),
			// Seen before Discord's store drops them, so it's still known they were a friend.
			onFluxEventDispatched('RELATIONSHIP_REMOVE', payload => {
				try {
					onRelationshipRemove(friendsStorage(api), payload)
				} catch {}
				return payload
			}),
			// A new friend: saved in the list. Someone blocked in Discord's menus: added to it.
			onFluxEventDispatched('RELATIONSHIP_ADD', payload => {
				scheduleFriends(api, 2000)
				if (payload?.relationship?.type === 2) scheduleImport(api, 1500)
				return payload
			}),
			() => {
				stopped = true
				for (const t of timers) clearTimeout(t)
				timers.clear()
			},
		)
		// Started while already logged in (e.g. just enabled).
		if (currentUserId()) {
			scheduleImport(api, 1000)
			schedule(api, 4000)
			scheduleFriends(api, 5000)
		}
	},
	stop() {
		AlertActionCreators.dismissAlert(ALERT_KEY)
	},
	SettingsComponent: SettingsPage,
})
