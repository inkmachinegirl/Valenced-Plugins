import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { Design } from '@valenced/discord/design'
import { listeners, resolve } from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Settings } from './shared'

const { TableRowGroup, TableSwitchRow } = Design

type Props = ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>

interface SettingItem {
	key: keyof Settings
	icon: string
	label: string
	subLabel: string
}

const CALL_ITEMS: SettingItem[] = [
	{
		key: 'hideInCall',
		icon: 'EyeSlashIcon',
		label: 'Hide bar during a call',
		subLabel:
			'Off by default. While you\u2019re connected to a voice call, hide the whole account bar (not just on the call screen) so the stacked second row is gone.',
	},
]

const BUTTON_ITEMS: SettingItem[] = [
	{
		key: 'mute',
		icon: 'MicrophoneIcon',
		label: 'Mute',
		subLabel: 'Show a mute toggle in the You Bar.',
	},
	{
		key: 'deafen',
		icon: 'HeadphonesIcon',
		label: 'Deafen',
		subLabel: 'Show a deafen toggle in the You Bar.',
	},
	{
		key: 'settings',
		icon: 'SettingsIcon',
		label: 'Settings',
		subLabel: 'Show a User Settings button in the You Bar.',
	},
	{
		key: 'dm',
		icon: 'ChatIcon',
		label: 'Direct Messages',
		subLabel: 'Show a button that jumps to your DMs.',
	},
	{
		key: 'favorites',
		icon: 'StarIcon',
		label: 'Favorites',
		subLabel: 'Show a button that opens your Favorites.',
	},
]

export default function SettingsComponent({
	api: { jsonStorage: storage },
}: Props) {
	const settings = resolve(storage.use())

	const row = ({ key, icon, label, subLabel }: SettingItem) => (
		<TableSwitchRow
			key={key}
			icon={<TableRowAssetIcon name={icon} />}
			label={label}
			subLabel={subLabel}
			value={settings[key]}
			onValueChange={value => {
				storage.set({ [key]: value })
				for (const rerender of listeners) rerender()
			}}
		/>
	)

	return (
		<Page>
			<TableRowGroup title="In a call">{CALL_ITEMS.map(row)}</TableRowGroup>
			<TableRowGroup
				title="You Bar buttons"
				description="Desktop-style buttons added to the left of the notification bell."
			>
				{BUTTON_ITEMS.map(row)}
			</TableRowGroup>
		</Page>
	)
}
