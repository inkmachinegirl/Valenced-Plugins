/// <reference types="@valenced/types/hidden" />
import { getAssetIdByName } from '@valenced/assets'
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { readFile } from '@valenced/modules/native/fs'
import {
	getInternalPluginMeta,
	isPluginEnabled,
	isPluginInternal,
	isPluginPendingReload,
	isPluginPendingUpdate,
	pEmitter,
	pList,
} from '@valenced/plugins/_'
import * as repositories from '@valenced/plugins/_/repositories'
import { pluginStorageDirFor } from '@valenced/plugins/constants'
import { formatVersion, getPluginContributorName } from '@valenced/plugins/utils'
import { ReactJSXRuntime } from '@valenced/react'
import { beforeJSX } from '@valenced/react/jsx-runtime'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { softBefore as before } from './patch'

/**
 * More ways to sort and filter Settings > Plugins, by how much each plugin costs.
 *
 * Valenced's Plugins screen keeps its sort and filter choices in two objects (`Sorts`, `Filters`)
 * and hands those same objects to the Filter & Sort sheet when it opens
 * (`ActionSheetActionCreators.openLazy(…, 'filter-and-sort-plugins', { sorts, filters, … })`).
 * The list sorts with `Sorts[choice]`, so entries added to them here are real options. They are
 * added the first time the sheet opens and kept for the session (taking them out while one is
 * selected would break the list); while this plugin is off they just sort by name.
 *
 * The numbers come from dariuss's Performance Monitor, which keeps them on a shared global
 * (`stats`: per plugin id, total ms, calls, longest call, calls over 16 ms, startup ms, hooks).
 * Without it running, the cost sorts fall back to name.
 *
 * 1.1.0 (Benny's "better plugin sorting options!"): Repository A–Z, Recently updated / installed /
 * configured / toggled, Any recent change, Waiting for restart, Has update, and pinned plugins
 * first in every sort. Valenced doesn't keep those dates, so this plugin notes them from here on:
 * installs and updates from Valenced's install events (and versions it hadn't seen at start),
 * on/off from its state events, and settings changes from a fingerprint of each plugin's
 * storage.json, checked when the sheet opens and every few minutes.
 *
 * 1.2.0: "by author • version" on every plugin card (Browse Plugins and Settings › Plugins), and a
 * filter per repository in Settings › Plugins. Valenced's PluginCard renders
 * <PluginInfo {...props} aligned />, and PluginInfo already draws "by {author} • {version}" when
 * given them; the cards just don't pass them. The details go next to the name instead, small:
 * "Name  v1.0.4 · by Author" (the name's Text gets the name followed by a small dim Text).
 * PluginCard and PluginInfo aren't reachable by
 * plugins, but the card's frame is Discord's Design.Card: with Valenced's beforeJSX hook on Card,
 * a Card whose child (the Pressable / View) holds an element with props.aligned === true and
 * props.info is a plugin card, and that element is made again with the author and version: from
 * the repo listing on Browse cards (info is the listing), from the installed plugin's manifest
 * (found by name) on installed ones. (1.2.0 wrapped jsx() itself, which Valenced's own screens
 * don't go through.)
 */

const SHEET = 'filter-and-sort-plugins'
const SELF = 'dev.ketsuyumi.plugin-sort'
const PM = Symbol.for('dariuss.performance-monitor.state')

interface Stat {
	calls: number
	ms: number
	max: number
	slow: number
	startup: number
	hooks: number
}

let active = false

function stats(): Map<string, Stat> | undefined {
	if (!active) return undefined
	const state = (globalThis as any)[PM]
	return state?.stats instanceof Map ? state.stats : undefined
}

const idOf = (p: any): string => p?.manifest?.id ?? ''
const nameOf = (p: any): string => p?.manifest?.name ?? ''
const byName = (a: any, b: any) => nameOf(a).localeCompare(nameOf(b))

// ---- what this plugin remembers (jsonStorage) ----

