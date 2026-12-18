import { Design } from '@valenced/discord/design'
import { Component, cloneElement, createElement, isValidElement } from 'react'
import { View } from 'react-native'
import { findModule } from './find'
import { softAfter as after } from './patch'

/**
 * YouBar Voice Controls (experimental).
 *
 * Discord's bottom "YouBar" (your account row) and the "Voice Panel Dock" (the mic / soundboard /
 * hang-up bar) are two separate rows while you're in a call, which eats vertical space. This grafts
 * the dock's control buttons onto the YouBar so the controls live in your bar.
 *
 * v1 keeps the real dock visible as a safety net — if the grafted buttons don't render on a given
 * build, you still have the dock to control the call. Everything here is wrapped so a failure can
 * only make the extra buttons not appear; it can never crash the always-present YouBar.
 */

const YOUBAR = 'modules/main_tabs_v2/native/you_bar/YouBar.tsx'
const CONNECTED_HOOK =
	'modules/voice_panel/native/hooks/useIsConnectedToVoiceChannel.tsx'
const BUTTONS: Array<[name: string, path: string]> = [
	[
		'mic',
		'modules/voice_panel/native/controls/buttons/VoicePanelMicButton.tsx',
	],
	[
		'soundboard',
		'modules/voice_panel/native/controls/buttons/VoicePanelSoundboardButton.tsx',
	],
	[
		'disconnect',
		'modules/voice_panel/native/controls/buttons/VoicePanelDisconnectCancelButton.tsx',
	],
]

/** Component refs, filled in as Discord loads the modules. */
const parts: {
	useConnected?: () => boolean
	buttons: Record<string, any>
} = { buttons: {} }

/** Memo/forwardRef/plain export → [host, key] so we can patch the right callable. */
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

/** Pick the component out of a module however it's exported. */
function componentOf(mod: any): any {
	if (typeof mod?.default === 'function' || typeof mod?.default === 'object')
		return mod.default
	if (typeof mod === 'function') return mod
	return undefined
}

/** Append `child` as the last child of `out` (inline, same row), if `out` is an element. */
function addChild(out: any, child: any): any {
	if (!isValidElement(out)) return out
	const kids = (out as any).props?.children
	const list = kids == null ? [] : Array.isArray(kids) ? kids : [kids]
	return cloneElement(out as any, undefined, ...list, child)
}

/** Keeps one failing button from taking down the YouBar. */
class Guard extends Component<{ children?: any }, { dead: boolean }> {
	state = { dead: false }
	static getDerivedStateFromError() {
		return { dead: true }
	}
	componentDidCatch() {}
	render() {
		return this.state.dead ? null : (this.props.children ?? null)
	}
}

function VoiceControls() {
	let connected = true
	try {
		connected = parts.useConnected ? !!parts.useConnected() : true
	} catch {
		connected = false
	}
	if (!connected) return null

	const kids: any[] = []
	for (const [name] of BUTTONS) {
		const Btn = parts.buttons[name]
		if (!Btn) continue
		kids.push(createElement(Guard, { key: name }, createElement(Btn as any)))
	}
	if (!kids.length) return null
	return createElement(
		View,
		{
			key: 'ybvc-row',
			style: {
				flexDirection: 'row',
				alignItems: 'center',
				gap: 8,
				marginLeft: 8,
			},
		},
		...kids,
	)
}

export default plugin({
	start({ cleanup }) {
		// Load the button components and the "is connected" hook. These just fill refs; the hook
		// must be resolved before we patch the YouBar, so its presence is stable across renders.
		for (const [name, path] of BUTTONS)
			cleanup(
				findModule(path, [], (mod: any) => {
					const c = componentOf(mod)
					if (c) parts.buttons[name] = c
				}),
			)

		cleanup(
			findModule(CONNECTED_HOOK, [], (mod: any) => {
				const hook = componentOf(mod)
				if (typeof hook !== 'function') return
				parts.useConnected = hook as () => boolean

				// Only now patch the YouBar, so VoiceControls can always call the hook.
				cleanup(
					findModule(YOUBAR, ['YouBar'], (ybMod: any) => {
						const host = hostOf(ybMod)
						if (!host) return
						const [obj, key] = host
						cleanup(
							after(obj as any, key, (rendered: any) => {
								try {
									const row = createElement(VoiceControls, {
										key: 'ybvc',
									})
									const merged = addChild(rendered, row)
									if (merged !== rendered) return merged
									// Couldn't inject inline — fall back to a sibling after the bar.
									return createElement(
										(Design as any).Stack ?? View,
										{ key: 'ybvc-wrap' },
										rendered,
										row,
									)
								} catch {
									return rendered
								}
							}),
						)
					}),
				)
			}),
		)
	},
})
