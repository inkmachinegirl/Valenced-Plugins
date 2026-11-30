import { Design } from '@valenced/discord/design'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { onModuleFinishedImporting } from '@valenced/discord/utils/modules/metro/subscriptions'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useState } from 'react'
import { ScrollView } from 'react-native'

/**
 * Remove Activity, test build: finds the Discord code behind your profile's Recent activity and
 * PC's "Clear Game History", without calling any of it.
 *
 * As Discord loads modules, it notes (1) any whose path is about content inventory, recent
 * activity, game history or profile activity, with the names of what they export, and (2) any
 * module anywhere exporting a function whose name sounds like clearing or hiding activity. The
 * list is shown in the settings with a Copy button, to build the real "Remove from profile" from.
 */

const ABOUT = /content_?inventory|recent_?activit|game_?history|played_?game|user_profile[^.]*activit|activit[^/]*(card|row|item|entry|tab|section|feed|list)[^/]*\.tsx$/i
const ACTION = /^(clear|hide|remove|delete|dismiss|unshare)[A-Za-z]*(game|history|activit|content|entry|entries|inventory|played)/i

const found = new Map<string, string>()

function describe(path: string) {
	try {
		const mod = lookupModuleWithImportedPath<any>(path)?.[0]
		if (!mod || typeof mod !== 'object') return ''
		const keys = Object.keys(mod).slice(0, 30)
		return keys
			.map(k => {
				const v = mod[k]
				return typeof v === 'function' ? `${k}()` : k
			})
			.join(', ')
	} catch {
		return ''
	}
}

function note(path: string) {
	if (found.has(path)) return
	if (ABOUT.test(path)) {
		found.set(path, describe(path))
		return
	}
	try {
		const mod = lookupModuleWithImportedPath<any>(path)?.[0]
		if (!mod || typeof mod !== 'object') return
		const hits = Object.keys(mod).filter(k => typeof mod[k] === 'function' && ACTION.test(k))
		if (hits.length) found.set(path, `${hits.map(h => `${h}()`).join(', ')} (named like an action)`)
	} catch {}
}

function SettingsPage() {
	const { Stack, Text, Button, TableRowGroup, TableRow } = Design as any
	const [, refresh] = useState(0)
	const lines = [...found.entries()].map(([p, d]) => `${p}${d ? `: ${d}` : ''}`)
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/medium">
					1. Open your profile and its Activity tab (and tap a card if you can).{'\n'}2. Come back here, tap
					Refresh, then Copy and send the list to Satou's Claude.
				</Text>
				<Stack direction="horizontal" spacing={8}>
					<Button text="Refresh" variant="secondary" onPress={() => refresh(n => n + 1)} />
					<Button
						text={`Copy (${lines.length})`}
						onPress={() => void Clipboard.setString(lines.join('\n') || 'nothing found')}
					/>
				</Stack>
				<TableRowGroup title={`Found (${lines.length})`}>
					{lines.length ? (
						lines.map(l => <TableRow key={l} label={l.split(':')[0]} subLabel={l.split(': ').slice(1).join(': ') || undefined} />)
					) : (
						<TableRow label="Nothing yet" subLabel="Open your profile's Activity tab first." />
					)}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup }) {
		cleanup(
			onModuleFinishedImporting((_id: unknown, path: string) => {
				try {
					note(path)
				} catch {}
			}),
			() => found.clear(),
		)
	},
	SettingsComponent: SettingsPage,
})