interface Times {
	installed?: number
	updated?: number
	configured?: number
	toggled?: number
}
interface Saved {
	/** "by author • version" on plugin cards. */
	cards?: boolean
	/** A "From <repo>" filter per repository in Settings › Plugins. */
	repoFilters?: boolean
	pins: string[]
	times: Record<string, Times>
	/** Last seen version, on/off state and settings fingerprint of each plugin. */
	versions: Record<string, string>
	on: Record<string, boolean>
	hashes: Record<string, number>
}
const EMPTY: Saved = { cards: true, repoFilters: true, pins: [], times: {}, versions: {}, on: {}, hashes: {} }
let storage: any
let saved: Saved = { ...EMPTY }
let saveTimer: ReturnType<typeof setTimeout> | undefined
function save() {
	if (saveTimer) clearTimeout(saveTimer)
	saveTimer = setTimeout(() => {
		try {
			storage?.set?.(saved, true)
		} catch {}
	}, 1500)
}
function mark(id: string, what: keyof Times, at = Date.now()) {
	if (!id) return
	saved.times[id] = { ...saved.times[id], [what]: at }
	save()
}
const timeOf = (p: any, what: keyof Times) => saved.times[idOf(p)]?.[what] ?? 0
const anyTime = (p: any) => {
	const t = saved.times[idOf(p)]
	return Math.max(t?.installed ?? 0, t?.updated ?? 0, t?.configured ?? 0, t?.toggled ?? 0)
}
const isPinned = (p: any) => saved.pins.includes(idOf(p))

/** Pinned plugins first (in the order they were pinned). */
function pinFirst(a: any, b: any) {
	const pa = saved.pins.indexOf(idOf(a))
	const pb = saved.pins.indexOf(idOf(b))
	if (pa === pb) return 0
	if (pa < 0) return 1
	if (pb < 0) return -1
	return pa - pb
}

const PINNED = Symbol.for('dev.ketsuyumi.plugin-sort.pinned')
/** Every sort in the sheet, Valenced's own too, keeps pinned plugins on top. */
function pinEverySort(sorts: any) {
	for (const key of Object.keys(sorts)) {
		const entry = sorts[key]
		const fn = Array.isArray(entry) ? entry[1] : undefined
		if (typeof fn !== 'function' || (fn as any)[PINNED]) continue
		const wrapped = (a: any, b: any) => pinFirst(a, b) || fn(a, b)
		;(wrapped as any)[PINNED] = true
		sorts[key] = [entry[0], wrapped, ...entry.slice(2)]
	}
}

// ---- repositories and updates ----

let repoNames = new Map<string, string>()
let updatable = new Set<string>()

function repoOf(p: any): string {
	try {
		if (isPluginInternal(p)) return 'Valenced'
	} catch {}
	const url = (getInternalPluginMeta(p) as any)?.source?.repo ?? p?.source?.repo
	if (!url) return 'Sideloaded'
	const name = repoNames.get(url)
	if (name) return name
	try {
		const u = new URL(url)
		return `${u.hostname}${u.pathname.replace(/\/index\.json$|\/$/, '')}`
	} catch {
		return url
	}
}

async function refreshRepos() {
	try {
		const repos = await repositories.listRepos()
		repoNames = new Map(repos.map(r => [r.url, r.name || r.url]))
	} catch {}
}
async function refreshUpdates() {
	try {
		updatable = new Set((await repositories.listUpdates()).map(u => u.id))
	} catch {}
}
const hasUpdate = (p: any) => {
	try {
		if (isPluginPendingUpdate(p)) return true
	} catch {}
	return updatable.has(idOf(p))
}
const pendingReload = (p: any) => {
	try {
		return isPluginPendingReload(p)
	} catch {
		return false
	}
}

// ---- noticing changes ----

/** A short fingerprint of a settings file. */
function fingerprint(text: string) {
	let h = 0
	for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
	return h ^ text.length
}

