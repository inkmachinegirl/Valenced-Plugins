import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { findManager, status, stopJob, watchManager } from './jobs'
import { startMenus } from './menus'
import { startSearch } from './search'

function SettingsPage() {
	const { Stack, TableRow, TableRowGroup } = Design as any
	const [, refresh] = useState(0)
	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
			<Stack spacing={24}>
				<TableRowGroup title="Where to find it">
					<TableRow label="A message" subLabel="Hold it, then Download all" />
					<TableRow
						label="An open picture"
						subLabel="Open the viewer's menu, then Save all. Shows when the message has more than one"
					/>
					<TableRow
						label="Search"
						subLabel="The Save all button in the Media and Files tabs"
					/>
				</TableRowGroup>
				<TableRowGroup title="Status (tap to refresh)">
					{Object.entries(status).map(([label, subLabel]) => (
						<TableRow
							key={label}
							label={label}
							subLabel={subLabel}
							onPress={() => refresh(n => n + 1)}
						/>
					))}
					<TableRow
						label="Discord's save function"
						subLabel={findManager() ? 'found' : 'not found'}
						onPress={() => refresh(n => n + 1)}
					/>
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup, logger }) {
		cleanup(stopJob)
		// One part failing must not take the others down.
		for (const start of [
			() => cleanup(watchManager()),
			() => startMenus(cleanup),
			() => startSearch(cleanup),
		])
			try {
				start()
			} catch (error) {
				logger.error('Bulk Downloads:', error)
			}
	},
	SettingsComponent: SettingsPage,
})
