import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { DEFAULTS, startAnswers, status } from './answer'
import { PeoplePicker } from './people'
import type { Settings } from './answer'

/** Love You Too: answers "ily" and "i love you" from friends in your DMs. */

let storage: any

function SettingsPage() {
	const { Stack, Text, TextInput, TableRow, TableRowGroup, TableSwitchRow } =
		Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) =>
		storage?.set?.({ ...s, ...patch }, true)
	const [, refresh] = useState(0)
	const list = s.onlyChosen ? 'only' : 'skip'
	return (
		<ScrollView
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
		>
			<Stack spacing={24}>
				<Text variant="text-md/normal">
					Answers in one-to-one DMs, about 4 seconds after they say it. If you
					write something first, it doesn't send anything.
				</Text>
				<Stack spacing={8}>
					<Text variant="text-md/semibold">When they say “ily”</Text>
					<TextInput
						value={s.ily}
						placeholder={DEFAULTS.ily}
						onChange={(ily: string) => set({ ily })}
						isClearable
					/>
				</Stack>
				<Stack spacing={8}>
					<Text variant="text-md/semibold">
						When they say “love you” or “i love you”
					</Text>
					<TextInput
						value={s.love}
						placeholder={DEFAULTS.love}
						onChange={(love: string) => set({ love })}
						isClearable
					/>
				</Stack>
				<TableRowGroup title="Options">
					<TableSwitchRow
						label="Answer automatically"
						value={s.on}
						onValueChange={(on: boolean) => set({ on })}
					/>
					<TableSwitchRow
						label="Send as a reply"
						subLabel="Replies to their message, without a ping"
						value={s.asReply}
						onValueChange={(asReply: boolean) => set({ asReply })}
					/>
					<TableSwitchRow
						label="Only people I choose"
						subLabel="Off: all your friends, except the people you pick below"
						value={s.onlyChosen}
						onValueChange={(onlyChosen: boolean) => set({ onlyChosen })}
					/>
					<TableRow
						label="Last answer"
						subLabel={status.last}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>
				<Text variant="text-md/semibold">
					{s.onlyChosen
						? `Answer these people (${s.only.length})`
						: `Never answer (${s.skip.length})`}
				</Text>
				<PeoplePicker
					key={list}
					chosen={s[list]}
					onChange={ids => set({ [list]: ids })}
				/>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }: any) {
		storage = jsonStorage
		cleanup(() => {
			storage = undefined
		})
		try {
			cleanup(startAnswers(() => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })))
		} catch {}
	},
	SettingsComponent: SettingsPage,
})