let checking = false
/** Settings files that changed since last time: "configured" now. The first look only notes them. */
async function checkSettings() {
	if (checking || !active) return
	checking = true
	try {
		for (const p of pList.values()) {
			const id = idOf(p)
			// Not this plugin: it saves its own notes all the time.
			if (!id || id === SELF) continue
			let text: string
			try {
				text = await readFile(`${pluginStorageDirFor(id)}/storage.json`)
			} catch {
				continue
			}
			const h = fingerprint(text)
			const before = saved.hashes[id]
			if (before !== h) {
				saved.hashes[id] = h
				if (before !== undefined) mark(id, 'configured')
				save()
			}
		}
	} finally {
		checking = false
	}
}

/** Versions and on/off states that changed while this plugin wasn't looking. */
function checkPlugins(first: boolean) {
	for (const p of pList.values()) {
		const id = idOf(p)
		if (!id) continue
		const version = String(p?.manifest?.version ?? '')
		const was = saved.versions[id]
		if (was === undefined) {
			// New since last time (not on the very first run, when everything is new to us).
			if (!first) mark(id, 'installed')
		} else if (was !== version) mark(id, 'updated')
		saved.versions[id] = version
		const on = enabled(p)
		if (saved.on[id] !== undefined && saved.on[id] !== on) mark(id, 'toggled')
		saved.on[id] = on
	}
	save()
}

/** "From <repo>" filters for the repositories your installed plugins come from. */
function addRepoFilters(filters: any) {
	if (!filters || typeof filters !== 'object') return
	const globe = icon('GlobeEarthIcon', 'GlobeIcon', 'LinkIcon', 'IdIcon')
	if (globe === undefined) return
	const counts = new Map<string, number>()
	for (const p of pList.values()) counts.set(repoOf(p), (counts.get(repoOf(p)) ?? 0) + 1)
	for (const key of Object.keys(filters)) if (key.startsWith('From ') && (filters[key] as any)?.[REPO_FILTER]) delete filters[key]
	if (saved.repoFilters === false) return
	for (const [repo, n] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) {
		filters[`From ${repo}`] = {
			icon: globe,
			desc: `${n} installed plugin${n === 1 ? '' : 's'} from ${repo}.`,
			filter: (p: any) => repoOf(p) === repo,
			[REPO_FILTER]: true,
		}
	}
}
const REPO_FILTER = Symbol.for('dev.ketsuyumi.plugin-sort.repo-filter')

// ---- "by author • version" on plugin cards ----

const cardCache = new WeakMap<object, any>()
let byPluginName: Map<string, any> | undefined
let byPluginNameSize = -1
function installedNamed(name: string) {
	if (!byPluginName || byPluginNameSize !== pList.size) {
		byPluginName = new Map()
		for (const p of pList.values()) if (p?.manifest?.name) byPluginName.set(p.manifest.name, p)
		byPluginNameSize = pList.size
	}
	return byPluginName.get(name)
}
function namesOf(author: unknown, contributors: unknown): string {
	const all = [author, ...(Array.isArray(contributors) ? contributors : [])]
	const names = all
		.map(a => {
			if (typeof a === 'string') return getPluginContributorName(a)
			if (a && typeof a === 'object') return String((a as any).name ?? '')
			return ''
		})
		.filter(Boolean)
	return [...new Set(names)].join(', ')
}
function versionText(v: unknown) {
	if (v == null || v === '') return ''
	try {
		return `v${formatVersion(v as any)}`
	} catch {
		return `v${String(v)}`
	}
}

