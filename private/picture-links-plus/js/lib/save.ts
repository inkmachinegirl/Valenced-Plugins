import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { getNativeModule } from '@valenced/modules/native'
import { Linking } from 'react-native'
import { showToast } from './toast'

/**
 * Saving a profile picture, banner or server icon without going through the viewer's menu:
 * Discord's own download module first, and the browser when it won't.
 */

interface MediaManager {
	downloadMediaAsset(url: string, type: number): unknown
	/** Names the saved file by its type. */
	downloadMediaAssetWithContentType?(
		url: string,
		type: number,
		contentType: string,
	): unknown
}

/** For the settings page. */
export const status = {
	'Save button': 'waiting for the first picture',
	'Avatar menu': 'not opened yet',
	'Banner menu': 'not opened yet',
	'Last save': 'nothing yet',
}

/** Discord's media types. */
const IMAGE = 0
const GIF = 1
const TIMEOUT_MS = 45_000

/** Profile, server and group pictures on Discord's CDN; not attachments, which Discord saves itself. */
const PICTURE =
	/^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/((?:guilds\/\d+\/users\/\d+\/)?(?:avatars|banners|icons|splashes|discovery-splashes|home-headers|channel-icons|app-icons|embed\/avatars)\/[^?]+?)\.\w+(?:\?|$)/

export interface Target {
	url: string
	type: number
	contentType: string
}

/** The full-size file of a picture shown from [uri]: GIF for an animated one, otherwise PNG. */
export function saveTarget(uri: unknown): Target | undefined {
	if (typeof uri !== 'string') return undefined
	const path = PICTURE.exec(uri)?.[1]
	if (!path) return undefined
	const gif = /(^|\/)a_[0-9a-f]+$/.test(path)
	// Discord's default avatars come in one size only.
	const size = path.startsWith('embed/') ? '' : '?size=4096'
	return {
		url: `https://cdn.discordapp.com/${path}.${gif ? 'gif' : 'png'}${size}`,
		type: gif ? GIF : IMAGE,
		contentType: gif ? 'image/gif' : 'image/png',
	}
}

const usable = (mod: any): MediaManager | undefined =>
	[mod, mod?.default].find(
		host => typeof host?.downloadMediaAsset === 'function',
	)

function findManager(): MediaManager | undefined {
	try {
		const found = usable(getNativeModule('NativeMediaManagerModule'))
		if (found) return found
	} catch {}
	try {
		const [mod] = lookupModule(
			(withProps as any)('downloadMediaAsset'),
		) as unknown as [any?]
		return usable(mod)
	} catch {
		return undefined
	}
}

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error)

class TimedOut extends Error {}

/** Discord's download, given up on after a while: it may never answer. */
async function withTimeout(download: unknown) {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		await Promise.race([
			download,
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new TimedOut('no answer after 45 seconds')),
					TIMEOUT_MS,
				)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}

/** Whether the picture was saved on the phone. */
export async function savePicture(uri: string): Promise<boolean> {
	const target = saveTarget(uri)
	if (!target) return false
	showToast('Saving picture…', 'PictureLinksSave')
	status['Last save'] = 'saving…'
	const manager = findManager()
	let problem = "Discord's download module wasn't found"
	if (manager)
		// The file as shown is the second try, in case the CDN won't make the full-size one.
		for (const url of new Set([target.url, uri])) {
			try {
				await withTimeout(
					url === target.url &&
						typeof manager.downloadMediaAssetWithContentType === 'function'
						? manager.downloadMediaAssetWithContentType(
								url,
								target.type,
								target.contentType,
							)
						: manager.downloadMediaAsset(url, target.type),
				)
				status['Last save'] =
					url === target.url ? 'saved' : `saved as shown (${problem})`
				showToast('Picture saved', 'PictureLinksSave')
				return true
			} catch (error) {
				problem = messageOf(error)
				// It may still be on its way: another try could save it twice.
				if (error instanceof TimedOut) break
			}
		}
	try {
		await Linking.openURL(target.url)
		status['Last save'] = `opened in the browser: ${problem}`
		showToast(
			"Discord couldn't save it. Hold the picture in your browser to save it",
			'PictureLinksSave',
		)
	} catch (error) {
		status['Last save'] = `failed: ${problem}; browser: ${messageOf(error)}`
		showToast(`Couldn't save: ${problem}`, 'PictureLinksSave')
	}
	return false
}
