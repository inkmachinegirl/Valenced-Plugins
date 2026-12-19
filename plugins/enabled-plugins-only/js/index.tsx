/// <reference types="@valenced/types/hidden" />
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { isPluginEnabled, pEmitter, pList } from '@valenced/plugins/_'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { softBefore as before } from './patch'

/**
 * Keeps Settings › Plugins tidy by showing only enabled plugins.
 *
 * Valenced's `pluginSettings.claimPlugins(match)` moves every plugin matching `match` off the
 * Plugins page; its returned function (and stopping this plugin) restores them. We claim the
 * disabled ones, so the page shows only what's turned on. Opening the Filter & Sort sheet reveals
 * everything again so you can find and enable a plugin, and the list tidies back up once you toggle
 * one (or from this plugin's own switches). Enabled state isn't in the claim's match info, so it's
 * read from Valenced's hidden plugins API (`pList` + `isPluginEnabled`), same as Plugin Sort; if
 * either API is missing on the build, the plugin stays inactive instead of crashing.
 */

const SHEET = 'filter-and-sort-plugins'

interface Saved {
	/** Hide disabled plugins from Settings › Plugins. */
	hide: boolean
	/** Reveal everything while the Filter & Sort sheet is open. */
	revealOnFilter: boolean
	/** Collapse back to enabled-only after a plugin is turned on or off. */
	snapBack: boolean
}
const DEFAULTS: Saved = { hide: true, revealOnFilter: true, snapBack: true }

let saved: Saved = { ...DEFAULTS }
let storage: any
/** While true, nothing is hidden (the temporary "show everything" state). */
let showAll = false
let claim:
	| ((match: (info: { id: string }) => boolean) => () => void)
	| undefined
let release: (() => void) | undefined

const listeners = new Set<() => void>()
const notify = () => {
	for (const l of listeners)
		try {
			l()
		} catch {}
}

function save() {
	try {
		storage?.set?.(saved, true)
	} catch {}
}

function findPlugin(id: string): any {
	try {
		const got = (pList as any)?.get?.(id)
		if (got) return got
		for (const p of (pList as any).values())
			if (p?.manifest?.id === id) return p
	} catch {}
	return undefined
}

/** Disabled installed plugins are hidden; anything not installed (e.g. Browse listings) is left alone. */
const isHidden = (id: string) => {
	const p = findPlugin(id)
	if (!p) return false
	try {
		return !isPluginEnabled(p)
	} catch {
		return false
	}
}

function applyClaim() {
	try {
		release?.()
	} catch {}
	release = undefined
	if (!claim || !saved.hide) return
	try {
		release = claim(info => !showAll && isHidden(info.id))
	} catch {}
}

function setShowAll(value: boolean) {
	if (showAll === value) return
	showAll = value
	applyClaim()
	notify()
}

function counts() {
	let total = 0
	let on = 0
	try {
		for (const p of (pList as any).values()) {
			const id = p?.manifest?.id
			if (!id) continue
			total++
			try {
				if (isPluginEnabled(p)) on++
			} catch {}
		}
	} catch {}
	return { total, on }
}

function SettingsPage() {
	const { TableRowGroup, TableSwitchRow, TableRow, Text } = Design as any
	const [, bump] = useState(0)
	useEffect(() => {
		const l = () => bump(n => n + 1)
		listeners.add(l)
		return () => void listeners.delete(l)
	}, [])
	const refresh = () => bump(n => n + 1)
	const { total, on } = counts()

	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
			<Text variant="text-md/normal" style={{ marginBottom: 12 }}>
				Settings › Plugins shows only your enabled plugins ({on} of {total}).
				Open the Filter & Sort button there to see every plugin again — the list
				tidies back up once you turn one on or off.
			</Text>

			<TableRowGroup title="Behaviour">
				<TableSwitchRow
					label="Hide disabled plugins"
					subLabel="Show only enabled plugins in Settings › Plugins."
					value={saved.hide}
					onValueChange={(v: boolean) => {
						saved.hide = v
						if (!v) showAll = false
						save()
						applyClaim()
						refresh()
					}}
				/>
				<TableSwitchRow
					label="Reveal all when I open Filter & Sort"
					subLabel="Tap the filter button on the Plugins page to show every plugin."
					value={saved.revealOnFilter}
					onValueChange={(v: boolean) => {
						saved.revealOnFilter = v
						save()
						refresh()
					}}
				/>
				<TableSwitchRow
					label="Tidy back up after toggling a plugin"
					subLabel="Return to enabled-only once you turn a plugin on or off."
					value={saved.snapBack}
					onValueChange={(v: boolean) => {
						saved.snapBack = v
						save()
						refresh()
					}}
				/>
			</TableRowGroup>

			<TableRowGroup title="Now">
				<TableSwitchRow
					label="Showing all plugins right now"
					subLabel={
						showAll
							? 'Everything is visible. Turn off to show only enabled.'
							: 'Only enabled plugins are shown. Turn on to reveal all.'
					}
					value={showAll}
					onValueChange={(v: boolean) => setShowAll(v)}
				/>
				{!saved.hide ? (
					<TableRow
						label="Hiding is off"
						subLabel="Enable “Hide disabled plugins” above to use this."
					/>
				) : null}
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Saved }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start(api) {
		const { cleanup, jsonStorage, pluginSettings } = api as any
		storage = jsonStorage
		saved = { ...DEFAULTS, ...(jsonStorage?.cache ?? {}) }

		const claimFn = pluginSettings?.claimPlugins
		let hiddenOk = false
		try {
			hiddenOk =
				typeof (pList as any)?.values === 'function' &&
				typeof isPluginEnabled === 'function'
		} catch {}
		if (typeof claimFn !== 'function' || !hiddenOk) {
			try {
				console.warn(
					'[enabled-plugins-only] Valenced claimPlugins / hidden plugins API unavailable; inactive.',
				)
			} catch {}
			return
		}
		claim = claimFn.bind(pluginSettings)
		showAll = false
		applyClaim()

		const emitter: any = pEmitter
		const onState = () => {
			if (showAll && saved.snapBack) showAll = false
			applyClaim()
			notify()
		}
		emitter?.on?.('stateUpdate', onState)
		emitter?.on?.('install', onState)

		cleanup(
			before(ActionSheetActionCreators as any, 'openLazy', (args: any[]) => {
				if (args?.[1] === SHEET && saved.hide && saved.revealOnFilter)
					setShowAll(true)
				return args
			}),
			() => {
				emitter?.off?.('stateUpdate', onState) ??
					emitter?.removeListener?.('stateUpdate', onState)
				emitter?.off?.('install', onState) ??
					emitter?.removeListener?.('install', onState)
				try {
					release?.()
				} catch {}
				release = undefined
				claim = undefined
				storage = undefined
			},
		)
	},
	SettingsComponent: SettingsPage,
})