/** PluginInfo's props with the author and version added (cached per info object). */
function withDetails(props: any, jsx: (...a: any[]) => any) {
	const info = props.info
	if (!info || typeof info !== 'object' || typeof info.name !== 'string') return props
	let next = cardCache.get(info)
	if (next === undefined) {
		let author = ''
		let version = ''
		if (typeof info.author === 'string') {
			// A Browse card: info is the repo listing.
			author = namesOf(info.author, info.contributors)
			version = info.version ?? info.channels?.latest ?? info.order?.[0] ?? ''
		} else {
			const p = installedNamed(info.name)
			author = namesOf(p?.manifest?.author, p?.manifest?.contributors)
			version = p?.manifest?.version ?? ''
		}
		const small = [versionText(version), author && `by ${author}`].filter(Boolean).join(' · ')
		const { Text } = Design as any
		const runtime: any = ReactJSXRuntime
		// The name stays the same text, followed in the same line by the details, small and dim.
		next = small
			? {
					...info,
					name: runtime.jsxs(runtime.Fragment, {
						children: [
							info.name,
							jsx(Text, { variant: 'text-xs/medium', color: 'text-muted', children: `  ${small}` }),
						],
					}),
				}
			: null
		cardCache.set(info, next)
		if (next) cardsSeen++
	}
	return next ? { ...props, info: next } : props
}

/** Plugin cards (a Design.Card around a PluginInfo element) get their details; returns the undo. */
function patchCards(): () => void {
	const Card = (Design as any).Card
	const jsx = (ReactJSXRuntime as any)?.jsx
	if (!Card || typeof jsx !== 'function') {
		cardsHooked = false
		return () => {}
	}
	const undo = beforeJSX(Card, (args: any) => {
		try {
			if (saved.cards === false) return args
			const props = args[1]
			const wrapper = props?.children
			const inner = wrapper?.props?.children
			if (!inner?.props || inner.props.aligned !== true || !inner.props.info) return args
			const next = withDetails(inner.props, jsx)
			if (next === inner.props) return args
			const info = jsx(inner.type, next, inner.key ?? undefined)
			const frame = jsx(wrapper.type, { ...wrapper.props, children: info }, wrapper.key ?? undefined)
			return [args[0], { ...props, children: frame }, args[2]]
		} catch {
			return args
		}
	})
	cardsHooked = true
	return () => {
		undo()
		cardsHooked = false
	}
}
let cardsHooked = false
/** Cards given details since start (shown in the settings). */
let cardsSeen = 0

function addChangeSorts(sorts: any, filters: any) {
	addRepoFilters(filters)
	if (sorts['Repository A–Z']) return
	const recent = (what: keyof Times) => (a: any, b: any) => timeOf(b, what) - timeOf(a, what) || byName(a, b)
	const first = (test: (p: any) => boolean) => (a: any, b: any) => Number(test(b)) - Number(test(a)) || byName(a, b)
	const add = (label: string, ico: number | undefined, fn: (a: any, b: any) => number) => {
		if (ico !== undefined) sorts[label] = [ico, (x: any, y: any) => pinFirst(x, y) || fn(x, y)]
	}
	const clock = icon('ClockIcon', 'TimerIcon', 'IdIcon')
	add('Repository A–Z', icon('FolderIcon', 'ListBulletsIcon', 'IdIcon'), (a, b) => repoOf(a).localeCompare(repoOf(b)) || byName(a, b))
	add('Recently updated', icon('DownloadIcon', 'RefreshIcon', 'IdIcon'), recent('updated'))
	add('Recently installed', icon('CirclePlusIcon', 'PlusSmallIcon', 'DownloadIcon', 'IdIcon'), recent('installed'))
	add('Recently configured', icon('SettingsIcon', 'GearIcon', 'IdIcon'), recent('configured'))
	add('Recently toggled', icon('ToggleIcon', 'PowerIcon', 'CheckmarkLargeIcon', 'IdIcon'), recent('toggled'))
	add('Any recent change or install', clock, (a, b) => anyTime(b) - anyTime(a) || byName(a, b))
	add('Waiting for restart first', icon('RefreshIcon', 'RetryIcon', 'IdIcon'), first(pendingReload))
	add('Has update first', icon('DownloadIcon', 'ArrowAngleDownIcon', 'IdIcon'), first(hasUpdate))
	if (filters && typeof filters === 'object') {
		const pin = icon('PinIcon', 'StarIcon', 'IdIcon')
		if (pin !== undefined)
			filters.Pinned = {
				icon: pin,
				desc: 'Plugins you pinned in Plugin Sort\'s settings.',
				filter: (p: any) => isPinned(p),
			}
		if (clock !== undefined)
			filters['Changed this week'] = {
				icon: clock,
				desc: 'Installed, updated, configured or turned on/off in the last 7 days (since Plugin Sort 1.1.0).',
				filter: (p: any) => anyTime(p) > Date.now() - 7 * 86_400_000,
			}
	}
}

