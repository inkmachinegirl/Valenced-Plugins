import { Design } from '@valenced/discord/design'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { installMenus } from './menus'
import { barSeen, installOverlay } from './overlay'
import {
	add,
	bindStorage,
	candidates,
	DEFAULTS,
	infoOf,
	move,
	remove,
	save,
	useSettings,
} from './shortcuts'
import type { Layout, Settings, Side, Size } from './shortcuts'

/**
 * Chat Shortcuts: chats and servers you pick as little round shortcuts above the You bar, while
 * you're not in a chat. Tap one to open it; hold it to move or remove it; the arrow puts them away
 * and brings them back. With more than a few they scroll.
 *
 * Add one by holding a DM, group DM, channel or server and choosing Add to shortcuts, or from
 * the search here.
 */

function SettingsPage() {
	const {
		Stack,
		TableRowGroup,
		TableRow,
		TableSwitchRow,
		TableRadioGroup,
		TableRadioRow,
		TextInput,
		Button,
	} = Design as any
	const s = useSettings()
	const [query, setQuery] = useState('')
	const [, tick] = useState(0)
	useEffect(() => {
		const t = setInterval(() => tick(n => n + 1), 2000)
		return () => clearInterval(t)
	}, [])
	const found = candidates(query, 30)
	return (
		<ScrollView
			style={{ flex: 1 }}
			contentContainerStyle={{ padding: 16 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={24}>
				<TableRowGroup title={`Your shortcuts (${s.shortcuts.length})`}>
					{s.shortcuts.length ? (
						s.shortcuts.map((sc, i) => {
							const info = infoOf(sc)
							return (
								<TableRow
									key={`${sc.kind}:${sc.id}`}
									label={info.name}
									subLabel={
										info.missing
											? "Can't find it (left, deleted, or not loaded yet)"
											: sc.kind === 'guild'
												? 'Server'
												: sc.kind === 'dm'
													? info.mark
														? 'Group DM'
														: 'DM'
													: 'Channel'
									}
									trailing={
										<View style={{ flexDirection: 'row', gap: 6 }}>
											<Button
												size="sm"
												variant="secondary"
												text="↑"
												disabled={i === 0}
												onPress={() => move(sc, -1)}
											/>
											<Button
												size="sm"
												variant="secondary"
												text="↓"
												disabled={i === s.shortcuts.length - 1}
												onPress={() => move(sc, 1)}
											/>
											<Button
												size="sm"
												variant="destructive"
												text="✕"
												onPress={() => remove(sc)}
											/>
										</View>
									}
								/>
							)
						})
					) : (
						<TableRow
							label="None yet"
							subLabel="Hold a DM, channel or server and choose Add to shortcuts, or search below."
						/>
					)}
				</TableRowGroup>

				<TableRowGroup title="Add">
					<View style={{ padding: 12 }}>
						<TextInput
							placeholder="Search DMs, servers and channels"
							value={query}
							onChange={setQuery}
							isClearable
						/>
					</View>
					{found.map(c => (
						<TableRow
							key={`${c.kind}:${c.id}`}
							label={c.name}
							subLabel={c.detail}
							onPress={() =>
								add({ kind: c.kind, id: c.id, guildId: c.guildId })
							}
							trailing={
								<Button
									size="sm"
									text="Add"
									onPress={() =>
										add({ kind: c.kind, id: c.id, guildId: c.guildId })
									}
								/>
							}
						/>
					))}
					{!found.length ? (
						<TableRow
							label={query ? 'Nothing matches' : 'Everything is added'}
						/>
					) : null}
				</TableRowGroup>

				<TableRadioGroup
					title="Layout"
					value={s.layout}
					onChange={(layout: Layout) => save({ layout })}
				>
					<TableRadioRow
						label="Column"
						subLabel="Stacked above the arrow"
						value="column"
					/>
					<TableRadioRow
						label="Row"
						subLabel="In a line beside the arrow"
						value="row"
					/>
				</TableRadioGroup>
				<TableRadioGroup
					title="Side"
					value={s.side}
					onChange={(side: Side) => save({ side })}
				>
					<TableRadioRow label="Right" value="right" />
					<TableRadioRow label="Left" value="left" />
				</TableRadioGroup>
				<TableRadioGroup
					title="Size"
					value={s.size}
					onChange={(size: Size) => save({ size })}
				>
					<TableRadioRow label="Small" value="small" />
					<TableRadioRow label="Normal" value="normal" />
					<TableRadioRow label="Large" value="large" />
				</TableRadioGroup>
				<TableRadioGroup
					title="Shown before they scroll"
					value={String(s.visible)}
					onChange={(v: string) => save({ visible: Number(v) })}
				>
					<TableRadioRow label="3" value="3" />
					<TableRadioRow label="4" value="4" />
					<TableRadioRow label="5" value="5" />
					<TableRadioRow label="6" value="6" />
				</TableRadioGroup>
				<TableRowGroup title="Show">
					<TableSwitchRow
						label="Unread and mention badges"
						value={s.badges}
						onValueChange={(badges: boolean) => save({ badges })}
					/>
					<TableRow
						label="You bar"
						subLabel={
							barSeen()
								? 'Found: shortcuts show above it when you are not in a chat'
								: 'Not seen yet: go to the server list once'
						}
					/>
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		bindStorage(jsonStorage)
		installOverlay(cleanup as never)
		installMenus(cleanup as never)
		cleanup(() => bindStorage(undefined))
	},
	SettingsComponent: SettingsPage,
})
