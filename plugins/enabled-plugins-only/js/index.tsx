/// <reference types="@valenced/types/hidden" />
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import * as hiddenPlugins from '@valenced/plugins/_'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { softBefore as before } from './patch'

/**
 * Keeps Settings › Plugins tidy by showing only enabled plugins.
 *
 * Primary mechanism: Valenced's `pluginSettings.claimPlugins(match)` moves plugins matching `match`
 * off the Plugins page. Enabled state isn't in the match info, so it comes from the hidden plugins
 * API (`pList` + `isPluginEnabled`). Both are loaded dynamically and guarded; a small status panel
 * in settings reports exactly what resolved on this build so breakage is diagnosable without a toast.
 */

const SHEET = 'filter-and-sort-plugins'

interface Saved {
	hide: boolean
	revealOnFilter: boolean
	snapBack: boolean
}
const DEFAULTS: Saved = { hide: true, revealOnFilter: true, snapBack: true }

let saved: Saved = { ...DEFAULTS }
let storage: any
let showAll = false
let claim:
	| ((match: (info: { id: string }) => boolean) => () => void)
	| undefined
let release: (() => void) | undefined

// Hidden plugins API, resolved dynamically so a missing build doesn't crash the import.
let hidden: {
	pList?: any
	isPluginEnabled?: (p: any) => boolean
	pEmitter?: any
} = {}

const diag = {
	pluginSettings: false,
	claimPlugins: false,
	pList: false,
	isPluginEnabled: false,
	pEmitter: false,
	active: false,
	total: 0,
	enabled: 0,
	disabled: 0,
	hidingNow: 0,
	sheetProps: '(open Filter & Sort once)',
	lastError: '',
}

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

function loadHidden() {
	try {
		const h = hiddenPlugins as any
		hidden = {
			pList: h?.pList,
			isPluginEnabled: h?.isPluginEnabled,
			pEmitter: h?.pEmitter,
		}
	} catch (e) {
		diag.lastError = `hidden: ${String((e as any)?.message ?? e)}`
		hidden = {}
	}
	try {
		diag.pList = !!hidden?.pList && typeof hidden.pList.values === 'function'
	} catch {
		diag.pList = false
	}
	diag.isPluginEnabled = typeof hidden?.isPluginEnabled === 'function'
	diag.pEmitter = !!hidden?.pEmitter
}

function eachPlugin(): any[] {
	try {
		if (hidden?.pList?.values) return [...hidden.pList.values()]
	} catch {}
	return []
}
function findPlugin(id: string): any {
	try {
		const got = hidden?.pList?.get?.(id)
		if (got) return got
		for (const p of eachPlugin()) if (p?.manifest?.id === id) return p
	} catch {}
	return undefined
}
const enabledOf = (p: any): boolean => {
	try {
		return hidden?.isPluginEnabled ? hidden.isPluginEnabled(p) : true
	} catch {
		return true
	}
}
const isHidden = (id: string) => {
	const p = findPlugin(id)
	return !!p && !enabledOf(p)
}

function recount() {
	let total = 0
	let on = 0
	let hidingNow = 0
	for (const p of eachPlugin()) {
		const id = p?.manifest?.id
		if (!id) continue
		total++
		if (enabledOf(p)) on++
		else if (!showAll && saved.hide) hidingNow++
	}
	diag.total = total
	diag.enabled = on
	diag.disabled = total - on
	diag.hidingNow = hidingNow
}

function applyClaim() {
	try {
		release?.()
	} catch {}
	release = undefined
	recount()
	if (!claim || !saved.hide) return
	try {
		release = claim(info => !showAll && isHidden(info.id))
	} catch (e) {
		diag.lastError = `claim: ${String((e as any)?.message ?? e)}`
	}
}

function setShowAll(value: boolean) {
	if (showAll === value) return
	showAll = value
	applyClaim()
	notify()
}

function Row({ k, v }: { k: string; v: string }) {
	const { TableRow } = Design as any
	return <TableRow label={k} subLabel={v} />
}

function SettingsPage() {
	const { TableRowGroup, TableSwitchRow, TableRow, Text } = Design as any
	const [, bump] = useState(0)
	useEffect(() => {
		const l = () => bump(n => n + 1)
		listeners.add(l)
		return () => void listeners.delete(l)
	}, [])
	const refresh = () => {
		recount()
		bump(n => n + 1)
	}
	recount()

	const status =
		`active=${diag.active} hiding=${diag.hidingNow}\n` +
		`plugins: ${diag.enabled} on / ${diag.disabled} off / ${diag.total} total\n` +
		`api: pluginSettings=${diag.pluginSettings} claimPlugins=${diag.claimPlugins} ` +
		`pList=${diag.pList} isPluginEnabled=${diag.isPluginEnabled} pEmitter=${diag.pEmitter}\n` +
		`showAll=${showAll}\n` +
		`filter sheet props: ${diag.sheetProps}` +
		(diag.lastError ? `\nerror: ${diag.lastError}` : '')

	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
			<Text variant="text-md/normal" style={{ marginBottom: 12 }}>
				Settings › Plugins shows only your enabled plugins. Open the Filter &
				Sort button there to reveal every plugin again; the list tidies back up
				once you turn one on or off.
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
				<TableSwitchRow
					label="Showing all plugins right now"
					subLabel={
						showAll ? 'Everything is visible.' : 'Only enabled are shown.'
					}
					value={showAll}
					onValueChange={(v: boolean) => setShowAll(v)}
				/>
			</TableRowGroup>

			<TableRowGroup title="Status (debug build)">
				<TableRow
					label="Copy status"
					subLabel="Tap to copy, then paste it back so I can fix what's missing."
					onPress={() => void Clipboard.setString(status)}
				/>
				<Row k="Status" v={status} />
			</TableRowGroup>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Saved }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start(api) {
		const a = api as any
		const { cleanup, jsonStorage } = a
		storage = jsonStorage
		saved = { ...DEFAULTS, ...(jsonStorage?.cache ?? {}) }
		showAll = false

		loadHidden()

		const ps = a.pluginSettings
		diag.pluginSettings = !!ps
		const claimFn = ps?.claimPlugins
		diag.claimPlugins = typeof claimFn === 'function'
		if (typeof claimFn === 'function') claim = claimFn.bind(ps)

		diag.active = !!claim && diag.pList && diag.isPluginEnabled && saved.hide
		applyClaim()

		const emitter: any = hidden?.pEmitter
		const onState = () => {
			if (showAll && saved.snapBack) showAll = false
			applyClaim()
			notify()
		}
		if (emitter?.on) {
			emitter.on('stateUpdate', onState)
			emitter.on('install', onState)
		}

		cleanup(
			before(ActionSheetActionCreators as any, 'openLazy', (args: any[]) => {
				if (args?.[1] === SHEET) {
					try {
						diag.sheetProps =
							Object.keys(args?.[2] ?? {}).join(', ') || '(none)'
					} catch {}
					if (saved.hide && saved.revealOnFilter) setShowAll(true)
				}
				return args
			}),
			() => {
				try {
					emitter?.off?.('stateUpdate', onState) ??
						emitter?.removeListener?.('stateUpdate', onState)
					emitter?.off?.('install', onState) ??
						emitter?.removeListener?.('install', onState)
				} catch {}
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
