/**
 * "Save to phone" in the Avatar and Banner menus of your own profile's editor. Tapping your picture
 * there opens one of these menus instead of the viewer, so the Save button never gets to show.
 * Saves the picture you have now, not one picked but not saved yet.
 */

import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Stores } from '@valenced/discord/flux'
import { cloneElement, isValidElement } from 'react'
import { findModule } from '../lib/find'
import { cdnURL, FULL_SIZE, TAG } from '../lib/media'
import { wrapMethod } from '../lib/patch'
import { reportError } from '../lib/report'
import { savePicture, saveTarget, status } from '../lib/save'
import type { ReactElement, ReactNode } from 'react'

const FOLDER = 'modules/user_profile/native/'

/** Your picture in [guildId], or your main one. Undefined for none, or Discord's default one. */
function avatarURL(guildId?: string): string | undefined {
	const me = (Stores as any).UserStore?.getCurrentUser?.()
	return me?.getAvatarURL?.(guildId, FULL_SIZE, true)
}

function bannerURL(guildId?: string): string | undefined {
	const stores = Stores as any
	const id = stores.UserStore?.getCurrentUser?.()?.id
	const profiles = stores.UserProfileStore
	const own = guildId
		? profiles?.getGuildMemberProfile?.(id, guildId)?.banner
		: undefined
	return own
		? cdnURL(`guilds/${guildId}/users`, `${id}/banners`, own)
		: cdnURL('banners', id, profiles?.getUserProfile?.(id)?.banner)
}

type Element = ReactElement<{ children?: ReactNode; [prop: string]: unknown }>

const isRow = (node: unknown): node is Element =>
	isValidElement<{ label?: unknown; onPress?: unknown }>(node) &&
	node.props.label != null &&
	typeof node.props.onPress === 'function'

/** The menu with a row above its last one (Remove), or undefined when its rows weren't found. */
function addRow(
	node: ReactNode,
	label: string,
	onPress: () => void,
	depth = 0,
): ReactNode | undefined {
	if (depth > 8) return undefined
	if (Array.isArray(node)) {
		const at = node.findIndex(isRow)
		if (at >= 0) {
			const Row = (node[at] as Element).type
			const next = [...node]
			next.splice(
				-1,
				0,
				<Row key="picture-links-save" label={label} onPress={onPress} />,
			)
			return next
		}
		for (const [i, child] of node.entries()) {
			const changed = addRow(child, label, onPress, depth + 1)
			if (changed !== undefined)
				return node.map((c, n) => (n === i ? changed : c))
		}
		return undefined
	}
	if (!isValidElement(node)) return undefined
	const element = node as Element
	const children = addRow(element.props.children, label, onPress, depth + 1)
	return children === undefined
		? undefined
		: cloneElement(element, undefined, ...[children].flat())
}

function patchMenu(
	file: string,
	part: 'Avatar menu' | 'Banner menu',
	urlOf: (guildId?: string) => string | undefined,
): () => void {
	let undo: (() => void) | undefined
	const stop = findModule(`${FOLDER}${file}.tsx`, [], (mod: any) => {
		undo = wrapMethod(mod, 'default', function (args, original) {
			const tree = original.apply(this, args)
			try {
				const url = urlOf(args[0]?.guildId)
				if (!url || !saveTarget(url)) {
					status[part] = 'nothing to save: no picture of your own'
					return tree
				}
				const added = addRow(tree, 'Save to phone', () => {
					try {
						ActionSheetActionCreators.hideActionSheet()
					} catch {}
					void savePicture(url)
				})
				status[part] = added ? 'works' : 'rows not found'
				return added ?? tree
			} catch (error) {
				status[part] = `failed: ${String(error)}`
				reportError(`${TAG} ${part} failed:`, error)
				return tree
			}
		})
		status[part] = undo ? 'ready, open it' : 'could not be changed'
	})
	return () => {
		stop()
		undo?.()
	}
}

export default function patchEditMenus(): () => void {
	const undo = [
		patchMenu('ChangeAvatarActionSheet', 'Avatar menu', avatarURL),
		patchMenu('ChangeBannerActionSheet', 'Banner menu', bannerURL),
	]
	return () => {
		for (const fn of undo) fn()
	}
}
