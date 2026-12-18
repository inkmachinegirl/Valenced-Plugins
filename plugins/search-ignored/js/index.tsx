import { Dispatcher } from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { findModule } from './find'
import { softInstead as instead } from './patch'

/**
 * Search Ignored: Discord's search finds people you ignored or blocked (the "from:" suggestions)
 * and shows their messages, while chats keep hiding them.
 *
 * Everything Discord asks about blocked / ignored people goes through RelationshipStore
 * (isBlocked, isIgnored, the per-message checks that call them, the ID lists and the
 * relationship type). While the search screen is open, and while search results arrive and are
 * read, those answer "nobody". Results still marked blocked / ignored are handed out unmarked.
 */

/** Search screens (Discord 356): the layout holding both, the "from:" suggestions, the results. */
const SEARCH_SCREENS = [
	'modules/search/native/components/layout/SearchScreenLayout.tsx',
	'modules/search/native/components/layout/autocomplete/AutocompleteScreen.tsx',
	'modules/search/native/components/tabs/SearchTabsLayout.tsx',
]
/** Search actions whose store work filters blocked / ignored people (mobile and desktop names). */
const SEARCH_ACTIONS = new Set([
	'SEARCH_MESSAGES_SUCCESS',
	'SEARCH_FINISH',
	'SEARCH_AUTOCOMPLETE_INITIALIZE',
	'SEARCH_AUTOCOMPLETE_QUERY_UPDATE',
])
const BLOCKED = 2

/** Inside a search dispatch or a search store read. */
let inSearch = 0
/** Search screens open now. */
let screensOpen = 0
/** Blocked people too, not only ignored (setting). */
let blockedToo = true
let storage: any

/** In search now: nobody is blocked / ignored. */
const free = () => inSearch > 0 || screensOpen > 0

export const status = {
	searches: 0,
	shown: 0,
	screens: new Set<string>(),
	store: false,
	relationships: false,
}

const rel = () => (Stores as any).RelationshipStore

/** Tells Discord to read blocked / ignored people again (lists made before are rebuilt). */
function refreshRelationships() {
	try {
		rel()?.emitChange?.()
	} catch {}
}

/** A search result without the ignored / blocked mark (Discord's records are immutable: set() copies). */
function unmarked(m: any): any {
	if (!m || typeof m !== 'object') return m
	const marks = ['ignored', ...(blockedToo ? ['blocked'] : [])].filter(
		k => m[k] === true,
	)
	if (!marks.length) return m
	status.shown++
	if (typeof m.set === 'function') {
		try {
			let out = m
			for (const k of marks) out = out.set(k, false)
			return out
		} catch {}
	}
	const copy = Object.create(
		Object.getPrototypeOf(m),
		Object.getOwnPropertyDescriptors(m),
	)
	for (const k of marks)
		Object.defineProperty(copy, k, {
			value: false,
			enumerable: true,
			configurable: true,
			writable: true,
		})
	return copy
}

const cleaned = new WeakMap<object, { blocked: boolean; out: any }>()
function cleanResults(results: any): any {
	if (!Array.isArray(results)) return results
	const known = cleaned.get(results)
	if (known && known.blocked === blockedToo) return known.out
	let changed = false
	const out = results.map(r => {
		if (Array.isArray(r)) {
			const inner = r.map(unmarked)
			if (inner.some((m, i) => m !== r[i])) {
				changed = true
				return inner
			}
			return r
		}
		const m = unmarked(r)
		if (m !== r) changed = true
		return m
	})
	const result = changed ? out : results
	cleaned.set(results, { blocked: blockedToo, out: result })
	return result
}

function withSearch<T>(run: () => T): T {
	inSearch++
	try {
		return run()
	} finally {
		inSearch--
	}
}

/** Counts the search screen as open while it's mounted (runs inside its render). */
function useOpenScreen() {
	useEffect(() => {
		screensOpen++
		refreshRelationships()
		return () => {
			screensOpen--
			setTimeout(refreshRelationships, 0)
		}
	}, [])
}

