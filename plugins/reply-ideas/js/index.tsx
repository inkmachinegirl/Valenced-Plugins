import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { chatbarStatus, installChatbar } from './chatbar'
import { inputStatus, patchInput } from './input'
import { MOODS, moodById, readMood } from './mood'
import { openPanel, PanelHost } from './panel'
import { ideas, TONES, TOTAL_LINES } from './replies'
import type { PanelOptions } from './panel'
import type { ToneId } from './replies'

/**
 * Reply Ideas: a button by the emoji button. It reads the message you're answering (the one you
 * pressed Reply on, or the other person's latest), guesses its mood, and offers replies in the tone
 * you pick. Offline: nothing leaves the phone.
 */

interface Settings {
	button: boolean
	tapSends: boolean
	keepOpen: boolean
	animations: boolean
	size: 'small' | 'medium' | 'large'
	tone: ToneId
	/** Tones turned off. */
	hidden: ToneId[]
}

const DEFAULTS: Settings = {
	button: true,
	tapSends: false,
	keepOpen: false,
	animations: true,
	size: 'small',
	tone: 'friendly',
	hidden: [],
}

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
const save = (patch: Partial<Settings>) =>
	storage?.set?.({ ...settings(), ...patch }, true)

const shownTones = (s = settings()): ToneId[] => {
	const list = TONES.map(t => t.id).filter(id => !s.hidden.includes(id))
	return list.length ? list : ['friendly']
}

const options: PanelOptions = {
	animations: () => settings().animations !== false,
	tapSends: () => settings().tapSends,
	keepOpen: () => settings().keepOpen,
	size: () => settings().size,
	tones: () => shownTones(),
	tone: () => settings().tone,
	setTone: tone => {
		if (tone !== settings().tone) save({ tone })
	},
}

function TryIt() {
	const { Text, TextInput } = Design as any
	const [text, setText] = useState('')
	if (!TextInput) return null
	const r = text.trim() ? readMood(text) : undefined
	const top = r ? moodById(r.moods[0]) : undefined
	return (
		<View style={{ padding: 12, gap: 6 }}>
			<TextInput
				placeholder="Type a message to see its mood"
				value={text}
				onChange={setText}
				isClearable
			/>
			{r && top ? (
				<>
					<Text variant="text-sm/semibold">
						{r.moods
							.map(id => `${moodById(id).emoji} ${moodById(id).label}`)
							.join(' · ')}
					</Text>
					<Text variant="text-sm/medium" color="text-muted">
						{ideas(top.id, settings().tone).slice(0, 3).join('  ·  ')}
					</Text>
				</>
			) : null}
		</View>
	)
}

function SettingsPage() {
	const {
		Stack,
		Text,
		TableRowGroup,
		TableRow,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
		Button,
	} = Design as any
	const [s, setS] = useState(settings)
	const set = (patch: Partial<Settings>) => {
		save(patch)
		setS({ ...s, ...patch })
	}
	const shown = shownTones(s)
	return (
		<ScrollView
			contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={16}>
				<Text variant="text-md/normal">
					The speech bubble by the emoji button reads the message you're
					answering (the one you pressed Reply on, or the other person's
					latest), guesses its mood, and offers replies in the tone you pick:{' '}
					{TOTAL_LINES} lines over {MOODS.length} moods and {TONES.length}{' '}
					tones. Tap one to add it to your message, hold one to send it. All on
					your phone, nothing is sent anywhere.
				</Text>
				<TableRowGroup title="Options">
					<TableSwitchRow
						label="Button in the chat bar"
						value={s.button}
						onValueChange={(button: boolean) => set({ button })}
					/>
					<TableSwitchRow
						label="Tap sends right away"
						subLabel="Instead of adding it to your message"
						value={s.tapSends}
						onValueChange={(tapSends: boolean) => set({ tapSends })}
					/>
					<TableSwitchRow
						label="Keep the panel open"
						subLabel="After adding a reply"
						value={s.keepOpen}
						onValueChange={(keepOpen: boolean) => set({ keepOpen })}
					/>
					<TableSwitchRow
						label="Animations"
						subLabel="The panel slides up. Off: it just appears."
						value={s.animations !== false}
						onValueChange={(animations: boolean) => set({ animations })}
					/>
				</TableRowGroup>
				<TableRadioGroup
					title="Panel size"
					value={s.size}
					onChange={(size: Settings['size']) => set({ size })}
				>
					<TableRadioRow label="Small" value="small" />
					<TableRadioRow label="Medium" value="medium" />
					<TableRadioRow label="Large" value="large" />
				</TableRadioGroup>
				<TableRowGroup title="Try it">
					<TryIt />
				</TableRowGroup>
				<TableRowGroup
					title={`Tones (${shown.length} of ${TONES.length} shown · opens on ${TONES.find(t => t.id === s.tone)?.label ?? 'Friendly'})`}
				>
					{TONES.map(t => (
						<TableSwitchRow
							key={t.id}
							label={`${t.emoji} ${t.label}`}
							subLabel={ideas('neutral', t.id).slice(0, 2).join('  ·  ')}
							value={!s.hidden.includes(t.id)}
							disabled={shown.length === 1 && shown[0] === t.id}
							onValueChange={(on: boolean) =>
								set({
									hidden: on
										? s.hidden.filter(x => x !== t.id)
										: [...s.hidden, t.id],
								})
							}
						/>
					))}
				</TableRowGroup>
				<TableRowGroup title="Status">
					<TableRow
						label="Chat bar"
						subLabel={
							chatbarStatus.hooked ? 'Hooked' : 'Waiting for a chat to open'
						}
					/>
					<TableRow
						label="Adding to your message"
						subLabel={
							inputStatus.hooked ? 'Ready' : 'Not found yet (it sends instead)'
						}
					/>
				</TableRowGroup>
				{Button ? (
					<Button
						text="Open for the last chat"
						onPress={() => openPanel(options)}
					/>
				) : null}
				<PanelHost />
			</Stack>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(
			patchInput(),
			installChatbar({
				onPress: () => openPanel(options),
				enabled: () => settings().button,
			}),
			() => (storage = undefined),
		)
	},
	SettingsComponent: SettingsPage,
})
