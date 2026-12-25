import {
	ActionSheetActionCreators,
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { instead } from '@valenced/patcher'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import { useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { textColor } from './color'
import { findModule } from './find'
import {
	canSave,
	folderOf,
	folders,
	guildName,
	isGuild,
	mergeFolder,
	moveToFolder,
	newFolder,
	removeFromFolder,
	setSaver,
	unfolderAll,
} from './folders'

/**
 * "Move to folder" in a server's long-press menu. The menu draws
 * `GuildActionSheetActions.GuildActionSheetSecondaryActions({ guild })` from the module at render
 * time (as Review DB documents), so wrapping that export adds a group after it.
 */

/**
 * The small popup from long-pressing a server icon (Mark as Read, Notifications, More Options,
 * Server Info) is built in the server bar's gesture handler and handed to `showContextMenu`, with
 * the server ID as its key (folders have none). Rows are pushed onto that same array, as
 * Override Server Appearance does: Discord picks the tapped row from it.
 */
const CONTEXT_MENU =
	'design/components/ContextMenu/native/ContextMenuState.native.tsx'

interface Settings {
	/** In the popup from long-pressing a server icon. */
	popup: boolean
	/** In the More Options sheet. */
	sheet: boolean
	/** "Move all to" for servers in a folder. */
	moveAll: boolean
}
const DEFAULTS: Settings = { popup: true, sheet: false, moveAll: true }
let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
function setSettings(patch: Partial<Settings>) {
	storage?.set?.({ ...settings(), ...patch }, true)
}

const SHEET =
	'modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx'
const TARGET = 'GuildActionSheetSecondaryActions'
const COLORS = [
	0x5865f2, 0x23a55a, 0xf0b232, 0xeb459e, 0xf23f42, 0x00a8fc, 0xb07fe6,
	0xe8743b,
]

function toast(text: string) {
	try {
		ToastActionCreators.open('quick-folders', { text } as never)
	} catch {}
}

async function run(task: () => Promise<void>, done: string) {
	try {
		await task()
		toast(done)
	} catch (e: any) {
		toast(`Couldn't move it: ${e?.message ?? e}`)
	}
}

function row(
	key: string,
	label: string,
	onPress: () => void,
	opts: {
		dot?: string
		note?: string
		disabled?: boolean
		danger?: boolean
	} = {},
) {
	const { Text } = Design as any
	return (
		<Pressable
			key={key}
			disabled={opts.disabled}
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={label}
			style={({ pressed }: { pressed: boolean }) => ({
				flexDirection: 'row',
				alignItems: 'center',
				minHeight: 40,
				paddingHorizontal: 10,
				paddingVertical: 6,
				marginBottom: 4,
				borderRadius: 8,
				backgroundColor: pressed
					? 'rgba(255,255,255,0.12)'
					: 'rgba(255,255,255,0.05)',
				opacity: opts.disabled ? 0.5 : 1,
			})}
		>
			{opts.dot ? (
				<View
					style={{
						width: 10,
						height: 10,
						borderRadius: 3,
						marginRight: 10,
						backgroundColor: opts.dot,
					}}
				/>
			) : null}
			<View style={{ flex: 1 }}>
				<Text
					variant="text-md/medium"
					style={{ color: opts.danger ? '#F23F42' : textColor() }}
					numberOfLines={1}
				>
					{label}
				</Text>
			</View>
			{opts.note ? (
				<Text
					variant="text-xs/medium"
					color="text-muted"
					style={{ marginLeft: 8 }}
				>
					{opts.note}
				</Text>
			) : null}
		</Pressable>
	)
}

function Picker({ guildId, close }: { guildId: string; close: () => void }) {
	const { Stack, Text, TextInput, Button } = Design as any
	const [naming, setNaming] = useState(false)
	const [name, setName] = useState('')
	const [color, setColor] = useState(COLORS[0])
	const list = folders()
	const current = folderOf(guildId)
	const server = guildName(guildId)

	if (naming)
		return (
			<Stack spacing={8}>
				<TextInput
					label="Folder name"
					placeholder="Friends, Games…"
					value={name}
					onChange={setName}
					isClearable
					autoFocus
				/>
				<ScrollView horizontal showsHorizontalScrollIndicator={false}>
					{COLORS.map(c => (
						<Pressable
							key={c}
							onPress={() => setColor(c)}
							accessibilityLabel={`Colour ${c.toString(16)}`}
							style={{
								width: 24,
								height: 24,
								borderRadius: 12,
								marginRight: 8,
								backgroundColor: `#${c.toString(16).padStart(6, '0')}`,
								borderWidth: color === c ? 3 : 0,
								borderColor: '#ffffff',
							}}
						/>
					))}
				</ScrollView>
				<Button
					text="Create folder"
					size="sm"
					onPress={() => {
						close()
						void run(
							() => newFolder(guildId, name, color),
							`${server} → ${name.trim() || 'new folder'}`,
						)
					}}
				/>
				<Button
					text="Back"
					size="sm"
					variant="secondary"
					onPress={() => setNaming(false)}
				/>
			</Stack>
		)

	return (
		<View style={{ maxHeight: 380 }}>
			<ScrollView keyboardShouldPersistTaps="handled">
				{row('new', 'New folder…', () => setNaming(true), { note: '+' })}
				{current
					? row(
							'out',
							`Remove from ${current.name}`,
							() => {
								close()
								void run(
									() => removeFromFolder(guildId),
									`${server} is out of ${current.name}`,
								)
							},
							{ danger: true },
						)
					: null}
				{list.length ? (
					list.map(f => {
						const here = current?.id === f.id
						return row(
							String(f.id),
							f.name,
							() => {
								close()
								void run(
									() => moveToFolder(guildId, f.id),
									`${server} → ${f.name}`,
								)
							},
							{
								dot: f.color ?? '#5865f2',
								note: here ? 'here' : String(f.guildIds.length),
								disabled: here,
							},
						)
					})
				) : (
					<Text variant="text-sm/medium" color="text-muted">
						No folders yet. Make one with New folder.
					</Text>
				)}
			</ScrollView>
		</View>
	)
}

/** Every server in [folderId] into another folder, or out of folders. */
function AllPicker({
	folderId,
	close,
}: {
	folderId: number | string
	close: () => void
}) {
	const { Text } = Design as any
	const source = folders().find(f => String(f.id) === String(folderId))
	if (!source) return null
	const others = folders().filter(f => String(f.id) !== String(folderId))
	const count = `${source.guildIds.length} server${source.guildIds.length === 1 ? '' : 's'}`
	return (
		<View style={{ maxHeight: 380 }}>
			<ScrollView keyboardShouldPersistTaps="handled">
				{others.length ? (
					others.map(f =>
						row(
							String(f.id),
							f.name,
							() => {
								close()
								void run(
									() => mergeFolder(source.id, f.id),
									`${count} from ${source.name} → ${f.name}`,
								)
							},
							{ dot: f.color ?? '#5865f2', note: String(f.guildIds.length) },
						),
					)
				) : (
					<Text variant="text-sm/medium" color="text-muted">
						No other folders yet.
					</Text>
				)}
				{row(
					'out',
					'Take all out of folders',
					() => {
						close()
						void run(
							() => unfolderAll(source.id),
							`${count} out of ${source.name}`,
						)
					},
					{ danger: true },
				)}
			</ScrollView>
		</View>
	)
}

export function openAllPicker(guildId: string) {
	if (!canSave())
		return toast("Couldn't find Discord's folder saving on this version")
	const source = folderOf(guildId)
	if (!source) return toast('This server is not in a folder')
	const { AlertModal, AlertActionButton } = Design as any
	const key = `quick-folders-all-${source.id}`
	const close = () => (AlertActionCreators as any).dismissAlert(key)
	;(AlertActionCreators as any).openAlert(
		key,
		<AlertModal
			title={`Move all of ${source.name} to`}
			extraContent={<AllPicker folderId={source.id} close={close} />}
			actions={
				<AlertActionButton text="Cancel" variant="secondary" onPress={close} />
			}
		/>,
	)
}

export function openPicker(guildId: string) {
	if (!canSave())
		return toast("Couldn't find Discord's folder saving on this version")
	const { AlertModal, AlertActionButton } = Design as any
	const key = `quick-folders-${guildId}`
	const close = () => (AlertActionCreators as any).dismissAlert(key)
	;(AlertActionCreators as any).openAlert(
		key,
		<AlertModal
			title={`Move ${guildName(guildId)} to`}
			extraContent={<Picker guildId={guildId} close={close} />}
			actions={
				<AlertActionButton text="Cancel" variant="secondary" onPress={close} />
			}
		/>,
	)
}

function MoveGroup({ guildId }: { guildId: string }) {
	const { ActionSheetRow } = Design as any
	if (!ActionSheetRow?.Group) return null
	const Icon: any =
		lookupGeneratedIconComponent('FolderIcon' as any) ??
		lookupGeneratedIconComponent('FolderPlusIcon' as any)
	const current = folderOf(guildId)
	return (
		<ActionSheetRow.Group hasIcons={!!Icon}>
			<ActionSheetRow
				label="Move to"
				subLabel={current ? `In ${current.name}` : undefined}
				icon={Icon ? <ActionSheetRow.Icon IconComponent={Icon} /> : undefined}
				onPress={() => {
					try {
						;(ActionSheetActionCreators as any).hideActionSheet?.()
					} catch {}
					// Opened once the sheet is away, so the two don't fight over the screen.
					setTimeout(() => openPicker(guildId), 250)
				}}
			/>
			{settings().moveAll && current ? (
				<ActionSheetRow
					label="Move all to"
					subLabel={`Everything in ${current.name}`}
					icon={Icon ? <ActionSheetRow.Icon IconComponent={Icon} /> : undefined}
					onPress={() => {
						try {
							;(ActionSheetActionCreators as any).hideActionSheet?.()
						} catch {}
						setTimeout(() => openAllPicker(guildId), 250)
					}}
				/>
			) : null}
		</ActionSheetRow.Group>
	)
}

function SettingsPage() {
	const { Stack, Text, TableRowGroup, TableRow, TableSwitchRow } = Design as any
	const [s, setS] = useState(settings)
	const set = (patch: Partial<Settings>) => {
		setSettings(patch)
		setS({ ...s, ...patch })
	}
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/normal">
					Long-press a server and choose Move to. Pick a folder, make a new one
					(with a name and colour), or take the server out of its folder. It
					saves the same way dragging does, so it syncs to your other devices.
				</Text>
				<TableRowGroup title="Where it shows">
					<TableSwitchRow
						label="Long-press popup"
						subLabel="The small menu with Mark as Read and Server Info"
						value={s.popup}
						onValueChange={(popup: boolean) => set({ popup })}
					/>
					<TableSwitchRow
						label="More Options"
						subLabel="The full server sheet"
						value={s.sheet}
						onValueChange={(sheet: boolean) => set({ sheet })}
					/>
					<TableSwitchRow
						label="Move all to"
						subLabel="For a server in a folder: moves the whole folder's servers into another folder, or out of folders"
						value={s.moveAll}
						onValueChange={(moveAll: boolean) => set({ moveAll })}
					/>
				</TableRowGroup>
				<TableRowGroup title="Status">
					<TableRow
						label="Folder saving"
						subLabel={
							canSave()
								? 'Ready'
								: 'Not found yet (move a server by hand once, then try again)'
						}
					/>
					<TableRow label="Folders" subLabel={`${folders().length}`} />
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(
			findModule(CONTEXT_MENU, ['showContextMenu'], (mod: any) => {
				if (typeof mod?.showContextMenu !== 'function') return
				cleanup(
					instead(
						mod,
						'showContextMenu',
						function (this: unknown, args: any[], orig: (...a: any[]) => any) {
							try {
								const menu = args[0]
								const id = menu?.key
								const s = settings()
								if (
									(s.popup || s.moveAll) &&
									Array.isArray(menu?.items) &&
									typeof id === 'string' &&
									/^\d{5,}$/.test(id) &&
									isGuild(id) &&
									!menu.items.some((i: any) => i?.quickFolders)
								) {
									const icon =
										lookupGeneratedIconComponent('FolderIcon' as any) ??
										lookupGeneratedIconComponent('FolderPlusIcon' as any)
									// Opened once the menu has closed, so the two don't fight over the screen.
									if (s.popup)
										menu.items.push({
											quickFolders: true,
											IconComponent: icon,
											label: 'Move to',
											action: () => setTimeout(() => openPicker(id), 300),
										})
									if (s.moveAll && folderOf(id))
										menu.items.push({
											quickFolders: true,
											IconComponent: icon,
											label: 'Move all to',
											action: () => setTimeout(() => openAllPicker(id), 300),
										})
								}
							} catch {}
							return orig.apply(this, args)
						},
					),
				)
			}),
			findModule(
				'actions/UserSettingsActionCreators.tsx',
				['saveGuildFolders'],
				(mod: any) => {
					const host =
						typeof mod?.saveGuildFolders === 'function' ? mod : mod?.default
					if (typeof host?.saveGuildFolders === 'function')
						setSaver(list => host.saveGuildFolders(list))
				},
			),
			findModule(SHEET, [TARGET], (mod: any) => {
				if (typeof mod?.[TARGET] !== 'function') return
				cleanup(
					instead(
						mod,
						TARGET,
						function (this: unknown, args: any[], orig: (...a: any[]) => any) {
							const out = orig.apply(this, args)
							const guildId = args[0]?.guild?.id
							if (typeof guildId !== 'string' || !settings().sheet) return out
							return (
								<>
									{out}
									<MoveGroup guildId={guildId} />
								</>
							)
						},
					),
				)
			}),
			() => setSaver(undefined),
			() => (storage = undefined),
		)
	},
	SettingsComponent: SettingsPage,
})
