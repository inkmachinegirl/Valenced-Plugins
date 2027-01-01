import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { getNativeModule } from '@valenced/modules/native'
import { useEffect, useState } from 'react'
import { downloadAll } from './download'
import { findModule } from './find'
import type { Attachment, MediaManager } from './download'

/** What works on this Discord version, shown on the settings page. */
export const status = {
	'Long-press menu': 'not opened yet',
	'Image viewer menu': 'not opened yet',
	'Search: Media tab': 'not opened yet',
	'Search: Files tab': 'not opened yet',
	'Last download': 'nothing yet',
}
export type Part = keyof typeof status

let manager: MediaManager | undefined
const usable = (mod: any): MediaManager | undefined =>
	[mod, mod?.default].find(
		host => typeof host?.downloadMediaAsset === 'function',
	)

/** The native module Discord's own Download uses; asked three ways, since any one may miss it. */
export function findManager(): MediaManager | undefined {
	if (manager) return manager
	try {
		manager = usable(getNativeModule('NativeMediaManagerModule'))
	} catch {}
	if (!manager)
		try {
			const [mod] = lookupModule(
				(withProps as any)('downloadMediaAsset'),
			) as unknown as [any?]
			manager = usable(mod)
		} catch {}
	return manager
}

export const watchManager = () =>
	findModule(
		'../discord_common/js/packages/rtn-codegen/js/NativeMediaManagerModule.tsx',
		[],
		mod => {
			manager ??= usable(mod)
		},
	)

/** The download that is running, if any. One at a time. */
export const job = { running: false, done: 0, total: 0, stop: false }
const listeners = new Set<() => void>()
const changed = () => {
	for (const listener of [...listeners]) listener()
}

export function useJob() {
	const [, tick] = useState(0)
	useEffect(() => {
		const listener = () => tick(n => n + 1)
		listeners.add(listener)
		return () => {
			listeners.delete(listener)
		}
	}, [])
	return job
}

export function stopJob() {
	job.stop = true
	changed()
}

/** [watched]: progress shows on the search button, so no toasts on the way. */
export async function save(attachments: Attachment[], watched = false) {
	if (watched) {
		if (job.running) return
		Object.assign(job, {
			running: true,
			done: 0,
			total: attachments.length,
			stop: false,
		})
		changed()
	}
	try {
		status['Last download'] = await downloadAll(
			findManager(),
			attachments,
			() => {},
			watched
				? {
						progress(done) {
							job.done = done
							changed()
						},
						stopped: () => job.stop,
					}
				: undefined,
		)
	} catch (error) {
		status['Last download'] = `Failed: ${String(error)}`
	} finally {
		if (watched) {
			job.running = false
			changed()
		}
	}
}
