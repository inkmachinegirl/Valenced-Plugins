import { Design } from '@valenced/discord/design'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, before } from '@valenced/patcher'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { findModule } from './find'

/**
 * Keeps Discord's expression picker (emoji / GIFs / stickers) open after you send from it.
 *
 * How the picker closes (bleelblep's trace of the 352.2 bundle, from UI Tweaks' "keep the GIF
 * picker open", GPL-3.0):
 *
 * - `modules/chat_input/native/useChatInputRefs.tsx` builds the chat box's handle,
 *   `chatInput.current`, with methods such as `handleSelectGIF`, `dismissKeyboard` and
 *   `openSystemKeyboard`.
 * - The picker's send handlers call a `handleSelect…` method, which sends with Discord's own
 *   `sendMessage` / `sendStickers` and then calls `dismissKeyboard()`; the picker then calls
 *   `openSystemKeyboard()`. Those two calls are what close it.
 *
 * So for a moment after a sticker, GIF or emoji is picked, one `dismissKeyboard` and one
 * `openSystemKeyboard` are skipped. The send itself is Discord's own call, unchanged. Methods are
 * matched by name (GIF / Sticker / Emoji), so builds that name them a little differently still
 * work; `sendStickers` also counts as a sticker pick, in case the picker sends stickers directly.
 */

type Kind = 'sticker' | 'gif' | 'emoji'
type Settings = { sticker: boolean; gif: boolean; emoji: boolean }
const DEFAULTS: Settings = { sticker: true, gif: true, emoji: true }

const REFS = 'modules/chat_input/native/useChatInputRefs.tsx'
const WRAPPED = Symbol.for('dev.ketsuyumi.keep-picker-open.wrapped')
/** How long after a pick the close calls are skipped (ms). */
const WINDOW = 1500

let storage: any
/** False once the plugin stops: chat boxes wrapped earlier then behave as Discord's own. */
let active = false
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

/** What a pick may still skip: one of each close call, until `until`. */
let armed: { kind: Kind; until: number; dismiss: boolean; open: boolean } | undefined

const diag = {
	refs: 'Not loaded yet (open a chat)',
	methods: [] as string[],
	picks: [] as string[],
	sendStickers: 'Not found yet',
	last: 'Nothing sent yet',
}

const LABEL: Record<Kind, string> = { sticker: 'Sticker', gif: 'GIF', emoji: 'Emoji' }

function kindOf(name: string): Kind | undefined {
	if (/gif/i.test(name)) return 'gif'
	if (/sticker/i.test(name)) return 'sticker'
	if (/emoji/i.test(name)) return 'emoji'
	return undefined
}

function arm(kind: Kind) {
	if (!active) return
	if (!settings()[kind]) {
		diag.last = `${LABEL[kind]} sent: picker closed (off in settings)`
		armed = undefined
		return
	}
	armed = { kind, until: Date.now() + WINDOW, dismiss: true, open: true }
	diag.last = `${LABEL[kind]} sent: keeping the picker open`
}

/** Whether this close call should be skipped, and notes it. */
function skip(which: 'dismiss' | 'open'): boolean {
	const a = armed
	if (!active || !a || Date.now() > a.until || !a[which]) return false
	a[which] = false
	if (!a.dismiss && !a.open) armed = undefined
	diag.last = `${LABEL[a.kind]} sent: kept the picker open (skipped ${
		which === 'dismiss' ? 'dismissKeyboard' : 'openSystemKeyboard'
	})`
	return true
}