function SettingsPage() {
	const { TableRowGroup, TableRow, TableSwitchRow } = Design as any
	const [, tick] = useState(0)
	const [blocked, setBlocked] = useState(blockedToo)
	useEffect(() => {
		const id = setInterval(() => tick(n => n + 1), 1000)
		return () => clearInterval(id)
	}, [])
	const yes = (v: boolean, what: string) =>
		v ? 'Hooked' : `Not found yet (${what})`
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<TableRowGroup title="How it works">
				<TableRow
					label="Search finds people you ignored or blocked"
					subLabel={
						'In the "from:" suggestions and in the results. Only while search is open: your chats keep hiding them'
					}
				/>
				<TableSwitchRow
					label="Blocked people too"
					subLabel="Off: only people you ignored"
					value={blocked}
					onValueChange={(v: boolean) => {
						blockedToo = v
						setBlocked(v)
						storage?.set?.({ blocked: v }, true)
					}}
				/>
			</TableRowGroup>
			<TableRowGroup title="Status">
				<TableRow
					label="Blocked / ignored checks"
					subLabel={yes(
						status.relationships,
						"Discord's relationships weren't found",
					)}
				/>
				<TableRow
					label="Search results"
					subLabel={yes(status.store, 'search for something')}
				/>
				<TableRow
					label="Search screens"
					subLabel={
						status.screens.size
							? `${status.screens.size} of ${SEARCH_SCREENS.length} hooked`
							: 'Not found yet (open search)'
					}
				/>
				<TableRow
					label="This session"
					subLabel={`${status.searches} searches · ${status.shown} hidden messages shown`}
				/>
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin({
	jsonStorage: { load: true, default: { blocked: true } },
	start({ cleanup, jsonStorage }: any) {
		storage = jsonStorage
		blockedToo = jsonStorage?.cache?.blocked !== false
		// Hooked again on every start (turning the plugin off and on in one session).
		status.screens = new Set()
		status.store = false
		status.relationships = false

		const store = rel()
		if (typeof store?.isIgnored === 'function') {
			status.relationships = true
			/** [method, its answer in search, whether it's only about blocked people] */
			const answers: [string, (real: any, args: any[]) => any, boolean][] = [
				['isIgnored', () => false, false],
				['isBlocked', () => false, true],
				// Reads the relationship directly, not through isBlocked: hooked on its own.
				['isBlockedForMessage', () => false, true],
				['isIgnoredForMessage', () => false, false],
				// Only ignored people shown: the blocked checks (hooked) still answer as Discord does.
				[
					'isBlockedOrIgnored',
					(_, [id]) => !blockedToo && !!store.isBlocked(id),
					false,
				],
				[
					'isBlockedOrIgnoredForMessage',
					(_, [m]) => !blockedToo && !!store.isBlockedForMessage(m),
					false,
				],
				['getIgnoredIDs', () => [], false],
				['getBlockedIDs', () => [], true],
				[
					'getBlockedOrIgnoredIDs',
					real => (real instanceof Set ? new Set() : []),
					false,
				],
				['getRelationshipType', real => (real === BLOCKED ? 0 : real), true],
			]
			for (const [method, inSearchAnswer, onlyBlocked] of answers)
				if (typeof store[method] === 'function')
					cleanup(
						instead(
							store,
							method,
							function (this: unknown, args: any[], orig: any) {
								const real = Reflect.apply(orig, this, args)
								if (!free() || (onlyBlocked && !blockedToo)) return real
								// Only ignored people shown: the combined list keeps the blocked ones.
								if (method === 'getBlockedOrIgnoredIDs' && !blockedToo) {
									const blockedIds = new Set<string>(
										Reflect.apply(store.getBlockedIDs, store, []) ?? [],
									)
									const kept = [...(real as Iterable<string>)].filter(
										(id: string) => blockedIds.has(id),
									)
									return real instanceof Set ? new Set(kept) : kept
								}
								return inSearchAnswer(real, args)
							},
						),
					)
		}

		// Search store work (results arriving, suggestions rebuilt): nobody blocked / ignored.
		cleanup(
			instead(
				Dispatcher as any,
				'dispatch',
				function (this: unknown, args: any[], orig: any) {
					const type = args[0]?.type
					if (!SEARCH_ACTIONS.has(type)) return Reflect.apply(orig, this, args)
					if (type === 'SEARCH_MESSAGES_SUCCESS' || type === 'SEARCH_FINISH')
						status.searches++
					return withSearch(() => Reflect.apply(orig, this, args))
				},
			),
		)

		// The search store: read while nobody is blocked / ignored, results handed out unmarked.
		cleanup(
			getModules(
				(withProps as any)('getSearchResults'),
				(searchStore: any) => {
					if (
						typeof searchStore?.getSearchResults !== 'function' ||
						status.store
					)
						return
					status.store = true
					cleanup(
						instead(
							searchStore,
							'getSearchResults',
							function (this: unknown, args: any[], orig: any) {
								const res: any = withSearch(() =>
									Reflect.apply(orig, this, args),
								)
								try {
									if (Array.isArray(res)) return cleanResults(res)
									if (
										res &&
										typeof res === 'object' &&
										Array.isArray(res.results)
									) {
										const results = cleanResults(res.results)
										if (results === res.results) return res
										const copy = Object.create(
											Object.getPrototypeOf(res),
											Object.getOwnPropertyDescriptors(res),
										)
										Object.defineProperty(copy, 'results', {
											value: results,
											enumerable: true,
											configurable: true,
											writable: true,
										})
										return copy
									}
								} catch {}
								return res
							},
						),
					)
				},
				{ max: 1 } as any,
			) as any,
		)

		// The search screens: while drawing and while open, nobody is blocked / ignored.
		for (const path of SEARCH_SCREENS)
			cleanup(
				findModule(path, [], (mod: any) => {
					if (status.screens.has(path)) return
					const plain = typeof mod?.default === 'function'
					const host = plain
						? mod
						: mod?.default?.type
							? mod.default
							: undefined
					const key = plain ? 'default' : 'type'
					if (!host || typeof host[key] !== 'function') return
					status.screens.add(path)
					cleanup(
						instead(
							host,
							key,
							function (this: unknown, args: any[], orig: any) {
								useOpenScreen()
								return withSearch(() => Reflect.apply(orig, this, args))
							},
						),
					)
				}),
			)

		cleanup(() => {
			inSearch = 0
			screensOpen = 0
			storage = undefined
			refreshRelationships()
		})
	},
	SettingsComponent: SettingsPage,
} as any)
