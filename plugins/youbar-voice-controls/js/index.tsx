import { findModule } from './find'
import { softInstead as instead } from './patch'

/**
 * Hide In-Call Bar.
 *
 * While you're in a voice call, Discord stacks two bars at the bottom: the account "YouBar" (your
 * avatar + "In a call" + the bell) on top, and the Voice Panel Dock (mic / soundboard / hang-up)
 * below. This hides the top YouBar during a call, so only the control dock is left — no wasted row.
 *
 * It only hides the bar while you're connected to a call; the rest of the time your normal account
 * bar is untouched. Everything is guarded so it can never crash the always-present YouBar.
 */

const YOUBAR = 'modules/main_tabs_v2/native/you_bar/YouBar.tsx'
const CONNECTED_HOOK =
	'modules/voice_panel/native/hooks/useIsConnectedToVoiceChannel.tsx'

/** Filled in once Discord loads the "am I in a call" hook. */
let useConnected: (() => boolean) | undefined

/** Memo/forwardRef/plain export → [host, key] so we patch the right callable. */
function hostOf(mod: any, key = 'default'): [any, string] | undefined {
	const v = mod?.[key]
	if (typeof v === 'function') return [mod, key]
	if (v && typeof v === 'object') {
		if (typeof v.type === 'function') return [v, 'type']
		if (typeof v.render === 'function') return [v, 'render']
		if (typeof v.type?.render === 'function') return [v.type, 'render']
	}
	return undefined
}

/** Pick the callable/component out of a module however it's exported. */
function componentOf(mod: any): any {
	if (typeof mod?.default === 'function') return mod.default
	if (typeof mod === 'function') return mod
	return undefined
}

/** True only when we're confident a call is active; any doubt → false (don't hide). */
function inCall(): boolean {
	try {
		return useConnected ? !!useConnected() : false
	} catch {
		return false
	}
}

export default plugin({
	start({ cleanup }) {
		// Resolve the "in a call" hook first; the YouBar patch below calls it every render, so it
		// must be present before the patch is installed (stable hook order).
		cleanup(
			findModule(CONNECTED_HOOK, [], (mod: any) => {
				const hook = componentOf(mod)
				if (typeof hook !== 'function') return
				useConnected = hook as () => boolean

				cleanup(
					findModule(YOUBAR, ['YouBar'], (ybMod: any) => {
						const host = hostOf(ybMod)
						if (!host) return
						const [obj, key] = host
						cleanup(
							instead(
								obj as any,
								key,
								function (this: unknown, args: any[], orig: any) {
									// Always call the hook (via inCall) and the original render below, so
									// the hook order stays stable; then drop the output during a call.
									let hide = false
									try {
										hide = inCall()
									} catch {}
									const out = Reflect.apply(orig, this, args)
									return hide ? null : out
								},
							),
						)
					}),
				)
			}),
		)
	},
})
