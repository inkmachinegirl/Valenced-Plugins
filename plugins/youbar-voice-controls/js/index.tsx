import { getAssetIdByName } from '@valenced/assets'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { RootNavigationRef } from '@valenced/discord/modules/main_tabs_v2'
import { getModules, lookupModule } from '@valenced/modules/finders'
import {
	createFilterGenerator,
	FilterScopes,
	withProps,
} from '@valenced/modules/finders/filters'
import { useReRender } from '@valenced/utils/react'
import { useEffect } from 'react'
import { View } from 'react-native'
import { findModule } from './find'
import { softInstead as instead } from './patch'
import SettingsComponent from './settings'
import { BUTTON_ORDER, DefaultSettings, listeners, resolve } from './shared'
import type { JsonStorage } from '@valenced/json-storage'
import type { Filter, FilterGenerator } from '@valenced/modules/finders/filters'
import type { FC, MemoExoticComponent } from 'react'
import type { ButtonKey, Settings } from './shared'

/**
 * YouBar Controls.
 *
 * Adds desktop-style buttons to the account "You Bar" (mute, deafen, settings, DMs, favorites) and,
 * while you're in a voice call, optionally hides the whole bar so only the call-controls dock is
 * left — no stacked second row eating space.
 *
 * Reimplements and merges two GPL-3.0 plugins, rebuilt so they survive the newer Valenced build:
 *   - Desktop Bar (mute/deafen/settings) — coder.gg
 *   - YouBar+ (settings/DMs/favorites)   — Purple_Eye
 * Both called Valenced's `instead()` directly on the notifications button; the newer build proxies
 * patch targets, so that throws on enable and crashes. Everything here goes through `softInstead`
 * (falls back to a plain method swap if the proxy patch throws) and finds modules live via
 * `findModule`, so no reload is needed and a patch can never take the always-present bar down.
 */

const { IconButton } = Design

const YOUBAR = 'modules/main_tabs_v2/native/you_bar/YouBar.tsx'
const CONNECTED_HOOK =
	'modules/voice_panel/native/hooks/useIsConnectedToVoiceChannel.tsx'

let storage: JsonStorage<Settings> | undefined

/** Filled in once Discord loads the "am I in a call" hook. */
let useConnected: (() => boolean) | undefined

function settings(): Settings {
	return resolve(storage?.cache)
}

function asset(name: string): number {
	return getAssetIdByName(name)!
}

function mediaStore(): any {
	return (Stores as any).MediaEngineStore
}

interface AudioActions {
	toggleSelfMute(options?: object): void
	toggleSelfDeaf(options?: object): void
}

function audioActions(): AudioActions | undefined {
	return lookupModule(
		withProps<AudioActions>('toggleSelfMute', 'toggleSelfDeaf'),
	)[0]
}

interface TransitionModule {
	transitionToGuild(guildId: string, channelId?: string): void
}

function transitionToGuild(guildId: string) {
	lookupModule(
		withProps<TransitionModule>('transitionToGuild'),
	)[0]?.transitionToGuild(guildId)
}

function voiceState() {
	const store = mediaStore()
	const deafened = !!store?.isSelfDeaf?.()
	const muted = deafened || !!store?.isSelfMute?.()
	return { muted, deafened }
}

/** Re-render the host when the mic/deafen state changes. */
function useVoiceState() {
	const rerender = useReRender()
	useEffect(() => {
		const store = mediaStore()
		store?.addChangeListener?.(rerender)
		return () => store?.removeChangeListener?.(rerender)
	}, [rerender])
	return voiceState()
}

/** Re-render the host when a settings toggle changes. */
function useSettingsListener() {
	const rerender = useReRender()
	useEffect(() => {
		listeners.add(rerender)
		return () => {
			listeners.delete(rerender)
		}
	}, [rerender])
}

/** True only when we're confident a call is active; any doubt → false (don't hide). */
function inCall(): boolean {
	try {
		return useConnected ? !!useConnected() : false
	} catch {
		return false
	}
}

/**
 * The diagonal slash drawn over an active mute/deafen button. White with a dark edge so it stays
 * readable on top of the themed "active" accent fill (rather than clashing red-on-accent).
 */
function Slash() {
	return (
		<View
			pointerEvents="none"
			style={{
				position: 'absolute',
				top: 0,
				left: 0,
				right: 0,
				bottom: 0,
				alignItems: 'center',
				justifyContent: 'center',
			}}
		>
			<View
				style={{
					width: 24,
					height: 5,
					borderRadius: 2.5,
					backgroundColor: '#ffffff',
					borderColor: 'rgba(0, 0, 0, 0.45)',
					borderWidth: 1.5,
					transform: [{ rotate: '45deg' }],
				}}
			/>
		</View>
	)
}