function wrap(input: any) {
	if (!input || typeof input !== 'object' || input[WRAPPED]) return
	const { dismissKeyboard, openSystemKeyboard } = input
	if (typeof dismissKeyboard !== 'function' && typeof openSystemKeyboard !== 'function') return
	input[WRAPPED] = true

	const names: string[] = []
	for (const key of Object.keys(input)) if (typeof input[key] === 'function') names.push(key)
	diag.methods = names
	diag.refs = 'Found'

	const picks: string[] = []
	for (const key of names) {
		if (key === 'dismissKeyboard' || key === 'openSystemKeyboard') continue
		if (!/^(handle|on|send|insert|select)/i.test(key)) continue
		const kind = kindOf(key)
		if (!kind) continue
		const orig = input[key]
		input[key] = function (this: unknown, ...args: unknown[]) {
			arm(kind)
			return Reflect.apply(orig, this, args)
		}
		picks.push(key)
	}
	diag.picks = picks

	if (typeof dismissKeyboard === 'function')
		input.dismissKeyboard = function (this: unknown, ...args: unknown[]) {
			if (skip('dismiss')) return undefined
			return Reflect.apply(dismissKeyboard, this, args)
		}
	if (typeof openSystemKeyboard === 'function')
		input.openSystemKeyboard = function (this: unknown, ...args: unknown[]) {
			if (skip('open')) return undefined
			return Reflect.apply(openSystemKeyboard, this, args)
		}
}

/** The handle may be filled in after the hook returns (on mount), so look again shortly after. */
function wrapRefs(refs: any) {
	const ref = refs?.chatInput
	if (!ref || typeof ref !== 'object') return
	if (ref.current) wrap(ref.current)
	else
		setTimeout(() => {
			try {
				wrap(ref.current)
			} catch {}
		}, 0)
}

function SettingsPage() {
	const { Stack, Text, TableRow, TableRowGroup, TableSwitchRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) => storage?.set?.({ ...s, ...patch }, true)
	const [, refresh] = useState(0)
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<TableRowGroup title="Keep the picker open after">
					<TableSwitchRow
						label="Sending a sticker"
						value={s.sticker}
						onValueChange={(sticker: boolean) => set({ sticker })}
					/>
					<TableSwitchRow
						label="Sending a GIF"
						value={s.gif}
						onValueChange={(gif: boolean) => set({ gif })}
					/>
					<TableSwitchRow
						label="Picking an emoji"
						subLabel="Discord usually keeps it open for emoji already; this covers builds that don't."
						value={s.emoji}
						onValueChange={(emoji: boolean) => set({ emoji })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Status (tap to refresh)">
					<TableRow
						label="Chat box"
						subLabel={diag.refs}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Last send"
						subLabel={diag.last}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Watched"
						subLabel={
							(diag.picks.length ? diag.picks.join(', ') : 'none yet') +
							`\nsendStickers: ${diag.sendStickers}`
						}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Chat box methods"
						subLabel={diag.methods.length ? diag.methods.join(', ') : 'none yet'}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>
				<Text variant="text-xs/medium" color="text-muted">
					If the picker still closes, send a sticker, come back here and screenshot this page.
				</Text>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		active = true
		cleanup(
			findModule(REFS, [], (mod: any) => {
				if (typeof mod?.default !== 'function') {
					diag.refs = 'useChatInputRefs has an unknown shape'
					return
				}
				diag.refs = 'Loaded (waiting for a chat box)'
				cleanup(
					after(mod, 'default', (refs: any) => {
						try {
							wrapRefs(refs)
						} catch {}
						return refs
					}),
				)
			}),
		)
		// Stickers may be sent straight from the picker: count those as sticker picks too.
		let stickersDone = false
		cleanup(
			getModules((withProps as any)('sendStickers', 'sendMessage'), (mod: any) => {
				if (stickersDone || typeof mod?.sendStickers !== 'function') return
				stickersDone = true
				diag.sendStickers = 'Found'
				cleanup(
					before(mod, 'sendStickers', (args: any) => {
						try {
							arm('sticker')
						} catch {}
						return args
					}),
				)
			}) as any,
		)
		cleanup(() => {
			active = false
			armed = undefined
			storage = undefined
		})
	},
	SettingsComponent: SettingsPage,
})
