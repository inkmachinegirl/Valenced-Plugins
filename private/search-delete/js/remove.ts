import { Stores } from '@valenced/discord/flux'
import { findModule } from './find'

const MANAGE_MESSAGES = 1n << 13n

/** One message to delete. The author is kept so permissions work after leaving a channel. */
export interface Target {
	channelId: string
	messageId: string
	authorId?: string
	content?: string
}

let actions: any

/** Find Discord's MessageActionCreators (has deleteMessage). Returns an unsubscribe. */
export function watchActions(): () => void {
	return findModule(
		'actions/MessageActionCreators.tsx',
		['deleteMessage', 'editMessage', 'startEditMessage'],
		(mod: any) => {
			const host = typeof mod?.deleteMessage === 'function' ? mod : mod?.default
			if (typeof host?.deleteMessage === 'function') actions = host
		},
	)
}

export const canDeleteAtAll = () => !!actions

const me = () => (Stores as any).UserStore?.getCurrentUser?.()?.id

export const myId = me

/**
 * Whether you may delete this message: your own, or anyone's in a server where you have Manage
 * Messages. Uses the author kept when it was found, so it works for channels you have left.
 */
export function canDelete(item: Target): boolean {
	try {
		let authorId = item.authorId
		if (!authorId)
			authorId = (Stores as any).MessageStore?.getMessage?.(
				item.channelId,
				item.messageId,
			)?.author?.id
		if (authorId && authorId === me()) return true
		const channel = (Stores as any).ChannelStore?.getChannel?.(item.channelId)
		if (!channel?.guild_id) return false
		return !!(Stores as any).PermissionStore?.can?.(MANAGE_MESSAGES, channel)
	} catch {
		return false
	}
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Gap between deletes: a random 3 to 5 seconds, so it never trips rate limits or looks scripted. */
export const MIN_GAP = 3000
export const MAX_GAP = 5000
const gap = () => MIN_GAP + Math.random() * (MAX_GAP - MIN_GAP)

let stopRequested = false
export let deleting = false
/** Stops a running delete after the message being deleted now. */
export function stopDeleting() {
	if (deleting) stopRequested = true
}

/**
 * Deletes [items] one after another, through Discord's own action (so each chat updates the usual
 * way), waiting 3 to 5 seconds between them. On a rate-limit error it waits the retry time and
 * tries that same message again. Items not reached because of [stopDeleting] are returned in
 * `skipped`.
 */
export async function deleteAll(
	items: Target[],
	onProgress?: (done: number, total: number) => void,
): Promise<{ deleted: Target[]; failed: Target[]; skipped: Target[] }> {
	const deleted: Target[] = []
	const failed: Target[] = []
	deleting = true
	stopRequested = false
	let index = 0
	try {
		for (; index < items.length; index++) {
			if (stopRequested) break
			if (index > 0) await wait(gap())
			if (stopRequested) break
			const item = items[index]!
			onProgress?.(index + 1, items.length)
			let attempts = 0
			while (true) {
				try {
					await actions.deleteMessage(item.channelId, item.messageId)
					deleted.push(item)
					break
				} catch (e: any) {
					const retry = Number(e?.body?.retry_after ?? e?.retry_after)
					if (retry > 0 && attempts < 5 && !stopRequested) {
						attempts++
						await wait(retry * 1000 + 500)
						continue
					}
					failed.push(item)
					break
				}
			}
		}
	} finally {
		deleting = false
		stopRequested = false
	}
	return { deleted, failed, skipped: items.slice(index) }
}