/** Biggest first; ties and plugins with no numbers by name. */
function byStat(pick: (s: Stat) => number) {
	return (a: any, b: any) => {
		const all = stats()
		if (!all) return byName(a, b)
		const va = pick(all.get(idOf(a)) ?? ({} as Stat)) || 0
		const vb = pick(all.get(idOf(b)) ?? ({} as Stat)) || 0
		return vb - va || byName(a, b)
	}
}

function icon(...names: string[]): number | undefined {
	for (const name of names) {
		try {
			const id = getAssetIdByName(name)
			if (typeof id === 'number') return id
		} catch {}
	}
	return undefined
}

const enabled = (p: any) => {
	try {
		return isPluginEnabled(p)
	} catch {
		return true
	}
}

function extend(props: any) {
	const sorts = props?.sorts
	const filters = props?.filters
	if (sorts && typeof sorts === 'object') {
		pinEverySort(sorts)
		addChangeSorts(sorts, filters)
	}
	void checkSettings()
	void refreshUpdates()
	if (!sorts || typeof sorts !== 'object' || sorts['Most resource use']) return
	const speed = icon('ClockIcon', 'TimerIcon', 'StopwatchIcon', 'IdIcon')
	const heavy = icon('BoltIcon', 'LightningIcon', 'FireIcon', 'WarningIcon', 'IdIcon')
	const add = (label: string, ico: number | undefined, fn: (a: any, b: any) => number) => {
		if (ico !== undefined) sorts[label] = [ico, fn]
	}
	add('Most resource use', heavy, byStat(s => s.ms))
	add('Longest call (stutters)', speed, byStat(s => s.max))
	add('Most calls', icon('RefreshIcon', 'RetryIcon', 'IdIcon'), byStat(s => s.calls))
	add('Slowest startup', icon('RocketIcon', 'ClockIcon', 'IdIcon'), byStat(s => s.startup))
	add('Most hooks', icon('LinkIcon', 'ChainIcon', 'IdIcon'), byStat(s => s.hooks))

	if (filters && typeof filters === 'object') {
		const warn = icon('WarningIcon', 'CircleErrorIcon', 'IdIcon')
		const idle = icon('MoonIcon', 'SleepIcon', 'CircleXIcon', 'IdIcon')
		if (warn !== undefined)
			filters['Causes stutters'] = {
				icon: warn,
				desc: 'Had a call over 16 ms (one dropped frame) since Performance Monitor last reset.',
				filter: (p: any) => (stats()?.get(idOf(p))?.slow ?? 0) > 0,
			}
		if (idle !== undefined)
			filters['Unused this session'] = {
				icon: idle,
				desc: 'Turned on but none of its hooks ran since Performance Monitor last reset: maybe not needed.',
				filter: (p: any) => {
					const all = stats()
					return !!all && enabled(p) && !(all.get(idOf(p))?.calls ?? 0)
				},
			}
	}
	// The cost sorts just added keep pinned plugins on top too.
	pinEverySort(sorts)
}

function ago(t?: number) {
	if (!t) return ''
	const m = Math.round((Date.now() - t) / 60_000)
	if (m < 60) return `${Math.max(m, 1)}m ago`
	if (m < 1440) return `${Math.round(m / 60)}h ago`
	return `${Math.round(m / 1440)}d ago`
}