/**
 * Replacement for the notifications-button (bell) renderer: renders the enabled buttons to the left
 * of the untouched bell, reusing the bell's own wrapper + sizing so the row stays consistent.
 */
function renderButtons(this: unknown, args: any[], orig: any) {
	useSettingsListener()
	const { muted, deafened } = useVoiceState()
	const s = settings()

	const res = orig(...args)
	// Never let a bad injection blank the bell (and with it the whole bar): on any doubt or error,
	// fall back to the original, unmodified bell element.
	try {
		if (!res?.props?.children) return res

		const Container = res.type
		const base = res.props.children.props ?? {}
		const size = base.size ?? 'sm'
		const idle = base.variant ?? 'tertiary'

		const make = (key: ButtonKey) => {
			switch (key) {
				case 'mute':
					return (
						<Container key="ybc-mute">
							<View>
								<IconButton
									accessibilityLabel={muted ? 'Unmute' : 'Mute'}
									variant={muted ? 'active' : idle}
									size={size}
									icon={asset('MicrophoneIcon')}
									onPress={() => audioActions()?.toggleSelfMute({})}
								/>
								{muted && <Slash />}
							</View>
						</Container>
					)
				case 'deafen':
					return (
						<Container key="ybc-deafen">
							<View>
								<IconButton
									accessibilityLabel={deafened ? 'Undeafen' : 'Deafen'}
									variant={deafened ? 'active' : idle}
									size={size}
									icon={asset('HeadphonesIcon')}
									onPress={() => audioActions()?.toggleSelfDeaf({})}
								/>
								{deafened && <Slash />}
							</View>
						</Container>
					)
				case 'settings':
					return (
						<Container key="ybc-settings">
							<IconButton
								accessibilityLabel="User Settings"
								variant={idle}
								size={size}
								icon={asset('SettingsIcon')}
								onPress={() =>
									RootNavigationRef.getRootNavigationRef()?.navigate('settings')
								}
							/>
						</Container>
					)
				case 'dm':
					return (
						<Container key="ybc-dm">
							<IconButton
								accessibilityLabel="Direct Messages"
								variant={idle}
								size={size}
								icon={asset('ChatIcon')}
								onPress={() => transitionToGuild('@me')}
							/>
						</Container>
					)
				case 'favorites':
					return (
						<Container key="ybc-favorites">
							<IconButton
								accessibilityLabel="Favorites"
								variant={idle}
								size={size}
								icon={asset('StarIcon')}
								onPress={() => transitionToGuild('@favorites')}
							/>
						</Container>
					)
			}
		}

		return (
			<>
				{BUTTON_ORDER.filter(key => s[key]).map(make)}
				{res}
			</>
		)
	} catch {
		return res
	}
}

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

function componentOf(mod: any): any {
	if (typeof mod?.default === 'function') return mod.default
	if (typeof mod === 'function') return mod
	return undefined
}

type WithMemoizedComponentName = FilterGenerator<
	<P = object>(
		name: string,
	) => Filter<{
		Result: MemoExoticComponent<FC<P>>
		Scopes: [typeof FilterScopes.Initialized]
	}>
>

const withMemoizedComponentName = createFilterGenerator(
	([name], _, exports) => exports?.type?.name === name,
	([name]) => `memoizedComponentName(${name})`,
	FilterScopes.Initialized,
) as WithMemoizedComponentName

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: {
		load: true,
		default: DefaultSettings,
	},
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(() => {
			listeners.clear()
			storage = undefined
		})

		// Buttons: patch the bell (YouBarNotificationsButton memo) and render siblings next to it.
		cleanup(
			getModules(
				withMemoizedComponentName('YouBarNotificationsButton'),
				(bell: any) => {
					if (!bell?.type) return
					cleanup(instead(bell, 'type', renderButtons))
				},
			),
		)

		// Hide-in-call: resolve the "in a call" hook first (the YouBar patch calls it every render,
		// so it must exist before the patch installs — stable hook order), then wrap the YouBar.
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
							instead(obj, key, function (this: unknown, a: any[], o: any) {
								useSettingsListener()
								// Always call the hook (via inCall) and the original render, so the
								// hook order stays stable; then drop the output during a call.
								let hide = false
								try {
									hide = settings().hideInCall === true && inCall() === true
								} catch {}
								const out = Reflect.apply(o, this, a)
								return hide ? null : out
							}),
						)
					}),
				)
			}),
		)
	},
	SettingsComponent,
})
