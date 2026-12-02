import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Discord's "Share your activity" setting (synced settings: status.showCurrentGame). When it's
 * off, Discord keeps app activities, this one included, out of your presence.
 */

/** true / false, or undefined when it can't be read (then Discord's default, on, applies). */
export function activitySharing(): boolean | undefined {
	try {
		const v = (Stores as any).UserSettingsProtoStore?.settings?.status?.showCurrentGame?.value
		return typeof v === 'boolean' ? v : undefined
	} catch {
		return undefined
	}
}

function settingsWriter(): any {
	for (const name of ['PreloadedUserSettingsActionCreators', 'updateAsync']) {
		try {
			const [mod] = lookupModule((withProps as any)(name), { initialize: false } as any) as unknown as [any?]
			const w = mod?.PreloadedUserSettingsActionCreators ?? mod
			if (typeof w?.updateAsync === 'function') return w
		} catch {}
	}
	return undefined
}

/** Turns "Share your activity" on. Throws with a readable message if it can't. */
export async function turnOnActivitySharing(): Promise<void> {
	const w = settingsWriter()
	if (!w) throw new Error("Discord's settings writer wasn't found: turn it on in Settings › Activity Privacy")
	await w.updateAsync(
		'status',
		(s: any) => {
			s.showCurrentGame = { value: true }
		},
		0,
	)
}
