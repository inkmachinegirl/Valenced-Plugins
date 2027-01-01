import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { cloneElement, isValidElement } from 'react'
import { downloadable } from './download'
import { findModule } from './find'
import { save, status } from './jobs'
import { placeGroup } from './menu-order'
import { wrapMethod } from './patch'
import type { ReactElement, ReactNode } from 'react'
import type { Attachment, Message } from './download'
import type { Part } from './jobs'

/**
 * The rows in the message long-press menu and in the image viewer's menu. The menus' own
 * components are patched: swapping the menu while `openLazy` opens it (1.4.0 and the original)
 * does nothing when Valenced's ActionSheetActionCreators isn't the object Discord calls.
 */

type Element = ReactElement<{ children?: ReactNode; label?: unknown }>

const isRow = (node: unknown) =>
	isValidElement<{ label?: unknown }>(node) &&
	typeof node.props.label === 'string'

/** Whether the node is the menu itself: the element right around the groups of rows. */
function holdsGroups(element: Element) {
	const groups = [element.props.children].flat(Number.POSITIVE_INFINITY)
	return groups.some(
		group =>
			isValidElement<{ children?: ReactNode }>(group) &&
			[group.props.children].flat(Number.POSITIVE_INFINITY).some(isRow),
	)
}

/** The tree with the group in its menu, or null when no menu was found. */
export function addGroup(
	tree: ReactNode,
	group: ReactElement,
): ReactNode | null {
	let done = false
	const walk = (node: ReactNode, depth: number): ReactNode => {
		if (done || depth > 24) return node
		if (Array.isArray(node)) return node.map(child => walk(child, depth + 1))
		if (!isValidElement(node)) return node
		const element = node as Element
		if (element.type === (Design as any).ActionSheet || holdsGroups(element)) {
			done = true
			return cloneElement(element, {
				children: placeGroup(element.props.children, group) ?? [
					element.props.children,
					group,
				],
			})
		}
		const before = done
		const children = walk(element.props.children, depth + 1)
		return done && !before ? cloneElement(element, { children }) : node
	}
	const result = walk(tree, 0)
	return done ? result : null
}

function row(key: string, label: string, attachments: Attachment[]) {
	const { ActionSheetRow } = Design as any
	return (
		<ActionSheetRow.Group key="bd-menu" hasIcons>
			<ActionSheetRow
				label={label}
				icon={<TableRowAssetIcon name="DownloadIcon" />}
				onPress={() => {
					try {
						ActionSheetActionCreators.hideActionSheet(key)
					} catch {}
					void save(attachments)
				}}
			/>
		</ActionSheetRow.Group>
	)
}

/** The message shown in the viewer: from the open chat, or from the search results. */
function viewed(
	source: { channelId?: string; messageId?: string } | undefined,
) {
	if (!source?.channelId || !source.messageId) return undefined
	const stores = Stores as any
	return (stores.MessageStore?.getMessage?.(
		source.channelId,
		source.messageId,
	) ?? stores.SearchMessageStore?.getMessage?.(source.messageId)) as
		| Message
		| undefined
}

/** The label and files of the row for a menu opened with [props]; no files, no row. */
export function forMenu(part: Part, props: any) {
	if (part === 'Long-press menu') {
		const attachments = downloadable(props?.message)
		return {
			attachments,
			label:
				attachments.length === 1
					? 'Download'
					: `Download all (${attachments.length})`,
		}
	}
	// A single file is already covered by the viewer's own Download.
	const attachments = downloadable(viewed(props?.source))
	return {
		attachments: attachments.length > 1 ? attachments : [],
		label: `Save all (${attachments.length})`,
	}
}

function patchMenu(
	part: Part,
	key: string,
	path: string,
	props: string[],
	cleanup: (fn: () => void) => void,
) {
	return findModule(path, props, mod => {
		if (typeof mod?.default !== 'function') {
			status[part] = 'changed in this Discord version'
			return
		}
		const undo = wrapMethod(mod, 'default', function (args, original) {
			const tree = original.apply(this, args)
			try {
				const { attachments, label } = forMenu(part, args[0])
				if (!attachments.length) {
					status[part] = 'works · the last one had nothing to add'
					return tree
				}
				const added = addGroup(tree, row(key, label, attachments))
				status[part] = added ? `works · ${label}` : 'rows not found'
				return added ?? tree
			} catch (error) {
				status[part] = `failed: ${String(error)}`
				return tree
			}
		})
		if (undo) cleanup(undo)
		else status[part] = 'could not be changed'
	})
}

export function startMenus(cleanup: (fn: () => void) => void) {
	cleanup(
		patchMenu(
			'Long-press menu',
			'MessageLongPressActionSheet',
			'modules/messages/native/long_press/LongPressMessageActionSheet.tsx',
			['LongPressMessageActionSheet'],
			cleanup,
		),
	)
	cleanup(
		patchMenu(
			'Image viewer menu',
			'MediaShareActionSheet',
			'modules/media_viewer/native/components/MediaShareActions.tsx',
			['useMediaShareActions'],
			cleanup,
		),
	)
}
