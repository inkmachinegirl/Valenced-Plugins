import * as discordFinders from '@valenced/discord/utils/modules/finders'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * A Discord module by its source path: asked synchronously first (already loaded), then waited
 * for (loads later), then by its export names (the path moved). Calls back once.
 *
 * The same three steps UI Tweaks uses on 350.x builds: the path subscription alone does not report
 * modules that loaded before it subscribed.
 */
export function findModule(
	path: string,
	props: string[],
	callback: (mod: any) => void,
): () => void {
	let done = false
	const unsubs: Array<() => void> = []
	const stop = () => {
		for (const unsub of unsubs.splice(0))
			try {
				unsub()
			} catch {}
	}
	const run = (mod: any) => {
		const found = mod?.['0'] ?? mod
		if (done || !found) return
		done = true
		Promise.resolve().then(stop)
		try {
			callback(found)
		} catch {}
	}
	try {
		const finders = discordFinders as any
		const mod = finders.lookupModuleWithImportedPath?.(path)
		const loaded = Array.isArray(mod)
			? mod.length > 0 && mod[0] != null
			: mod != null
		if (loaded) run(mod)
	} catch {}
	if (!done)
		try {
			unsubs.push(
				(discordFinders as any).getModuleWithImportedPath(path, (mod: any) =>
					run(mod),
				),
			)
		} catch {}
	if (!done && props.length)
		try {
			unsubs.push(
				getModules((withProps as any)(...props), (mod: any) => run(mod)),
			)
		} catch {}
	return () => {
		done = true
		stop()
	}
}

/**
 * Export names Discord has shipped for persisting the guild-folder layout, most-likely first.
 * Historically `saveGuildFolders` (actions/UserSettingsActionCreators.tsx); newer builds rename or
 * re-nest it, which is why a single-name lookup returns nothing and saving breaks.
 */
export const FOLDER_SAVE_NAMES = [
	'saveGuildFolders',
	'updateGuildFolders',
	'setGuildFolders',
	'moveGuildFolders',
]

type Saver = (list: unknown[]) => unknown

/** Pull the first folder-save function off a module, looking under default/chunk wrappers too. */
function pickSaver(mod: any): Saver | undefined {
	if (!mod) return
	for (const host of [mod, mod?.default, mod?.['0'], mod?.['0']?.default]) {
		if (!host) continue
		for (const name of FOLDER_SAVE_NAMES)
			if (typeof host[name] === 'function')
				return (list: unknown[]) => host[name](list)
	}
}

/**
 * Resolve Discord's folder-save action across versions: sweep every known name synchronously (for
 * modules already loaded), then subscribe for ones that load later. Calls [onFound] once.
 */
export function findFolderSaver(onFound: (fn: Saver) => void): () => void {
	let done = false
	const unsubs: Array<() => void> = []
	const stop = () => {
		for (const u of unsubs.splice(0))
			try {
				u()
			} catch {}
	}
	const finish = (fn: Saver) => {
		if (done) return
		done = true
		Promise.resolve().then(stop)
		try {
			onFound(fn)
		} catch {}
	}
	for (const name of FOLDER_SAVE_NAMES) {
		if (done) break
		try {
			const res = (lookupModule as any)((withProps as any)(name)) ?? []
			for (const m of Array.isArray(res) ? res : [res]) {
				const fn = pickSaver(m)
				if (fn) {
					finish(fn)
					break
				}
			}
		} catch {}
	}
	if (!done)
		for (const name of FOLDER_SAVE_NAMES)
			try {
				unsubs.push(
					(getModules as any)((withProps as any)(name), (m: any) => {
						const fn = pickSaver(m)
						if (fn) finish(fn)
					}),
				)
			} catch {}
	return () => {
		done = true
		stop()
	}
}

/**
 * Which save-names actually resolve on this build, for the settings status line. When saving breaks
 * this says whether a known name exists (so the wrapper is wrong) or none do (so the name changed).
 */
export function folderSaveDiag(): string {
	const hits: string[] = []
	for (const name of FOLDER_SAVE_NAMES) {
		let count = 0
		try {
			const res = (lookupModule as any)((withProps as any)(name)) ?? []
			count = (Array.isArray(res) ? res : [res]).filter(Boolean).length
		} catch {}
		if (count) hits.push(`${name}×${count}`)
	}
	return hits.length ? hits.join(', ') : 'no known save fn in this build'
}
