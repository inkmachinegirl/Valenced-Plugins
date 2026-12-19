import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { onAnyFluxEventDispatched } from '@valenced/discord/flux'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useReRender } from '@valenced/utils/react'
import { useEffect } from 'react'
import { AppState, ScrollView } from 'react-native'

/**
 * Call Drop Logger — diagnostic only.
 *
 * Records, with timestamps:
 *   - every app foreground/background transition (AppState), and
 *   - every Flux action whose type looks voice/call/connection related, plus (for a few seconds
 *     after the app backgrounds) every action type at all, so the teardown can't hide.
 *
 * When the call drops after you background the app, the log shows whether a JS action tore it down
 * (which we can then block) or whether nothing fired (meaning it's the OS / native layer, which a
 * plugin can't fix). Open the plugin's settings to read / copy / clear the log. It changes nothing
 * about how Discord behaves — the Flux hook always passes every event through untouched.
 */

const { Text, Button, Stack } = Design

const t0 = Date.now()
const MAX = 400
/** How long after backgrounding we log *every* action type, not just voice-ish ones. */
const CAPTURE_MS = 10_000

const events: string[] = []
let bgAt = 0
let captureUntil = 0
let lastType = ''
const listeners = new Set<() => void>()

/** Action types that are plausibly part of a voice connection / its teardown. */
const VOICE_RE =
	/VOICE|RTC|\bCALL\b|CALL_|STREAM|AUDIO|GATEWAY|CONNECT|DISCONNECT|CHANNEL_SELECT|MEDIA_ENGINE|SELF_MUTE|SELF_DEAF|SPEAKING/i

/** Types that mean "you just left / lost the call". */
const DROP_RE = /DISCONNECT|CALL_DELETE|RTC_DISCONNECT/i

function nowStamp(): string {
	const ms = Date.now() - t0
	if (bgAt) return `+${ms}ms (bg+${Date.now() - bgAt}ms)`
	return `+${ms}ms`
}

function push(line: string) {
	events.unshift(`${nowStamp()}  ${line}`)
	if (events.length > MAX) events.length = MAX
	for (const l of listeners)
		try {
			l()
		} catch {}
}

function toast(text: string) {
	try {
		;(ToastActionCreators as any).open('bg-call-logger', { text })
	} catch {}
}

/** Pull the interesting fields out of a payload without dumping the whole thing. */
function detail(p: any): string {
	const bits: string[] = []
	const add = (k: string) => {
		const v = p?.[k]
		if (v !== undefined && v !== null && typeof v !== 'object')
			bits.push(`${k}=${v}`)
	}
	add('channelId')
	add('guildId')
	add('state')
	add('reason')
	add('selfMute')
	add('selfDeaf')
	add('quality')
	if (p?.channelId === null) bits.push('channelId=null')
	return bits.length ? ` { ${bits.join(', ')} }` : ''
}

export default plugin({
	start({ cleanup }) {
		push(`== plugin started · AppState=${AppState.currentState} ==`)

		// AppState transitions.
		const sub = AppState.addEventListener('change', (state: string) => {
			if (state !== 'active') {
				bgAt = Date.now()
				captureUntil = Date.now() + CAPTURE_MS
			}
			push(`======== APPSTATE → ${state} ========`)
			if (state === 'active') bgAt = 0
		})
		cleanup(() => {
			try {
				sub?.remove?.()
			} catch {}
		})

		// Every Flux action. MUST return the payload unchanged, or events get blocked.
		cleanup(
			onAnyFluxEventDispatched((payload: any) => {
				try {
					const type = payload?.type
					if (typeof type === 'string') {
						const voiceish = VOICE_RE.test(type)
						if (voiceish) {
							push(`${type}${detail(payload)}`)
							if (
								DROP_RE.test(type) ||
								(type === 'VOICE_CHANNEL_SELECT' && payload?.channelId == null)
							) {
								push(`⚠️  CALL DROP candidate: ${type}`)
								toast(`Call-drop action: ${type}`)
							}
						} else if (Date.now() < captureUntil && type !== lastType) {
							// Within the post-background window, log other types too (deduped).
							push(`· ${type}`)
						}
						lastType = type
					}
				} catch {}
				return payload
			}),
		)
	},
	SettingsComponent,
})

function SettingsComponent() {
	const rerender = useReRender()
	useEffect(() => {
		listeners.add(rerender)
		return () => {
			listeners.delete(rerender)
		}
	}, [rerender])

	const text = events.join('\n') || 'Nothing logged yet.'

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={12}>
				<Text variant="text-md/semibold">Call Drop Logger</Text>
				<Text variant="text-sm/normal" color="text-muted">
					Join a voice call, then background the app (or lock the screen) until
					the call drops. Come back here and read the log from the top — the
					newest line is first. Look for what fires right after "APPSTATE →
					background": a line marked "CALL DROP candidate" is the action that
					ended your call. If nothing voice-related appears after backgrounding,
					it's the OS/native layer and a plugin can't stop it.
				</Text>
				<Stack direction="horizontal" spacing={8}>
					<Button
						text="Copy log"
						variant="primary"
						size="sm"
						onPress={() => {
							void Clipboard.setString(events.join('\n') || 'nothing logged')
							toast('Copied the log')
						}}
					/>
					<Button
						text="Refresh"
						variant="secondary"
						size="sm"
						onPress={() => rerender()}
					/>
					<Button
						text="Clear"
						variant="destructive"
						size="sm"
						onPress={() => {
							events.length = 0
							bgAt = 0
							rerender()
						}}
					/>
				</Stack>
				<Text variant="text-xs/medium" color="text-muted">
					{events.length} entries
				</Text>
				<Text variant="text-xs/normal" selectable>
					{text}
				</Text>
			</Stack>
		</ScrollView>
	)
}
