import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { onAnyFluxEventDispatched } from '@valenced/discord/flux'
import { BundleUpdaterManager } from '@valenced/discord/native'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useReRender } from '@valenced/utils/react'
import { useEffect } from 'react'
import { AppState, ScrollView } from 'react-native'

/**
 * Freeze Watchdog — diagnostic + recovery.
 *
 * WHAT IT DOES
 *   A 1-second heartbeat runs on the JS thread and measures how late each tick
 *   fires. When the thread stalls and then recovers, the next tick fires late,
 *   and that lateness is exactly how long the app was frozen. Big stalls are
 *   recorded with a timestamp, the AppState at the time, and the Flux actions
 *   that fired just before — so when you come back to a frozen Discord we have
 *   a record of what happened.
 *
 * WHY THE BACKGROUND MATTERS
 *   The OS suspends JS timers while an app is in the background, so a long gap
 *   that spans a background -> foreground transition is EXPECTED and is NOT a
 *   freeze. The watchdog knows this: it only flags a gap as a "freeze" when the
 *   app was in the FOREGROUND the whole time. Background suspensions are logged
 *   separately (as background / resume lines) so your "I came back and it was
 *   frozen" case is read correctly.
 *
 * RECOVERY
 *   One-tap "Reload Discord" (restarts the JS bundle), and an opt-in auto-reload
 *   after a freeze longer than a set length. Honest limit: if the app is TRULY
 *   dead (the native thread is wedged, not just the JS thread), the heartbeat
 *   can't run either, so nothing in JS can catch or fix it — only killing the
 *   app from the OS will. This catches recoverable JS-thread stalls and the
 *   common "JS is alive but the UI is wedged" case, where a reload helps.
 *
 * It changes nothing about how Discord behaves: the Flux hook passes every
 * event through untouched, and nothing is patched.
 */

const { Text, Button, Stack, TableRowGroup, TableSwitchRow, TableRow } = Design

interface Settings {
	/** Foreground drift above this many ms counts as a freeze. */
	stallThresholdMs: number
	/** Show a toast the moment a freeze (or JS error) is caught. */
	toastOnStall: boolean
	/** Reload Discord automatically after a freeze at least `autoReloadMs` long. */
	autoReload: boolean
	/** How long a freeze must last (ms) before auto-reload kicks in. */
	autoReloadMs: number
	/** Keep a short ring of recent Flux action types for freeze context. */
	logFluxBeforeFreeze: boolean
}

const DEFAULTS: Settings = {
	stallThresholdMs: 2500,
	toastOnStall: true,
	autoReload: false,
	autoReloadMs: 8000,
	logFluxBeforeFreeze: true,
}

type EntryKind =
	'started' | 'freeze' | 'background' | 'resume' | 'error' | 'note'

interface Entry {
	kind: EntryKind
	at: number
	durationMs?: number
	bgForMs?: number
	appState?: string
	detail?: string
}

interface Stored {
	settings: Settings
	log: Entry[]
}

const DEFAULT_STORED: Stored = { settings: DEFAULTS, log: [] }

const TICK_MS = 1000
/** Events kept in memory for the live view (newest first). */
const MEM_MAX = 200
/** Events written to disk so the log survives a reload/restart. */
const PERSIST_MAX = 60
/** Recent action types kept for "what was happening right before the freeze". */
const ACTION_RING_MAX = 15

let events: Entry[] = []
// Zero-allocation circular buffer of recent Flux action types. Flux fires hundreds of times a
// second, so allocating an object per event churns the GC; parallel fixed arrays we overwrite in
// place allocate nothing on the hot path (the strings are built only when a freeze is reported).
const ringType: (string | undefined)[] = new Array(ACTION_RING_MAX)
const ringAt: number[] = new Array(ACTION_RING_MAX)
let ringPos = 0
let ringLen = 0
function pushAction(type: string, at: number) {
	ringType[ringPos] = type
	ringAt[ringPos] = at
	ringPos = (ringPos + 1) % ACTION_RING_MAX
	if (ringLen < ACTION_RING_MAX) ringLen++
}
const listeners = new Set<() => void>()

/** Wired up in start(); no-ops until then so module load is side-effect free. */
let getSettings: () => Settings = () => DEFAULTS
let persistLog: (log: Entry[]) => void = () => {}

function notify() {
	for (const l of listeners)
		try {
			l()
		} catch {}
}

function toast(text: string) {
	try {
		;(ToastActionCreators as any).open('freeze-watchdog', { text })
	} catch {}
}

function record(entry: Entry, save = true) {
	events.unshift(entry)
	if (events.length > MEM_MAX) events.length = MEM_MAX
	if (save) persistLog(events.slice(0, PERSIST_MAX))
	notify()
}

function recentActionsStr(): string {
	if (!ringLen) return '(none)'
	const now = Date.now()
	const parts: string[] = []
	const start = (ringPos - ringLen + ACTION_RING_MAX) % ACTION_RING_MAX
	for (let i = 0; i < ringLen; i++) {
		const idx = (start + i) % ACTION_RING_MAX
		parts.push(`${ringType[idx]}(-${now - ringAt[idx]}ms)`)
	}
	return parts.join(', ')
}

