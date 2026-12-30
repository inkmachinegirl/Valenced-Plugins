import { Design } from '@valenced/discord/design'
import { getModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { instead } from '@valenced/patcher'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { pickerDiag, startPicker, stickerSent } from './picker'
import { reactionDiag, startReactions } from './reaction'
import { replyDiag, startReplies } from './reply'
import type { ReplySettings } from './reply'

/**
 * Keep Menus Open: app command screens, the emoji / GIF / sticker picker and the reaction picker
 * stay open after you send or react from them (the pickers are in picker.ts and reaction.ts). GIFs
 * and stickers can also go out as replies (reply.ts).
 *
 * App commands: after Send on an app command's screen (the App Launcher's command view, e.g.
 * Mudae's /wa), stay on that screen so you can send it again, instead of closing.
 *
 * The screen (modules/app_launcher/native/screens/command_view/AppLauncherCommandViewScreen.tsx)
 * sends with AppLauncherUtils.executeAppLauncherCommand (read off the module each time, with
 * commandOrigin APP_LAUNCHER_APPLICATION_VIEW = 2) and then: on success, closes the keyboard after
 * 300 ms; on failure, turns Send back on, stops the sending animation and stays. So the command is
 * sent exactly as Discord sends it, and once it has gone through, the screen is answered the way a
 * failure is, which resets it in place. Real errors still reach the screen as they are.
 */

const UTILS = 'modules/app_launcher/utils/AppLauncherUtils.tsx'
const COMMAND_VIEW = 2

interface Settings extends ReplySettings {
	/** App command screens. */
	on: boolean
	sticker: boolean
	gif: boolean
	emoji: boolean
	/** The reaction picker. */
	reaction: boolean
}
const DEFAULTS: Settings = {
	on: true,
	sticker: true,
	gif: true,
	emoji: true,
	reaction: true,
	reply: 'off',
	replyPing: false,
}
let storage: any

/** What the screen receives instead of success: it resets for another send. */
class StayOpen extends Error {
	constructor() {
		super('Sent (Keep Menus Open keeps this screen open)')
		this.name = 'StayOpen'
	}
}

function SettingsPage() {
	const {
		Stack,
		Text,
		TableRow,
		TableRowGroup,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
	} = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) =>
		storage?.set?.({ ...s, ...patch }, true)
	const [, refresh] = useState(0)
	const d = pickerDiag
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<TableRowGroup title="App commands">
					<TableSwitchRow
						label="Stay on the command after Send"
						subLabel="In the app command screen (like /wa), Send sends the command and keeps the screen open, ready to send again. Swipe it down or tap ✕ to close."
						value={s.on}
						onValueChange={(on: boolean) => set({ on })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Emoji, GIF and sticker picker">
					<TableSwitchRow
						label="Stay open after sending a sticker"
						value={s.sticker}
						onValueChange={(sticker: boolean) => set({ sticker })}
					/>
					<TableSwitchRow
						label="Stay open after sending a GIF"
						value={s.gif}
						onValueChange={(gif: boolean) => set({ gif })}
					/>
					<TableSwitchRow
						label="Stay open after picking an emoji"
						subLabel="Discord usually keeps it open for emoji already; this covers builds that don't."
						value={s.emoji}
						onValueChange={(emoji: boolean) => set({ emoji })}
					/>
				</TableRowGroup>

				<TableRadioGroup
					title="Send GIFs and stickers as a reply"
					value={s.reply}
					defaultValue={s.reply}
					onChange={(reply: Settings['reply']) => set({ reply })}
				>
					<TableRadioRow label="Off" subLabel="As Discord does" value="off" />
					<TableRadioRow
						label="Reply automatically"
						subLabel="To the message you pressed Reply on, for every GIF you send in a row; otherwise to the newest message from someone else"
						value="newest"
					/>
					<TableRadioRow
						label="Only after I press Reply"
						subLabel="The next GIFs and stickers keep replying to that same message"
						value="same"
					/>
				</TableRadioGroup>
				<TableRowGroup>
					<TableSwitchRow
						label="Ping them"
						subLabel="Off: automatic replies don't notify the person"
						value={s.replyPing}
						onValueChange={(replyPing: boolean) => set({ replyPing })}
					/>
					<TableRow
						label="Last reply"
						subLabel={`Sending: ${replyDiag.hook}\nLast: ${replyDiag.last}`}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>

				<TableRowGroup title="Reaction picker">
					<TableSwitchRow
						label="Stay open after picking a reaction"
						subLabel="Add several reactions in a row. Swipe it down or tap outside to close."
						value={s.reaction}
						onValueChange={(reaction: boolean) => set({ reaction })}
					/>
					<TableRow
						label="Status"
						subLabel={`Picker: ${reactionDiag.sheet}\nLast: ${reactionDiag.last}`}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>

				<TableRowGroup title="Picker status (tap to refresh)">
					<TableRow
						label="Chat box"
						subLabel={d.refs}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Last send"
						subLabel={d.last}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Watched"
						subLabel={d.picks.length ? d.picks.join(', ') : 'none yet'}
						onPress={() => refresh(n => n + 1)}
					/>
					<TableRow
						label="Chat box methods"
						subLabel={d.methods.length ? d.methods.join(', ') : 'none yet'}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>
				<Text variant="text-xs/medium" color="text-muted">
					If the picker still closes, send a sticker, come back here and
					screenshot this page.
				</Text>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		startPicker(cleanup, () => ({ ...DEFAULTS, ...(storage?.cache ?? {}) }))
		startReplies(
			cleanup,
			() => ({ ...DEFAULTS, ...(storage?.cache ?? {}) }),
			stickerSent,
		)
		startReactions(cleanup, () => (storage?.cache?.reaction ?? true) !== false)
		cleanup(
			getModuleWithImportedPath<any>(UTILS, mod => {
				if (typeof mod?.executeAppLauncherCommand !== 'function') return
				cleanup(
					instead(
						mod,
						'executeAppLauncherCommand',
						function (this: unknown, args: any[], orig: (...a: any[]) => any) {
							const result = Reflect.apply(orig, this, args)
							const on = (storage?.cache?.on ?? true) !== false
							if (
								!on ||
								args?.[0]?.commandOrigin !== COMMAND_VIEW ||
								typeof result?.then !== 'function'
							)
								return result
							const kept = Promise.resolve(result).then(() =>
								Promise.reject(new StayOpen()),
							)
							// The screen also chains a second .then without a catch; keep that quiet.
							kept.catch(() => {})
							return kept
						},
					),
				)
			}),
			() => {
				storage = undefined
			},
		)
	},
	SettingsComponent: SettingsPage,
})
