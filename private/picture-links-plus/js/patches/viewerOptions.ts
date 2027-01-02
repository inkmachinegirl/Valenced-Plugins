/**
 * Discord's own avatar viewer, unlocked. Tapping a profile avatar already calls
 * `openUserProfileAvatarMediaViewer`, which opens the media viewer with
 * `analyticsSource: "user_profile_avatar"`, saving and sharing off, the overlay buttons hidden and
 * a reduced size. This `before` rewrites exactly those options on the way in and leaves every other
 * viewer (attachments, embeds) untouched. It returns the args array (coding rule 2).
 */

import { before } from '@valenced/patcher'
import { findModule } from '../lib/find'
import {
	animatedSize,
	FULL_SIZE,
	fullSize,
	isAnimated,
	MEDIA_PATH,
	openAs,
	saveFields,
	TAG,
} from '../lib/media'
import { reportError } from '../lib/report'

const DEBUG: boolean = false

const AVATAR_SOURCE = 'user_profile_avatar'

export default function patchViewerOptions(): () => void {
	let unpatch: (() => void) | undefined
	let unsubscribe: (() => void) | undefined

	const apply = (mod: any) => {
		try {
			if (typeof mod?.openMediaModal !== 'function') {
				reportError(`${TAG} openMediaModal not found on ${MEDIA_PATH}`)
				return
			}
			unpatch = before(mod, 'openMediaModal', (args: any[]) => {
				try {
					const options = args?.[0]
					if (options?.analyticsSource === AVATAR_SOURCE) {
						options.openAs = openAs()
						options.shareable = true
						options.disableDownload = false
						options.disableMediaOverlayButton = false
						options.disableMediaOverlayFooter = false
						options.initialSources = (options.initialSources ?? []).map(
							(source: any) =>
								typeof source?.uri === 'string'
									? {
											...source,
											uri: fullSize(source.uri),
											...saveFields(source.uri),
											width: isAnimated(source.uri)
												? animatedSize()
												: FULL_SIZE,
											height: isAnimated(source.uri)
												? animatedSize()
												: FULL_SIZE,
										}
									: source,
						)
					}
				} catch (error) {
					reportError(`${TAG} viewer options failed:`, error)
				}
				return args
			})
			if (DEBUG) console.log(`${TAG} hooked openMediaModal`)
		} catch (error) {
			reportError(`${TAG} failed to hook openMediaModal:`, error)
		}
	}

	try {
		unsubscribe = findModule(MEDIA_PATH, ['openMediaModal'], apply)
	} catch (error) {
		reportError(`${TAG} openMediaModal lookup failed:`, error)
	}

	return () => {
		unsubscribe?.()
		unpatch?.()
	}
}