function reload() {
	try {
		BundleUpdaterManager.reload()
	} catch {
		toast("Couldn't reload Discord.")
	}
}

export default plugin<{ jsonStorage: Stored }>({
	jsonStorage: { load: true, default: DEFAULT_STORED },
	start({ cleanup, jsonStorage }) {
		getSettings = () => ({
			...DEFAULTS,
			...(jsonStorage.cache?.settings ?? {}),
		})

		// `load: true` loads the stored file ASYNCHRONOUSLY, so `jsonStorage.cache`
		// is still the empty default when start() runs. If we persisted now we'd
		// overwrite last session's log before it ever loaded. So: buffer events in
		// memory, and don't write to disk until get() has brought the old log in.
		let ready = false
		persistLog = (log: Entry[]) => {
			if (!ready) return
			try {
				jsonStorage.set({ settings: getSettings(), log }, true)
			} catch {}
		}

		const finishInit = (base: Stored | undefined) => {
			// Any events recorded while loading are newer than the disk log, so they
			// go in front (events are newest-first).
			if (Array.isArray(base?.log))
				events = [...events, ...base.log].slice(0, MEM_MAX)
			ready = true
			record({
				kind: 'started',
				at: Date.now(),
				appState: AppState.currentState,
				detail: 'watchdog started',
			})
		}

		// Restore the log from disk so a forced restart doesn't lose the evidence.
		try {
			const p = jsonStorage.get?.() as Promise<Stored> | undefined
			if (p && typeof p.then === 'function') {
				p.then(finishInit, () =>
					finishInit(jsonStorage.cache as Stored | undefined),
				)
			} else {
				finishInit(jsonStorage.cache as Stored | undefined)
			}
		} catch {
			finishInit(jsonStorage.cache as Stored | undefined)
		}

		// ---- AppState: separate OS background-suspension from real freezes ----
		let appState: string = AppState.currentState
		let bgAt = 0
		/** When the app last went to background / came back, for straddle checks. */
		let lastBackgroundAt = 0
		let lastResumeAt = 0

		const sub = AppState.addEventListener('change', (state: string) => {
			const now = Date.now()
			if (state === 'active') {
				if (bgAt)
					record({
						kind: 'resume',
						at: now,
						bgForMs: now - bgAt,
						appState: state,
					})
				bgAt = 0
				lastResumeAt = now
			} else {
				if (!bgAt) bgAt = now
				lastBackgroundAt = now
				record({ kind: 'background', at: now, appState: state })
			}
			appState = state
		})
		cleanup(() => {
			try {
				sub?.remove?.()
			} catch {}
		})

		// ---- Heartbeat: measure how late each tick fires ----
		let lastTick = Date.now()
		const id = setInterval(() => {
			const now = Date.now()
			// The window this tick is measuring: from the previous tick until now.
			const windowStart = lastTick
			const drift = now - lastTick - TICK_MS
			lastTick = now

			const s = getSettings()

			if (drift <= s.stallThresholdMs) return

			// A real foreground freeze is one where the WHOLE window was foreground.
			// If a background or resume happened inside it (even one second ago, as
			// when JS keeps running in a call and the gap straddles the resume), the
			// lateness includes suspended/throttled time, not a true UI freeze.
			const straddledBackground =
				appState !== 'active' ||
				bgAt !== 0 ||
				lastBackgroundAt >= windowStart ||
				lastResumeAt >= windowStart

			if (straddledBackground) {
				// OS suspension / resume gap — already shown by background/resume lines.
				return
			}

			// Foreground stall = a real freeze. Total blocked time is the lateness
			// plus the one interval we expected to wait.
			const durationMs = drift + TICK_MS
			record({
				kind: 'freeze',
				at: now,
				durationMs,
				appState,
				detail: s.logFluxBeforeFreeze
					? `last actions: ${recentActionsStr()}`
					: undefined,
			})

			const secs = Math.round(durationMs / 100) / 10
			if (s.toastOnStall) toast(`Freeze caught: ~${secs}s`)

			if (s.autoReload && durationMs >= s.autoReloadMs) {
				toast(`Freeze of ~${secs}s — reloading Discord…`)
				// Small delay so the toast paints and the log is flushed first.
				setTimeout(reload, 700)
			}
		}, TICK_MS)
		cleanup(() => clearInterval(id))

		// ---- Flux: keep a lightweight ring of recent action types ----
		cleanup(
			onAnyFluxEventDispatched((payload: any) => {
				try {
					const type = payload?.type
					if (typeof type === 'string' && getSettings().logFluxBeforeFreeze) {
						pushAction(type, Date.now())
					}
				} catch {}
				return payload
			}),
		)

		// ---- Global JS error handler: fatal errors often precede a dead UI ----
		const EU = (globalThis as any).ErrorUtils
		if (EU?.getGlobalHandler && EU?.setGlobalHandler) {
			const prev = EU.getGlobalHandler()
			EU.setGlobalHandler((err: any, isFatal: boolean) => {
				try {
					record({
						kind: 'error',
						at: Date.now(),
						appState,
						detail: `${isFatal ? 'FATAL ' : ''}${err?.name || 'Error'}: ${err?.message || String(err)}`,
					})
					if (getSettings().toastOnStall)
						toast(`JS error: ${err?.message || err}`)
				} catch {}
				try {
					prev?.(err, isFatal)
				} catch {}
			})
			cleanup(() => {
				try {
					EU.setGlobalHandler(prev)
				} catch {}
			})
		}
	},
	SettingsComponent,
})

