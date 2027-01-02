import Page from '@valenced/components/Page'
import { Design } from '@valenced/discord/design'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'
import { getLanguageName, LANGUAGES } from './languages'
import { liveStatus, translateOpenChannel } from './live'
import { placeName } from './places'
import { DefaultSettings } from './types'
import { LanguagePickerModal } from './ui/LanguagePickerModal'
import { ServerPickerModal } from './ui/ServerPickerModal'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Settings, TranslationProvider } from './types'

export default function SettingsComponent({
	api,
}: ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>) {
	const storage = api.jsonStorage
	const {
		Stack,
		TableRadioGroup,
		TableRadioRow,
		TableRow,
		TableRowGroup,
		TableSwitchRow,
	} = Design

	const stored = storage.use()
	const settings: Settings = { ...DefaultSettings, ...stored }

	const provider = settings.provider ?? DefaultSettings.provider
	const sourceLang = settings.sourceLang ?? DefaultSettings.sourceLang
	const targetLang = settings.targetLang ?? DefaultSettings.targetLang
	const sendSourceLang =
		settings.sendSourceLang ?? DefaultSettings.sendSourceLang
	const sendTargetLang =
		settings.sendTargetLang ?? DefaultSettings.sendTargetLang
	const autoTranslateSend =
		settings.autoTranslateSend ?? DefaultSettings.autoTranslateSend
	const { translateIncoming } = settings
	const replaceOriginal =
		settings.replaceOriginal ?? DefaultSettings.replaceOriginal
	const chatButtonEnabled =
		settings.chatButtonEnabled ?? DefaultSettings.chatButtonEnabled
	const chatButtonPosition =
		settings.chatButtonPosition ?? DefaultSettings.chatButtonPosition

	const { servers, sendServers, translateBios } = settings
	const [serverPicker, setServerPicker] = useState<'read' | 'send' | null>(null)
	/** What the row that opens the list says. */
	const chosen = (everywhere: boolean, ids: string[]) =>
		everywhere
			? 'All of them. Tap to pick only some'
			: ids.length
				? ids.map(placeName).join(', ')
				: 'None yet. Tap to pick'
	/** Picking a server means only the picked ones, so "everywhere" goes off. */
	const toggleServer = (id: string) => {
		const list = serverPicker === 'send' ? sendServers : servers
		const next = list.includes(id) ? list.filter(s => s !== id) : [...list, id]
		void storage.set(
			serverPicker === 'send'
				? { sendServers: next, autoTranslateSend: false }
				: { servers: next, translateIncoming: false },
		)
	}

	const [, refresh] = useState(0)
	// Leaving the page: the chat follows what was changed here.
	useEffect(() => translateOpenChannel, [])
	const [pickerMode, setPickerMode] = useState<
		'source' | 'target' | 'sendSource' | 'sendTarget' | null
	>(null)

	const currentPickerLang = () => {
		switch (pickerMode) {
			case 'source':
				return sourceLang
			case 'target':
				return targetLang
			case 'sendSource':
				return sendSourceLang
			case 'sendTarget':
				return sendTargetLang
			default:
				return 'en'
		}
	}

	const pickerTitle = () => {
		switch (pickerMode) {
			case 'source':
				return 'Select Receive Source Language'
			case 'target':
				return 'Select Receive Target Language'
			case 'sendSource':
				return 'Select Send Source Language'
			case 'sendTarget':
				return 'Select Send Target Language'
			default:
				return 'Select Language'
		}
	}

	return (
		<Page>
			<ScrollView
				style={{ flex: 1 }}
				contentContainerStyle={{ paddingBottom: 40 }}
				keyboardShouldPersistTaps="handled"
				showsVerticalScrollIndicator={true}
			>
				<Stack spacing={20}>
					<TableRadioGroup<TranslationProvider>
						title="Translation Service"
						value={provider}
						onChange={(selected: TranslationProvider) => {
							void storage.set({ provider: selected })
						}}
					>
						<TableRadioRow value="google" label="Google Translate (Free)" />
						<TableRadioRow value="microsoft" label="Microsoft Edge Direct" />
						<TableRadioRow value="mymemory" label="MyMemory (Free)" />
					</TableRadioGroup>

					<TableRowGroup title="Receive Languages (Incoming & Context Menu)">
						<TableRow
							label="Translate from"
							subLabel={getLanguageName(sourceLang)}
							onPress={() => setPickerMode('source')}
						/>
						<TableRow
							label="Translate to"
							subLabel={getLanguageName(targetLang)}
							onPress={() => setPickerMode('target')}
						/>
					</TableRowGroup>

					<TableRowGroup title="Send Languages (Outgoing Messages)">
						<TableRow
							label="Send from"
							subLabel={getLanguageName(sendSourceLang)}
							onPress={() => setPickerMode('sendSource')}
						/>
						<TableRow
							label="Send to"
							subLabel={getLanguageName(sendTargetLang)}
							onPress={() => setPickerMode('sendTarget')}
						/>
					</TableRowGroup>

					<TableRowGroup title="Translate what you read">
						<TableSwitchRow
							label="Everywhere"
							subLabel="Every chat you open, old messages and new ones"
							value={translateIncoming}
							onValueChange={(val: boolean) => {
								void storage.set({ translateIncoming: val })
							}}
						/>
						<TableRow
							label="Servers"
							subLabel={chosen(translateIncoming, servers)}
							onPress={() => setServerPicker('read')}
							arrow
						/>
						<TableSwitchRow
							label="Profile bios"
							subLabel="The About Me on other people's profiles"
							value={translateBios}
							onValueChange={(val: boolean) => {
								void storage.set({ translateBios: val })
							}}
						/>
						<TableSwitchRow
							label="Replace original content"
							subLabel="Off: the translation goes under the original"
							value={replaceOriginal}
							onValueChange={(val: boolean) => {
								void storage.set({ replaceOriginal: val })
							}}
						/>
					</TableRowGroup>

					<TableRowGroup title="Translate what you send">
						<TableSwitchRow
							label="Everywhere"
							subLabel="Every message you send, in every chat"
							value={autoTranslateSend}
							onValueChange={(val: boolean) => {
								void storage.set({ autoTranslateSend: val })
							}}
						/>
						<TableRow
							label="Servers"
							subLabel={chosen(autoTranslateSend, sendServers)}
							onPress={() => setServerPicker('send')}
							arrow
						/>
					</TableRowGroup>

					<TableRowGroup>
						<TableRow
							label="Last translation in chat (tap to refresh)"
							subLabel={liveStatus.last}
							onPress={() => refresh(n => n + 1)}
						/>
					</TableRowGroup>

					<TableRowGroup title="Chat Input Bar Button">
						<TableSwitchRow
							label="Show Chat Bar Button"
							subLabel="Show quick-toggle translator icon in chat input bar"
							value={chatButtonEnabled}
							onValueChange={(val: boolean) => {
								void storage.set({ chatButtonEnabled: val })
							}}
						/>
						<TableRadioGroup<'left' | 'right'>
							title="Button Position"
							value={chatButtonPosition}
							onChange={(val: 'left' | 'right') => {
								void storage.set({ chatButtonPosition: val })
							}}
						>
							<TableRadioRow
								value="right"
								label="Right (before emoji / send button)"
							/>
							<TableRadioRow
								value="left"
								label="Left (after attachments button)"
							/>
						</TableRadioGroup>
					</TableRowGroup>

					{serverPicker ? (
						<ServerPickerModal
							title={
								serverPicker === 'send'
									? 'Translate what you send in'
									: 'Translate what you read in'
							}
							picked={serverPicker === 'send' ? sendServers : servers}
							onToggle={toggleServer}
							onClose={() => setServerPicker(null)}
						/>
					) : null}

					{pickerMode !== null ? (
						<LanguagePickerModal
							visible={pickerMode !== null}
							title={pickerTitle()}
							current={currentPickerLang()}
							allowAuto={pickerMode === 'source' || pickerMode === 'sendSource'}
							languages={LANGUAGES}
							onSelect={(code: string) => {
								if (pickerMode === 'source') {
									void storage.set({ sourceLang: code })
								} else if (pickerMode === 'target') {
									void storage.set({ targetLang: code })
								} else if (pickerMode === 'sendSource') {
									void storage.set({ sendSourceLang: code })
								} else if (pickerMode === 'sendTarget') {
									void storage.set({ sendTargetLang: code })
								}
								setPickerMode(null)
							}}
							onClose={() => setPickerMode(null)}
						/>
					) : null}
				</Stack>
			</ScrollView>
		</Page>
	)
}
