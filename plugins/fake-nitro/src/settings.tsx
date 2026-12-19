import { TableRowAssetIcon } from '@valenced/components'
import Page from '@valenced/components/Page'
import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { ScrollView } from 'react-native'
import { DIAG } from '.'
import type { FakeNitroSettingsComponentProps } from '.'

const {
	Slider,
	Stack,
	Text,
	TableRadioGroup,
	TableRadioRow,
	TableRow,
	TableRowGroup,
	TableSwitchRow,
} = Design

const emojiSizeLadder = [32, 48, 64, 128, 160, 256, 512] as const
const stickerSizeLadder = [32, 64, 128, 160, 256, 512] as const

export function SettingsComponent({ api }: FakeNitroSettingsComponentProps) {
	return (
		<Page>
			<ScrollView>
				<Stack spacing={24}>
					<Diagnostics />
					<EmojisSettings api={api} />
					<StickersSettings api={api} />
					<ExpressionsSettings api={api} />
					<StreamSettings api={api} />
				</Stack>
			</ScrollView>
		</Page>
	)
}

function Diagnostics() {
	const text = DIAG.length ? DIAG.join('\n') : 'No diagnostics captured yet.'
	return (
		<TableRowGroup title="Diagnostics (debug build)">
			<TableRow
				label="Copy diagnostics"
				subLabel="Tap to copy, then paste it back so the bypass can be fixed."
				onPress={() => void Clipboard.setString(text)}
			/>
			<TableRow
				label="Status"
				subLabel={<Text variant="text-xs/normal">{text}</Text>}
			/>
		</TableRowGroup>
	)
}

function EmojisSettings({ api }: FakeNitroSettingsComponentProps) {
	const settings = api.jsonStorage.use(x => x.expressions)!.expressions

	return (
		<TableRowGroup title="Emojis" hasIcons>
			<TableSwitchRow
				icon={<TableRowAssetIcon name="LinkIcon" />}
				label="Send custom emojis"
				subLabel="Transform unavailable emojis into links when sending messages."
				value={settings.emojis.size > 0}
				onValueChange={enabled =>
					api.jsonStorage.set({
						expressions: {
							emojis: { size: enabled ? 48 : 0 },
						},
					})
				}
			/>
			<TableSwitchRow
				icon={<TableRowAssetIcon name="ReactionIcon" />}
				label="Transform emoji links"
				subLabel="Display emoji links as actual emojis in chat."
				value={settings.emojis.transform}
				onValueChange={transform =>
					api.jsonStorage.set({
						expressions: {
							emojis: { transform },
						},
					})
				}
			/>
			{settings.emojis.size > 0 && (
				<TableRow
					label="Emoji size"
					trailing={
						<TableRow.TrailingText text={`${settings.emojis.size}px`} />
					}
					subLabel={
						<Slider
							maximumValue={emojiSizeLadder.length - 1}
							minimumValue={0}
							onValueChange={index => {
								const size = emojiSizeLadder[Math.round(index)]
								if (size !== undefined) {
									api.jsonStorage.set({
										expressions: {
											emojis: { size },
										},
									})
								}
							}}
							startIcon={
								<TableRow.TrailingText text={emojiSizeLadder[0].toString()} />
							}
							endIcon={
								<TableRow.TrailingText
									text={emojiSizeLadder.at(-1)!.toString()}
								/>
							}
							step={1}
							value={
								emojiSizeLadder.indexOf(
									settings.emojis.size as (typeof emojiSizeLadder)[number],
								) ?? 1
							}
						/>
					}
				/>
			)}
		</TableRowGroup>
	)
}

function StickersSettings({ api }: FakeNitroSettingsComponentProps) {
	const settings = api.jsonStorage.use(x => x.expressions)!.expressions

	return (
		<TableRowGroup title="Stickers" hasIcons>
			<TableSwitchRow
				icon={<TableRowAssetIcon name="LinkIcon" />}
				label="Send custom stickers"
				subLabel="Transform unavailable stickers into links when sending messages."
				value={settings.stickers.size > 0}
				onValueChange={enabled =>
					api.jsonStorage.set({
						expressions: {
							stickers: { size: enabled ? 160 : 0 },
						},
					})
				}
			/>
			<TableSwitchRow
				icon={<TableRowAssetIcon name="StickerIcon" />}
				label="Transform sticker links"
				subLabel="Display sticker links as actual stickers in chat."
				value={settings.stickers.transform}
				onValueChange={transform =>
					api.jsonStorage.set({
						expressions: {
							stickers: { transform },
						},
					})
				}
			/>
			{settings.stickers.size > 0 && (
				<TableRow
					label="Sticker size"
					trailing={
						<TableRow.TrailingText text={`${settings.stickers.size}px`} />
					}
					subLabel={
						<Slider
							maximumValue={stickerSizeLadder.length - 1}
							minimumValue={0}
							onValueChange={index => {
								const size = stickerSizeLadder[Math.round(index)]
								if (size !== undefined) {
									api.jsonStorage.set({
										expressions: {
											stickers: { size },
										},
									})
								}
							}}
							startIcon={
								<TableRow.TrailingText text={stickerSizeLadder[0].toString()} />
							}
							endIcon={
								<TableRow.TrailingText
									text={stickerSizeLadder.at(-1)!.toString()}
								/>
							}
							step={1}
							value={
								stickerSizeLadder.indexOf(
									settings.stickers.size as (typeof stickerSizeLadder)[number],
								) ?? 3
							}
						/>
					}
				/>
			)}
		</TableRowGroup>
	)
}

function ExpressionsSettings({ api }: FakeNitroSettingsComponentProps) {
	const settings = api.jsonStorage.use(x => x.expressions)!.expressions

	return (
		<Stack spacing={8}>
			<TableRowGroup title="Expressions">
				<TableSwitchRow
					icon={<TableRowAssetIcon name="ForumWarningIcon" />}
					label="Check embed permissions"
					subLabel="Check if you have permission to send embeds before transforming expressions."
					value={settings.checkPermission}
					onValueChange={checkPermission =>
						api.jsonStorage.set({
							expressions: { checkPermission },
						})
					}
				/>
			</TableRowGroup>
			<TableRadioGroup
				defaultValue={settings.hyperlink}
				onChange={v => {
					api.jsonStorage.set({
						expressions: { hyperlink: v },
					})
				}}
			>
				<TableRadioRow
					label="No hyperlink"
					subLabel="Use normal URLs."
					value={false}
				/>
				<TableRadioRow
					label="Hyperlink with name"
					subLabel="Hyperlink expressions with their names."
					value="name"
				/>
				<TableRadioRow
					label="Invisible hyperlink"
					subLabel="Hyperlink expressions with invisible characters."
					value="invisible"
				/>
			</TableRadioGroup>
		</Stack>
	)
}

function StreamSettings({ api }: FakeNitroSettingsComponentProps) {
	const stream = api.jsonStorage.use(x => 'stream' in x)!.stream

	return (
		<TableRowGroup title="Streaming">
			<TableSwitchRow
				icon={<TableRowAssetIcon name="ScreenStreamIcon" />}
				label="Higher quality streaming"
				subLabel="Stream higher quality video in voice calls."
				value={stream}
				onValueChange={stream =>
					api.jsonStorage.set({
						stream,
					})
				}
			/>
		</TableRowGroup>
	)
}