function SettingsPage() {
	const { TableRowGroup, TableRow, TableSwitchRow, Text, TextInput } = Design as any
	const [, refresh] = useState(0)
	const [query, setQuery] = useState('')
	const all = stats()
	const top = all
		? [...all.values()]
				.filter((s: any) => s?.id && s.ms > 0)
				.sort((a, b) => b.ms - a.ms)
				.slice(0, 10)
		: []
	const plugins = [...pList.values()].filter(p => idOf(p)).sort(byName)
	const q = query.trim().toLowerCase()
	const shown = plugins.filter(p => !q || nameOf(p).toLowerCase().includes(q) || idOf(p).toLowerCase().includes(q))
	const pinned = plugins.filter(isPinned).sort(pinFirst)
	const recent = plugins
		.filter(p => anyTime(p) > 0)
		.sort((a, b) => anyTime(b) - anyTime(a))
		.slice(0, 8)
	const togglePin = (p: any, on: boolean) => {
		const id = idOf(p)
		saved.pins = on ? [...saved.pins.filter(x => x !== id), id] : saved.pins.filter(x => x !== id)
		save()
		refresh(n => n + 1)
	}
	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }} keyboardShouldPersistTaps="handled">
			<Text variant="text-md/normal" style={{ marginBottom: 12 }}>
				Open Settings › Plugins › the filter button next to search. Sorts: Repository A–Z, Recently updated,
				installed, configured or toggled, Any recent change or install, Waiting for restart first, Has update first,
				and by cost (resource use, longest call, calls, startup, hooks). Filters: Pinned, Changed this week, Causes
				stutters, Unused this session. Pinned plugins stay on top in every sort.
			</Text>

			<TableRowGroup title="Plugin cards">
				<TableSwitchRow
					label="Show author and version on cards"
					subLabel={
						!cardsHooked
							? "Not available here: Valenced's cards couldn't be reached."
							: `v1.0.4 · by author, small next to each name in Browse Plugins and Settings › Plugins. ${
									cardsSeen ? `${cardsSeen} cards updated so far.` : 'Open Browse Plugins or Settings › Plugins to see it.'
								}`
					}
					value={saved.cards !== false}
					onValueChange={(on: boolean) => {
						saved.cards = on
						save()
						refresh(n => n + 1)
					}}
				/>
				<TableSwitchRow
					label="Filter by repository"
					subLabel="A From <repo> filter for each repository in Settings › Plugins › Filter & Sort."
					value={saved.repoFilters !== false}
					onValueChange={(on: boolean) => {
						saved.repoFilters = on
						save()
						refresh(n => n + 1)
					}}
				/>
			</TableRowGroup>
			<View style={{ height: 16 }} />

			<TableRowGroup title={`Pinned (${pinned.length})`}>
				{pinned.length ? (
					pinned.map(p => (
						<TableSwitchRow key={idOf(p)} label={nameOf(p)} subLabel={repoOf(p)} value onValueChange={() => togglePin(p, false)} />
					))
				) : (
					<TableRow label="Nothing pinned" subLabel="Pin plugins below: they stay at the top of Settings › Plugins." />
				)}
			</TableRowGroup>
			<View style={{ height: 16 }} />
			{TextInput ? <TextInput placeholder="Search plugins to pin" value={query} onChange={setQuery} isClearable /> : null}
			<View style={{ height: 8 }} />
			<TableRowGroup title="Pin plugins">
				{shown.slice(0, q ? 60 : 25).map(p => (
					<TableSwitchRow
						key={idOf(p)}
						label={nameOf(p)}
						subLabel={repoOf(p)}
						value={isPinned(p)}
						onValueChange={(on: boolean) => togglePin(p, on)}
					/>
				))}
				{!q && shown.length > 25 ? <TableRow label={`…and ${shown.length - 25} more`} subLabel="Search to find them." /> : null}
			</TableRowGroup>
			<View style={{ height: 16 }} />

			<TableRowGroup title="Recent changes">
				{recent.length ? (
					recent.map(p => {
						const t = saved.times[idOf(p)] ?? {}
						const parts = [
							t.installed && `installed ${ago(t.installed)}`,
							t.updated && `updated ${ago(t.updated)}`,
							t.configured && `configured ${ago(t.configured)}`,
							t.toggled && `toggled ${ago(t.toggled)}`,
						].filter(Boolean)
						return <TableRow key={idOf(p)} label={nameOf(p)} subLabel={parts.join(' · ')} />
					})
				) : (
					<TableRow
						label="Nothing yet"
						subLabel="Dates are noted from now on: installs, updates, settings changes and turning plugins on or off."
					/>
				)}
			</TableRowGroup>
			<View style={{ height: 16 }} />

			<TableRowGroup title={all ? 'Heaviest right now' : 'Performance Monitor'}>
				{all ? (
					top.length ? (
						top.map((s: any) => (
							<TableRow
								key={s.id}
								label={(globalThis as any)[PM]?.names?.get?.(s.id) ?? s.id}
								subLabel={`${Math.round(s.ms)} ms in ${s.calls} calls · longest ${s.max.toFixed(1)} ms · ${s.slow} over 16 ms`}
							/>
						))
					) : (
						<TableRow label="Nothing measured yet" subLabel="Use Discord for a bit, then come back." />
					)
				) : (
					<TableRow
						label="Not running"
						subLabel="The cost sorts need dariuss's Performance Monitor turned on; without it they sort by name."
					/>
				)}
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Saved }>({
	jsonStorage: { load: true, default: EMPTY },
	start({ cleanup, jsonStorage }) {
		// This plugin relies on Valenced's hidden plugins API (pList, pEmitter, internal metadata).
		// On builds that don't expose it, referencing those throws ("'plugins' of undefined"), which
		// would crash start(). Check once up front and bail quietly if it isn't there.
		let hiddenOk = false
		try {
			hiddenOk = typeof (pList as any)?.values === 'function'
		} catch {}
		if (!hiddenOk) {
			try {
				console.warn(
					'[plugin-sort] Valenced hidden plugins API unavailable on this build; plugin-sort is inactive.',
				)
			} catch {}
			return
		}
		active = true
		storage = jsonStorage
		const loaded = (jsonStorage as any)?.cache ?? {}
		saved = { ...EMPTY, ...loaded }
		const first = !loaded.versions || !Object.keys(loaded.versions).length
		checkPlugins(first)
		void refreshRepos()
		void refreshUpdates()
		// Settings fingerprints: a first look now, then every few minutes.
		setTimeout(() => void checkSettings(), 8000)
		const timer = setInterval(() => void checkSettings(), 5 * 60_000)

		const onInstall = (event: any) => {
			if (event?.error) return
			const id = event?.manifest?.id ?? event?.id
			if (!id) return
			const isUpdate = event?.pending ? saved.versions[id] !== undefined : !!event?.updated
			mark(id, isUpdate ? 'updated' : 'installed')
			const version = event?.manifest?.version ?? event?.version
			if (version) saved.versions[id] = String(version)
			save()
			void refreshUpdates()
		}
		const onState = (p: any) => {
			const id = idOf(p)
			if (!id) return
			const on = enabled(p)
			if (saved.on[id] !== undefined && saved.on[id] !== on) mark(id, 'toggled')
			saved.on[id] = on
			save()
		}
		const emitter: any = pEmitter
		emitter.on?.('install', onInstall)
		emitter.on?.('stateUpdate', onState)

		cleanup(
			patchCards(),
			before(ActionSheetActionCreators as any, 'openLazy', (args: any[]) => {
				if (args?.[1] === SHEET) {
					try {
						extend(args[2])
					} catch {}
				}
				return args
			}),
			() => {
				active = false
				clearInterval(timer)
				emitter.off?.('install', onInstall) ?? emitter.removeListener?.('install', onInstall)
				emitter.off?.('stateUpdate', onState) ?? emitter.removeListener?.('stateUpdate', onState)
				if (saveTimer) {
					clearTimeout(saveTimer)
					try {
						storage?.set?.(saved, true)
					} catch {}
				}
				storage = undefined
			},
		)
	},
	SettingsComponent: SettingsPage,
})
