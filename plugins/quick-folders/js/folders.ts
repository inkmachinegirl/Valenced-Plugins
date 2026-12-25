import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Server folders, read and saved the way Discord's own drag-to-reorder does it.
 *
 * `SortedGuildStore.getCompatibleGuildFolders()` is the sidebar in order, in the shape Discord
 * saves: `{ folderId, folderName, folderColor, guildIds }`, with a server outside any folder as an
 * entry with no folderId and one guildId. `saveGuildFolders(list)`
 * (actions/UserSettingsActionCreators.tsx) is the one place every reorder and folder edit is saved
 * through (documented in bleelblep's Hide Servers Drawer). A move here is: take that list, move one
 * guild ID, save it.
 */

export interface Entry {
	folderId?: number | string | null
	folderName?: string | null
	folderColor?: number | null
	guildIds: string[]
}

export interface Folder {
	id: number | string
	name: string
	color?: string
	guildIds: string[]
}

let saver: ((folders: Entry[]) => unknown) | undefined
export const setSaver = (fn: typeof saver) => {
	saver = fn
}

/**
 * Discord loads the module with `saveGuildFolders` only when something needs it, so it is often not
 * there yet. This is the writer it saves through, which is loaded early.
 */
function settingsWriter(): any {
	for (const name of ['PreloadedUserSettingsActionCreators', 'updateAsync']) {
		try {
			const [mod] = lookupModule((withProps as any)(name), {
				initialize: false,
			} as any) as unknown as [any?]
			const w = mod?.PreloadedUserSettingsActionCreators ?? mod
			if (typeof w?.updateAsync === 'function') return w
		} catch {}
	}
	return undefined
}

export const canSave = () => !!saver || !!settingsWriter()

/** UserSettingsDelay.FREQUENT_USER_ACTION, what saveGuildFolders passes. */
const SAVE_DELAY = 10

/** [list] as saveGuildFolders writes it (Discord 360.7). [before] is what is saved now. */
export function toProto(list: Entry[], before?: any[]) {
	const sample = before?.find(f => f?.guildIds?.length)?.guildIds[0]
	const asId = (id: string) => (typeof sample === 'bigint' ? BigInt(id) : id)
	return list.map(e => {
		const out: any = { guildIds: e.guildIds.map(asId) }
		if (e.folderId != null) out.id = { value: String(e.folderId) }
		if (e.folderColor != null) out.color = { value: String(e.folderColor) }
		if (e.folderName) out.name = { value: String(e.folderName) }
		return out
	})
}

const S = () => Stores as any

/** The sidebar as Discord saves it, copied so it can be changed. */
export function layout(): Entry[] {
	const raw = S().SortedGuildStore?.getCompatibleGuildFolders?.() ?? []
	return (Array.isArray(raw) ? raw : []).map((e: any) => ({
		folderId: e.folderId ?? e.id ?? undefined,
		folderName: e.folderName ?? e.name ?? null,
		folderColor: e.folderColor ?? e.color ?? null,
		guildIds: [...(e.guildIds ?? [])].map(String),
	}))
}

const isFolder = (e: Entry) => e.folderId !== undefined && e.folderId !== null

export const colorHex = (n?: number | null) =>
	typeof n === 'number'
		? `#${(n & 0xffffff).toString(16).padStart(6, '0')}`
		: undefined

/** Whether [id] is a server Discord knows (not a user or message with a numeric key). */
export const isGuild = (id: string) => !!S().GuildStore?.getGuild?.(id)

export const guildName = (id: string) =>
	S().GuildStore?.getGuild?.(id)?.name ?? 'Server'

/** Folders in sidebar order, with a readable name for unnamed ones. */
export function folders(): Folder[] {
	return layout()
		.filter(isFolder)
		.map(e => ({
			id: e.folderId as number | string,
			name:
				e.folderName?.trim() ||
				e.guildIds.slice(0, 3).map(guildName).join(', ') +
					(e.guildIds.length > 3 ? '…' : ''),
			color: colorHex(e.folderColor),
			guildIds: e.guildIds,
		}))
}

/** The folder [guildId] is in, if any. */
export const folderOf = (guildId: string) =>
	folders().find(f => f.guildIds.includes(guildId))

/** [list] without [guildId], dropping folders it leaves empty. Returns where it was (entry index). */
function take(list: Entry[], guildId: string): { list: Entry[]; at: number } {
	let at = list.length
	const out: Entry[] = []
	for (const e of list) {
		if (!e.guildIds.includes(guildId)) {
			out.push(e)
			continue
		}
		at = out.length
		const rest = e.guildIds.filter(id => id !== guildId)
		if (rest.length) out.push({ ...e, guildIds: rest })
	}
	return { list: out, at }
}

async function save(list: Entry[]) {
	if (saver) {
		await saver(list)
		return
	}
	const writer = settingsWriter()
	if (!writer) throw new Error("Couldn't find Discord's folder saving")
	await writer.updateAsync(
		'guildFolders',
		(saved: any) => {
			saved.folders = toProto(list, saved.folders)
		},
		SAVE_DELAY,
	)
}

/** Moves [guildId] to the end of folder [folderId]. */
export async function moveToFolder(guildId: string, folderId: number | string) {
	const { list } = take(layout(), guildId)
	const target = list.find(
		e => isFolder(e) && String(e.folderId) === String(folderId),
	)
	if (!target) throw new Error('That folder is gone')
	target.guildIds = [...target.guildIds, guildId]
	await save(list)
}

/** Puts [guildId] in a new folder called [name], where the server was. */
export async function newFolder(guildId: string, name: string, color?: number) {
	const { list, at } = take(layout(), guildId)
	const used = new Set(list.map(e => String(e.folderId)))
	let id = 0
	do id = Math.floor(Math.random() * 0xfffffffe) + 1
	while (used.has(String(id)))
	list.splice(at, 0, {
		folderId: id,
		folderName: name.trim() || null,
		folderColor: color ?? null,
		guildIds: [guildId],
	})
	await save(list)
}

/** Takes [guildId] out of its folder, just after the folder. */
export async function removeFromFolder(guildId: string) {
	const before = layout()
	const index = before.findIndex(
		e => isFolder(e) && e.guildIds.includes(guildId),
	)
	if (index === -1) return
	const folderId = before[index].folderId
	const { list } = take(before, guildId)
	const still = list.findIndex(e => e.folderId === folderId)
	list.splice(still === -1 ? index : still + 1, 0, { guildIds: [guildId] })
	await save(list)
}

/** Moves every server in folder [fromId] to the end of folder [toId]; the emptied folder goes away. */
export async function mergeFolder(
	fromId: number | string,
	toId: number | string,
) {
	const list = layout()
	const from = list.find(
		e => isFolder(e) && String(e.folderId) === String(fromId),
	)
	const to = list.find(e => isFolder(e) && String(e.folderId) === String(toId))
	if (!from || !to) throw new Error('That folder is gone')
	if (from === to) return
	to.guildIds = [
		...to.guildIds,
		...from.guildIds.filter(id => !to.guildIds.includes(id)),
	]
	await save(list.filter(e => e !== from))
}

/** Takes every server out of folder [folderId], leaving them where the folder was. */
export async function unfolderAll(folderId: number | string) {
	const list = layout()
	const index = list.findIndex(
		e => isFolder(e) && String(e.folderId) === String(folderId),
	)
	if (index === -1) throw new Error('That folder is gone')
	list.splice(index, 1, ...list[index].guildIds.map(id => ({ guildIds: [id] })))
	await save(list)
}
