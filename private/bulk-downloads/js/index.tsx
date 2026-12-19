import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { getNativeModule } from '@valenced/modules/native'
import { cloneElement, isValidElement } from 'react'
import { downloadAll, downloadable } from './download'
import { placeGroup } from './menu-order'
import { softInstead as instead } from './patch'
import type { ReactElement, ReactNode } from 'react'
import type { Attachment, MediaManager, Message } from './download'

/** The message long-press menu: adds "Download all" there (original behaviour). */
const LongPressKey = 'MessageLongPressActionSheet'
/**
 * The image-viewer "share / more" sheet. Discord's own single-image "Download"
 * lives here (there is no one-tap download button in the viewer), so a
 * "Save all" row sits right next to it, reachable while viewing an image.
 */
const MediaShareKey = 'MediaShareActionSheet'

type Sheet = (props: object) => ReactNode
type Element = ReactElement<{ children?: ReactNode }>

/** The media source the viewer hands to MediaShareActionSheet. */
interface MediaSource {
	channelId?: string
	messageId?: string
}

interface SheetOpener {
	openLazy(
		sheet: Promise<{ default: Sheet }>,
		key: string,
		props: { message?: Message; source?: MediaSource },
		...rest: unknown[]
	): void
}

/** Adds the group to the first ActionSheet found in the tree. */
function addGroup(tree: ReactNode, group: ReactElement): ReactNode {
	let done = false
	const walk = (node: ReactNode): ReactNode => {
		if (done) return node
		if (Array.isArray(node)) return node.map(walk)
		if (!isValidElement(node)) return node
		const element = node as Element
		if (element.type === Design.ActionSheet) {
			done = true
			return cloneElement(element, {
				children: placeGroup(element.props.children, group) ?? [
					element.props.children,
					group,
				],
			})
		}
		const children = walk(element.props.children)
		return done ? cloneElement(element, { children }) : node
	}
	return walk(tree)
}

export default plugin({
	start({ cleanup, logger }) {
		let manager: MediaManager | undefined
		let native: MediaManager | undefined
		// The native media manager saves any file type; a JS module exposing it is only a fallback.
		const resolveManager = () => {
			if (native) return native
			try {
				native =
					getNativeModule<MediaManager>('NativeMediaManagerModule') ?? undefined
			} catch (error) {
				logger.error('Native media manager not found:', error)
			}
			return native ?? manager
		}

		/** The downloadable media behind whichever sheet is opening. */
		const attachmentsFor = (
			key: string,
			props: { message?: Message; source?: MediaSource } | undefined,
		): Attachment[] => {
			if (key === LongPressKey) return downloadable(props?.message)
			if (key === MediaShareKey) {
				const source = props?.source
				const channelId = source?.channelId
				const messageId = source?.messageId
				if (!channelId || !messageId) return []
				try {
					const MessageStore = Stores.MessageStore as unknown as {
						getMessage?: (channelId: string, messageId: string) => Message
					}
					return downloadable(MessageStore?.getMessage?.(channelId, messageId))
				} catch (error) {
					logger.error('Could not resolve the viewed message:', error)
					return []
				}
			}
			return []
		}

		cleanup(
			getModules(
				withProps<MediaManager>('downloadMediaAsset'),
				module => {
					manager = module
				},
				{ max: 1 },
			),
			instead(
				ActionSheetActionCreators as unknown as SheetOpener,
				'openLazy',
				function (args, original) {
					const [sheet, key, props] = args as [
						Promise<{ default: Sheet }>,
						string,
						{ message?: Message; source?: MediaSource } | undefined,
					]

					const isLongPress = key === LongPressKey
					const isMediaShare = key === MediaShareKey
					if ((!isLongPress && !isMediaShare) || !sheet?.then)
						return Reflect.apply(original, this, args)

					const attachments = attachmentsFor(key, props)
					// A single file in the viewer sheet is already covered by Discord's
					// own "Download", so "Save all" only appears when there's more there.
					const minimum = isMediaShare ? 2 : 1
					if (attachments.length < minimum)
						return Reflect.apply(original, this, args)

					const label = isMediaShare
						? `Save all (${attachments.length})`
						: attachments.length === 1
							? 'Download'
							: `Download all (${attachments.length})`

					const wrapped = sheet.then(module => {
						const Original = module.default
						if (typeof Original !== 'function') return module
						return {
							...module,
							default: function BulkDownloadsActions(sheetProps: object) {
								const tree = Original(sheetProps)
								try {
									return addGroup(
										tree,
										<Design.ActionSheetRow.Group key="bd-menu">
											<Design.ActionSheetRow
												label={label}
												icon={<TableRowAssetIcon name="DownloadIcon" />}
												onPress={() => {
													ActionSheetActionCreators.hideActionSheet(key)
													void downloadAll(
														resolveManager(),
														attachments,
														error => logger.error('Download failed:', error),
													)
												}}
											/>
										</Design.ActionSheetRow.Group>,
									)
								} catch (error) {
									logger.error('Bulk Downloads failed:', error)
									return tree
								}
							},
						}
					})
					return Reflect.apply(original, this, [wrapped, ...args.slice(1)])
				},
			),
		)
	},
})
