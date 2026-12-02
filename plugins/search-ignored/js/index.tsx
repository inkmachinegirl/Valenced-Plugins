import { Dispatcher } from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { findModule } from './find'

/**
 * Search Ignored: Discord's message search shows messages from people you ignored.
 *
 * Discord marks a message as ignored when it's made from the server's data (message.ignored, from
 * RelationshipStore.isIgnoredForMessage, which asks isIgnored), and screens can also ask isIgnored
 * for an author while drawing. So isIgnored answers "no":
 * - while search results arrive (SEARCH_FINISH) and while the search store hands them out, so
 *   they're made and kept as normal messages;
 * - while the search screen is open, for the authors of the latest results only.
 * Results still marked ignored are handed out unmarked. Chats are left alone.
 */

const SEARCH_SCREEN =
	'modules/search/native/components/tabs/SearchTabsLayout.tsx'

/** Inside a search dispatch or a search store read: nobody is ignored. */
let inSearch = 0
/** Search screens open now. */
let screensOpen = 0
/** Authors of the latest search results. */
let authors = new Set<string>()

export const status = {
	searches: 0,
	ignoredShown: 0,
	screen: false,
	store: false,
	relationships: false,
}

/** Every message in a search payload (arrays of arrays: each hit with its context). */
function eachMessage(value: unknown, visit: (m: any) => void, depth = 0) {
	if (depth > 3 || value == null) return
	if (Array.isArray(value)) {
		for (const v of value) eachMessage(v, visit, depth + 1)
		return
	}
	if (typeof value === 'object' && (value as any).author) visit(value)
}

const rel = () => (Stores as any).RelationshipStore
/** Ignored, as Discord sees it without this plugin. */
let realIgnored: (id: string) => boolean = () => false

/** A search result without the ignored mark (Discord's records are immutable: set() copies). */
function unmarked(m: any): any {
	if (!m || typeof m !== 'object' || m.ignored !== true) return m
	status.ignoredShown++
	if (typeof m.set === 'function') {
		try {
			return m.set('ignored', false)
		} catch {}
	}
	const copy = Object.create(
		Object.getPrototypeOf(m),
		Object.getOwnPropertyDescriptors(m),
	)
	Object.defineProperty(copy, 'ignored', {
		value: false,
		enumerable: true,
		configurable: true,
		writable: true,
	})
	return copy
}

const cleaned = new WeakMap<object, any>()
function cleanResults(results: any): any {
	if (!Array.isArray(results)) return results
	const known = cleaned.get(results)
	if (known) return known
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
	cleaned.set(results, result)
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
		return () => {
			screensOpen--
		}
	}, [])
}

function SettingsPage() {
	const { TableRowGroup, TableRow } = Design as any
	const [, tick] = useState(0)
	useEffect(() => {
		const id = setInterval(() => tick(n => n + 1), 1000)
		return () => clearInterval(id)
	}, [])
	const yes = (v: boolean, what: string) =>
		v ? `Hooked` : `Not found yet (${what})`
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<TableRowGroup title="How it works">
				<TableRow
					label="Search shows ignored people's messages"
					subLabel="Only in search: your chats keep hiding them, and they stay ignored"
				/>
			</TableRowGroup>
			<TableRowGroup title="Status">
				<TableRow
					label="Ignored check"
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
					label="Search screen"
					subLabel={yes(status.screen, 'open search')}
				/>
				<TableRow
					label="This session"
					subLabel={`${status.searches} searches · ${status.ignoredShown} ignored messages shown · ${screensOpen ? 'search open' : 'search closed'}`}
				/>
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup }: any) {
		const store = rel()
		if (typeof store?.isIgnored === 'function') {
			status.relationships = true
			cleanup(
				instead(
					store,
					'isIgnored',
					function (this: unknown, args: any[], orig: any) {
						const ignored = Reflect.apply(orig, this, args)
						if (!ignored) return false
						if (inSearch > 0) return false
						const id = args[0]
						if (screensOpen > 0 && id != null && authors.has(String(id)))
							return false
						return ignored
					},
				),
			)
			realIgnored = (id: string) => {
				const saved = inSearch
				const open = screensOpen
				inSearch = 0
				screensOpen = 0
				try {
					return !!store.isIgnored(id)
				} finally {
					inSearch = saved
					screensOpen = open
				}
			}
		}

		// Results arriving: made as normal messages; their ignored authors remembered.
		cleanup(
			instead(
				Dispatcher as any,
				'dispatch',
				function (this: unknown, args: any[], orig: any) {
					const payload = args[0]
					if (payload?.type !== 'SEARCH_FINISH')
						return Reflect.apply(orig, this, args)
					try {
						status.searches++
						const next = new Set<string>()
						eachMessage(payload.messages, m => {
							const id = m?.author?.id
							if (id != null && realIgnored(String(id))) next.add(String(id))
						})
						authors = next
					} catch {}
					return withSearch(() => Reflect.apply(orig, this, args))
				},
			),
		)

		// The search store: read while nobody is ignored, and results handed out unmarked.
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

		// The search screen: while it's open, the latest results' authors aren't ignored.
		cleanup(
			findModule(SEARCH_SCREEN, [], (mod: any) => {
				if (status.screen) return
				const host =
					typeof mod?.default === 'function'
						? mod
						: mod?.default?.type
							? mod.default
							: undefined
				const key = typeof mod?.default === 'function' ? 'default' : 'type'
				if (!host || typeof host[key] !== 'function') return
				status.screen = true
				cleanup(
					instead(host, key, function (this: unknown, args: any[], orig: any) {
						useOpenScreen()
						return Reflect.apply(orig, this, args)
					}),
				)
			}),
		)

		cleanup(() => {
			inSearch = 0
			screensOpen = 0
			authors = new Set()
			try {
				rel()?.emitChange?.()
			} catch {}
		})
	},
	SettingsComponent: SettingsPage,
} as any)
