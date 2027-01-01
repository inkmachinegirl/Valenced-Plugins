import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { AlertActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { cloneElement, isValidElement } from 'react'
import { View } from 'react-native'
import { componentMedia, downloadable } from './download'
import { findModule } from './find'
import { save, status, stopJob, useJob } from './jobs'
import { wrapMethod } from './patch'
import type { Attachment } from './download'
import type { Part } from './jobs'

/**
 * "Save all" over the Media and Files tabs of search. Each tab renders Discord's list with the
 * exact items on show as `data`, so that is what gets saved.
 */

/** Discord's check for media it only shows after an age check; those are left out. */
let needsAgeCheck: ((media: any, message: any) => boolean) | undefined

/** The files behind a tab's items. Placeholders and voice messages have none. */
export function filesOf(data: unknown): Attachment[] {
	if (!Array.isArray(data)) return []
	const found = data.flatMap((item): Attachment[] => {
		const entry = item?.props?.media ?? item?.props?.data
		if (!entry || typeof entry !== 'object') return []
		const message = (Stores as any).SearchMessageStore?.getMessage?.(
			entry.messageId,
		)
		if (item.props.media && needsAgeCheck?.(entry, message)) return []
		if (entry.attachment) return [entry.attachment]
		if (entry.embed) return downloadable({ embeds: [entry.embed] })
		const media = componentMedia(entry.unfurledMediaItem)
		return media ? [media] : []
	})
	// Drops what has no link, and the same file twice.
	return downloadable({ attachments: found })
}

function confirm(files: Attachment[], what: string) {
	const { AlertModal, AlertActionButton } = Design as any
	const key = 'bulk-downloads-search'
	const close = () => (AlertActionCreators as any).dismissAlert(key)
	;(AlertActionCreators as any).openAlert(
		key,
		<AlertModal
			title={`Save ${files.length} ${what}?`}
			content="These are the results loaded so far. To get more, scroll down first."
			actions={
				<>
					<AlertActionButton
						text="Save"
						variant="primary"
						onPress={() => {
							close()
							void save(files, true)
						}}
					/>
					<AlertActionButton
						text="Cancel"
						variant="secondary"
						onPress={close}
					/>
				</>
			}
		/>,
	)
}

function SaveButton({ data, part }: { data: unknown; part: Part }) {
	const { Button } = Design as any
	const job = useJob()
	const files = filesOf(data)
	if (!job.running && !files.length) return null
	const media = part === 'Search: Media tab'
	const what = media
		? files.length === 1
			? 'photo or video'
			: 'photos and videos'
		: files.length === 1
			? 'file'
			: 'files'
	return (
		<View
			pointerEvents="box-none"
			style={{ position: 'absolute', right: 16, bottom: 40 }}
		>
			<Button
				text={
					job.running
						? job.stop
							? 'Stopping…'
							: `Saving ${job.done + 1} of ${job.total} · Stop`
						: `Save all (${files.length})`
				}
				icon={
					job.running ? undefined : <TableRowAssetIcon name="DownloadIcon" />
				}
				size="md"
				variant="primary"
				disabled={job.running && job.stop}
				onPress={() => (job.running ? stopJob() : confirm(files, what))}
			/>
		</View>
	)
}

/** The tab with the button over it, and room under the last row so it isn't covered. */
export function withButton(tree: any, part: Part) {
	if (!isValidElement<any>(tree) || !Array.isArray(tree.props.data)) {
		status[part] = 'changed in this Discord version'
		return tree
	}
	status[part] = 'works'
	return (
		<>
			{cloneElement(tree as any, {
				contentContainerStyle: {
					...tree.props.contentContainerStyle,
					paddingBottom: 112,
				},
			})}
			<SaveButton data={tree.props.data} part={part} />
		</>
	)
}

function patchTab(part: Part, path: string, cleanup: (fn: () => void) => void) {
	return findModule(path, [], mod => {
		const memo = mod?.default
		if (typeof memo?.type !== 'function') {
			status[part] = 'changed in this Discord version'
			return
		}
		const undo = wrapMethod(memo, 'type', function (args, original) {
			const tree = original.apply(this, args)
			try {
				return withButton(tree, part)
			} catch (error) {
				status[part] = `failed: ${String(error)}`
				return tree
			}
		})
		if (undo) cleanup(undo)
		else status[part] = 'could not be changed'
	})
}

export function startSearch(cleanup: (fn: () => void) => void) {
	const pages = 'modules/search/native/components/tabs/pages/messages/'
	cleanup(patchTab('Search: Media tab', `${pages}MediaScreen.tsx`, cleanup))
	cleanup(patchTab('Search: Files tab', `${pages}FilesScreen.tsx`, cleanup))
	cleanup(
		findModule(
			'modules/explicit_media_redaction/native/ExplicitMediaRedactionNativeUtils.tsx',
			['shouldAgeVerifyForSearchMedia'],
			mod => {
				needsAgeCheck = mod.shouldAgeVerifyForSearchMedia
			},
		),
	)
}
