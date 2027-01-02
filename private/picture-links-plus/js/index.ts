/*
 * Picture Links+: bleelblep's Picture Links with a Save button of its own, by Satou. The original is
 * a Revenge Next port of redstonekasi's Picture Links (BSD-3-Clause), as updated
 * by Rico040 (CC0-1.0). See ../NOTICE.md.
 *
 * - patches/saveButton.tsx: the Save button on an open picture
 * - patches/editMenus.tsx: "Save to phone" in your own profile editor's Avatar and Banner menus
 * - patches/viewerOptions.ts: Discord's own avatar viewer, at full size with save and share on
 * - patches/avatar.ts: long-press a server avatar for the main one
 * - patches/banner.tsx: tap a banner to view it (long-press for animated banners); a server banner
 *   also offers the main one
 * - patches/guild.tsx: tap a server's icon or banner in its menu
 */

import { TAG } from './lib/media'
import { reportError, setReporter } from './lib/report'
import { setStorage } from './lib/settings'
import patchAvatar from './patches/avatar'
import patchBanner from './patches/banner'
import patchEditMenus from './patches/editMenus'
import patchGuild from './patches/guild'
import patchSaveButton from './patches/saveButton'
import patchViewerOptions from './patches/viewerOptions'
import Settings from './ui/Settings'

export default plugin({
	jsonStorage: { load: true, default: {} },
	start({ cleanup, jsonStorage, plugin }) {
		setStorage(jsonStorage)
		cleanup(() => setStorage(undefined))
		// Errors go to Valenced's plugin error list (lib/report.ts), not the log.
		setReporter(plugin)
		cleanup(() => setReporter(undefined))

		for (const [name, install] of [
			['save button', patchSaveButton],
			['edit menus', patchEditMenus],
			['viewer options', patchViewerOptions],
			['avatar', patchAvatar],
			['banner', patchBanner],
			['server header', patchGuild],
		] as const) {
			try {
				cleanup(install())
			} catch (error) {
				reportError(`${TAG} failed to install the ${name}:`, error)
			}
		}
	},
	SettingsComponent: Settings,
})
