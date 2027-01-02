import * as components from '@valenced/components'
import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import * as ReactNative from 'react-native'
import { status } from '../lib/save'
import { update, useSettings } from '../lib/settings'
import { rowIcon } from './icon'

/** One option, and how saving went. */
export default function Settings() {
	const [, refresh] = useState(0)
	const s = useSettings()
	// Read per-render, never at module scope -- see docs/coding-rules.md rule 1.
	const { Page } = components
	const { ScrollView } = ReactNative
	const { Stack, TableRowGroup, TableRow, TableSwitchRow } = Design as any

	return (
		<Page>
			<ScrollView>
				<Stack spacing={24}>
					<TableRowGroup hasIcons>
						<TableRow
							label="How it works"
							subLabel="Tap a profile picture, banner or server icon to open it full size, then tap Save. In your own profile editor, tap the pencil, then Save to phone. Long-press a server profile picture to see the main one."
							icon={rowIcon('ImageIcon', 'ic_image')}
						/>
					</TableRowGroup>
					<TableRowGroup title="Animated pictures" hasIcons>
						<TableSwitchRow
							label="Full size animated pictures"
							subLabel="Open animated server icons, avatars and banners at the full 4096px instead of 1024px. Much heavier: the app can freeze for a few seconds while one plays."
							icon={rowIcon('GifIcon', 'ic_gif')}
							value={Boolean(s.fullSizeAnimated)}
							onValueChange={(value: boolean) =>
								update({ fullSizeAnimated: value })
							}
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
					</TableRowGroup>
				</Stack>
			</ScrollView>
		</Page>
	)
}