function clock(at: number): string {
	const d = new Date(at)
	const p = (n: number) => `${n}`.padStart(2, '0')
	return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function fmt(e: Entry): string {
	const ts = clock(e.at)
	switch (e.kind) {
		case 'freeze': {
			const secs = Math.round((e.durationMs ?? 0) / 100) / 10
			return `🥶 FREEZE ~${secs}s  [${ts}]${e.detail ? `\n     ${e.detail}` : ''}`
		}
		case 'resume': {
			const secs = Math.round((e.bgForMs ?? 0) / 1000)
			return `▶️  resumed (was in background ~${secs}s)  [${ts}]`
		}
		case 'background':
			return `⏸  backgrounded  [${ts}]`
		case 'error':
			return `⚠️  ${e.detail ?? 'error'}  [${ts}]`
		case 'started':
			return `== ${e.detail ?? 'started'}  [${ts}] ==`
		default:
			return `· ${e.detail ?? ''}  [${ts}]`
	}
}

function logText(): string {
	return events.map(fmt).join('\n') || 'Nothing logged yet.'
}

function SettingsComponent({ api }: { api: any }) {
	const rerender = useReRender()
	useEffect(() => {
		listeners.add(rerender)
		return () => {
			listeners.delete(rerender)
		}
	}, [rerender])

	const stored: Stored = { ...DEFAULT_STORED, ...api.jsonStorage.use() }
	const settings: Settings = { ...DEFAULTS, ...stored.settings }
	const set = (patch: Partial<Settings>) =>
		api.jsonStorage.set(
			{
				settings: { ...settings, ...patch },
				log: api.jsonStorage.cache?.log ?? [],
			},
			true,
		)

	const freezeCount = events.filter(e => e.kind === 'freeze').length

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/semibold">Freeze Watchdog</Text>
				<Text variant="text-sm/normal" color="text-muted">
					A heartbeat watches the JS thread. When Discord freezes and then
					recovers, the stall is logged below with how long it lasted. Gaps that
					happen while the app is in the background are the OS suspending it,
					not a freeze, so they're logged separately. If the whole app is truly
					dead (not just slow), nothing in here can catch it — only
					force-quitting from your phone will.
				</Text>

				<Stack direction="horizontal" spacing={8}>
					<Button
						text="Reload Discord"
						variant="primary"
						size="sm"
						onPress={reload}
					/>
					<Button
						text="Copy log"
						variant="secondary"
						size="sm"
						onPress={() => {
							void Clipboard.setString(logText())
							toast('Copied the log')
						}}
					/>
					<Button
						text="Clear"
						variant="destructive"
						size="sm"
						onPress={() => {
							events = []
							persistLog([])
							rerender()
						}}
					/>
				</Stack>

				<TableRowGroup title="Behaviour">
					<TableSwitchRow
						label="Toast when a freeze is caught"
						subLabel="Pops a small message the moment a freeze or JS error is detected"
						value={settings.toastOnStall}
						onValueChange={(toastOnStall: boolean) => set({ toastOnStall })}
					/>
					<TableSwitchRow
						label="Auto-reload after a long freeze"
						subLabel={`Reloads Discord automatically if it freezes for more than ${Math.round(
							settings.autoReloadMs / 1000,
						)}s and then recovers. A fully dead app can't be caught this way.`}
						value={settings.autoReload}
						onValueChange={(autoReload: boolean) => set({ autoReload })}
					/>
					<TableSwitchRow
						label="Record recent actions before a freeze"
						subLabel="Keeps the last few internal actions so a freeze line shows what was happening just before"
						value={settings.logFluxBeforeFreeze}
						onValueChange={(logFluxBeforeFreeze: boolean) =>
							set({ logFluxBeforeFreeze })
						}
					/>
				</TableRowGroup>

				<TableRowGroup>
					<TableRow label="Reload Discord now" arrow onPress={reload} />
				</TableRowGroup>

				<Text variant="text-xs/medium" color="text-muted">
					{freezeCount} freeze{freezeCount === 1 ? '' : 's'} · {events.length}{' '}
					log entries (newest first)
				</Text>
				<Text variant="text-xs/normal" selectable>
					{logText()}
				</Text>
			</Stack>
		</ScrollView>
	)
}
