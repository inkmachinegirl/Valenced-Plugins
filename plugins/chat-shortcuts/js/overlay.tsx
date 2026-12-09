import { ToastActionCreators } from '@valenced/discord/actions'
import { Stores } from '@valenced/discord/flux'
import { ReactNavigationNative } from '@valenced/externals/react-navigation'
import { getModules } from '@valenced/modules/finders'
import {
	createFilterGenerator,
	FilterScopes,
} from '@valenced/modules/finders/filters'
import { after } from '@valenced/patcher'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import { useEffect, useRef, useState } from 'react'
import {
	Dimensions,
	Image,
	Pressable,
	ScrollView,
	Text,
	View,
} from 'react-native'
import { findModule } from './find'
import {
	infoOf,
	move,
	open,
	remove,
	SIZES,
	save,
	unreadOf,
	useSettings,
} from './shortcuts'
import type { Shortcut } from './shortcuts'

/**
 * The shortcuts, floating above the You bar while you're on the main screens (not in a chat).
 *
 * - Where and when: an invisible marker is put in the You bar (next to its bell,
 *   YouBarNotificationsButton, the way Quick Access adds its buttons). It reports whether its
 *   screen is the one in front (React Navigation's useIsFocused: a chat or settings opened over it
 *   makes it false) and where the bar is on screen.
 * - Drawn in a host beside Discord's toast container (AppToastContainer), which is over every
 *   screen, like Multi Select's bar and Sticker GIFs' host.
 */

// ---------------------------------------------------------------------------------------------
// The You bar marker.

interface Bar {
	focused: boolean
	/** The bar's top on screen. */
	top: number
}
const bars = new Map<number, Bar>()
let nextBar = 0
const listeners = new Set<() => void>()
const emit = () => {
	for (const l of listeners)
		try {
			l()
		} catch {}
}
export const barSeen = () => bars.size > 0

function currentBar(): Bar | undefined {
	for (const b of bars.values()) if (b.focused) return b
	return undefined
}

function useFocused(): boolean {
	try {
		return (ReactNavigationNative as any).useIsFocused()
	} catch {
		return true
	}
}

function Marker() {
	const focused = useFocused()
	const ref = useRef<any>(null)
	const id = useRef(-1)
	if (id.current < 0) id.current = nextBar++
	const measure = () => {
		try {
			ref.current?.measureInWindow?.((_x: number, y: number) => {
				const b = bars.get(id.current)
				if (b && Number.isFinite(y) && Math.abs(b.top - y) > 1) {
					b.top = y
					emit()
				}
			})
		} catch {}
	}
	useEffect(() => {
		bars.set(id.current, { focused, top: bars.get(id.current)?.top ?? 0 })
		emit()
		// The bar settles after the tab's animation.
		const t = setTimeout(measure, 400)
		return () => clearTimeout(t)
	}, [focused])
	useEffect(
		() => () => {
			bars.delete(id.current)
			emit()
		},
		[],
	)
	return (
		<View
			ref={ref}
			collapsable={false}
			pointerEvents="none"
			onLayout={measure}
			style={{
				position: 'absolute',
				top: 0,
				left: 0,
				width: 1,
				height: 1,
				opacity: 0,
			}}
		/>
	)
}

// ---------------------------------------------------------------------------------------------
// The bubbles.

const GAP = 10
const toast = (text: string) => {
	try {
		;(ToastActionCreators as any).open('chat-shortcuts', { text })
	} catch {}
}

function Bubble({
	sc,
	size,
	badges,
	onLong,
}: {
	sc: Shortcut
	size: number
	badges: boolean
	onLong: () => void
}) {
	const info = infoOf(sc)
	const { mentions, unread } = badges
		? unreadOf(sc)
		: { mentions: 0, unread: false }
	const round = sc.kind === 'guild' ? size * 0.3 : size / 2
	return (
		<Pressable
			onPress={() => {
				if (!open(sc)) toast("Couldn't open it")
			}}
			onLongPress={onLong}
			delayLongPress={350}
			accessibilityRole="button"
			accessibilityLabel={info.name}
			style={({ pressed }: { pressed: boolean }) => ({
				width: size,
				height: size,
				opacity: pressed ? 0.7 : info.missing ? 0.45 : 1,
			})}
		>
			<View
				style={{
					width: size,
					height: size,
					borderRadius: round,
					overflow: 'hidden',
					backgroundColor: '#5865f2',
					alignItems: 'center',
					justifyContent: 'center',
					elevation: 6,
				}}
			>
				{info.image ? (
					<Image
						source={{ uri: info.image }}
						style={{ width: size, height: size }}
					/>
				) : (
					<Text
						style={{
							color: '#fff',
							fontWeight: '700',
							fontSize: size * (info.initials.length > 2 ? 0.26 : 0.34),
						}}
					>
						{info.initials}
					</Text>
				)}
			</View>
			{info.mark ? (
				<View
					style={{
						position: 'absolute',
						left: -2,
						bottom: -2,
						minWidth: size * 0.38,
						height: size * 0.38,
						borderRadius: size * 0.19,
						backgroundColor: '#111214',
						alignItems: 'center',
						justifyContent: 'center',
						paddingHorizontal: 2,
					}}
				>
					<Text
						style={{
							color: '#dbdee1',
							fontWeight: '800',
							fontSize: size * 0.22,
						}}
					>
						{info.mark}
					</Text>
				</View>
			) : null}
			{mentions > 0 ? (
				<View
					style={{
						position: 'absolute',
						right: -3,
						top: -3,
						minWidth: 20,
						height: 20,
						borderRadius: 10,
						backgroundColor: '#f23f43',
						borderWidth: 2,
						borderColor: '#111214',
						alignItems: 'center',
						justifyContent: 'center',
						paddingHorizontal: 4,
					}}
				>
					<Text style={{ color: '#fff', fontWeight: '800', fontSize: 11 }}>
						{mentions > 99 ? '99+' : mentions}
					</Text>
				</View>
			) : unread ? (
				<View
					style={{
						position: 'absolute',
						right: 0,
						top: 0,
						width: 12,
						height: 12,
						borderRadius: 6,
						backgroundColor: '#fff',
						borderWidth: 2,
						borderColor: '#111214',
					}}
				/>
			) : null}
		</Pressable>
	)
}

function Chevron({ up, size }: { up: boolean; size: number }) {
	const Icon: any =
		lookupGeneratedIconComponent(
			(up ? 'ChevronLargeUpIcon' : 'ChevronLargeDownIcon') as any,
		) ??
		lookupGeneratedIconComponent(
			(up ? 'ChevronSmallUpIcon' : 'ChevronSmallDownIcon') as any,
		)
	return Icon ? (
		<Icon size="md" color="#ffffff" />
	) : (
		<Text style={{ color: '#fff', fontSize: size * 0.4, fontWeight: '800' }}>
			{up ? '⌃' : '⌄'}
		</Text>
	)
}

/** Remove / move, shown beside a bubble that was held. */
function Menu({
	sc,
	onClose,
	index,
	count,
}: {
	sc: Shortcut
	onClose: () => void
	index: number
	count: number
}) {
	const info = infoOf(sc)
	const row = (
		label: string,
		run: () => void,
		danger = false,
		disabled = false,
	) => (
		<Pressable
			key={label}
			disabled={disabled}
			onPress={() => {
				run()
				onClose()
			}}
			style={({ pressed }: { pressed: boolean }) => ({
				paddingVertical: 10,
				paddingHorizontal: 14,
				backgroundColor: pressed ? '#2b2d31' : 'transparent',
				opacity: disabled ? 0.35 : 1,
			})}
		>
			<Text
				style={{
					color: danger ? '#f23f43' : '#f2f3f5',
					fontSize: 15,
					fontWeight: '600',
				}}
			>
				{label}
			</Text>
		</Pressable>
	)
	return (
		<View
			style={{
				backgroundColor: '#111214',
				borderRadius: 12,
				paddingVertical: 6,
				minWidth: 190,
				maxWidth: 260,
				elevation: 12,
				borderWidth: 1,
				borderColor: '#2b2d31',
			}}
		>
			<Text
				numberOfLines={1}
				style={{
					color: '#b5bac1',
					fontSize: 12,
					paddingHorizontal: 14,
					paddingVertical: 6,
				}}
			>
				{info.name}
			</Text>
			{row('Open', () => open(sc))}
			{row('Move up', () => move(sc, -1), false, index === 0)}
			{row('Move down', () => move(sc, 1), false, index === count - 1)}
			{row('Remove shortcut', () => remove(sc), true)}
		</View>
	)
}

function Shortcuts() {
	const s = useSettings()
	const [, tick] = useState(0)
	const [held, setHeld] = useState<Shortcut | null>(null)
	useEffect(() => {
		const on = () => tick(n => n + 1)
		listeners.add(on)
		// Unread badges and names follow Discord's stores.
		const stores = [
			'ReadStateStore',
			'GuildReadStateStore',
			'UserStore',
			'GuildStore',
			'ChannelStore',
		]
			.map(n => (Stores as any)[n])
			.filter(Boolean)
		let timer: ReturnType<typeof setTimeout> | undefined
		const soon = () => {
			if (!timer)
				timer = setTimeout(() => {
					timer = undefined
					on()
				}, 300)
		}
		for (const st of stores)
			try {
				st.addChangeListener?.(soon)
			} catch {}
		const dims = Dimensions.addEventListener?.('change', on)
		return () => {
			listeners.delete(on)
			if (timer) clearTimeout(timer)
			for (const st of stores)
				try {
					st.removeChangeListener?.(soon)
				} catch {}
			dims?.remove?.()
		}
	}, [])
	const bar = currentBar()
	if (!bar || !s.shortcuts.length) return null

	const size = SIZES[s.size] ?? 50
	const screen = Dimensions.get('window')
	// Just above the bar; if it wasn't measured, a bit above the bottom.
	const bottom =
		bar.top > screen.height * 0.4 ? screen.height - bar.top + 12 : 110
	const column = s.layout === 'column'
	const side = s.side === 'left' ? { left: 14 } : { right: 14 }
	const many = s.shortcuts.length > s.visible
	const span =
		s.visible * size + (s.visible - 1) * GAP + (many ? size * 0.45 : 0)

	const list = s.collapsed ? null : (
		<ScrollView
			horizontal={!column}
			showsVerticalScrollIndicator={false}
			showsHorizontalScrollIndicator={false}
			style={
				column
					? { maxHeight: span, flexGrow: 0 }
					: { maxWidth: span, flexGrow: 0 }
			}
			contentContainerStyle={{
				gap: GAP,
				padding: 4,
				alignItems: 'center',
				flexDirection: column ? 'column' : 'row',
			}}
			keyboardShouldPersistTaps="handled"
		>
			{s.shortcuts.map(sc => (
				<Bubble
					key={`${sc.kind}:${sc.id}`}
					sc={sc}
					size={size}
					badges={s.badges}
					onLong={() => setHeld(sc)}
				/>
			))}
		</ScrollView>
	)
	const toggle = (
		<Pressable
			onPress={() => {
				setHeld(null)
				save({ collapsed: !s.collapsed })
			}}
			accessibilityRole="button"
			accessibilityLabel={s.collapsed ? 'Show shortcuts' : 'Hide shortcuts'}
			style={({ pressed }: { pressed: boolean }) => ({
				width: size,
				height: size,
				borderRadius: size / 2,
				backgroundColor: pressed ? '#4e5058' : '#3a3c42',
				alignItems: 'center',
				justifyContent: 'center',
				elevation: 6,
				margin: 4,
			})}
		>
			{/* Up opens them (they're above); down puts them away. In a row: left / right. */}
			<Chevron up={s.collapsed} size={size} />
		</Pressable>
	)
	const index = held
		? s.shortcuts.findIndex(x => x.kind === held.kind && x.id === held.id)
		: -1
	return (
		<View
			pointerEvents="box-none"
			style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
		>
			{held && index >= 0 ? (
				<Pressable
					onPress={() => setHeld(null)}
					style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
				/>
			) : null}
			<View
				pointerEvents="box-none"
				style={{
					position: 'absolute',
					bottom,
					...side,
					flexDirection: column
						? 'column'
						: s.side === 'left'
							? 'row-reverse'
							: 'row',
					alignItems: 'center',
				}}
			>
				{list}
				{toggle}
			</View>
			{held && index >= 0 ? (
				<View
					style={{
						position: 'absolute',
						bottom: bottom + size + 12,
						...(s.side === 'left'
							? { left: 14 + size + 12 }
							: { right: 14 + size + 12 }),
					}}
				>
					<Menu
						sc={held}
						index={index}
						count={s.shortcuts.length}
						onClose={() => setHeld(null)}
					/>
				</View>
			) : null}
		</View>
	)
}

// ---------------------------------------------------------------------------------------------
// Hooking in.

const nameOf = (value: unknown, depth = 0): string => {
	const v = value as any
	if (!v || depth > 3) return ''
	if (typeof v === 'function') return v.displayName || v.name || ''
	if (typeof v !== 'object') return ''
	return (
		v.displayName ||
		nameOf(v.type, depth + 1) ||
		nameOf(v.render, depth + 1) ||
		''
	)
}

const withComponentName = createFilterGenerator<[name: string]>(
	([name], _id, exports) => {
		if (
			!exports ||
			(typeof exports !== 'object' && typeof exports !== 'function')
		)
			return false
		if (nameOf(exports) === name) return true
		if (typeof exports !== 'object') return false
		for (const key of Object.keys(exports)) {
			try {
				if (nameOf((exports as any)[key]) === name) return true
			} catch {}
		}
		return false
	},
	([name]) => `dev.ketsuyumi.chat-shortcuts.componentName(${name})`,
	FilterScopes.Initialized,
)

export function installOverlay(
	cleanup: (...fns: Array<() => unknown>) => unknown,
) {
	let active = true
	cleanup(() => {
		active = false
		bars.clear()
		emit()
	})
	// The host over every screen.
	cleanup(
		findModule('modules/toast/native/AppToastContainer.tsx', [], (mod: any) => {
			if (typeof mod?.default !== 'function') return
			cleanup(
				after(mod, 'default', ((rendered: any) =>
					active ? (
						<>
							{rendered}
							<Shortcuts />
						</>
					) : (
						rendered
					)) as never),
			)
		}),
	)
	// The marker in the You bar.
	const patched = new WeakSet<object>()
	cleanup(
		getModules(
			withComponentName('YouBarNotificationsButton'),
			namespace => {
				const ns = namespace as any
				if (!ns || typeof ns !== 'object') return
				for (const key of Object.keys(ns)) {
					const value = ns[key]
					if (nameOf(value) !== 'YouBarNotificationsButton') continue
					const [target, prop] =
						typeof value === 'function'
							? [ns, key]
							: typeof value?.type === 'function'
								? [value, 'type']
								: typeof value?.render === 'function'
									? [value, 'render']
									: [null, null]
					if (!target || patched.has(target[prop as string])) continue
					try {
						cleanup(
							after(
								target,
								prop as never,
								((rendered: unknown) =>
									active && rendered ? (
										<>
											{rendered}
											<Marker />
										</>
									) : (
										rendered
									)) as never,
							),
						)
						patched.add(target[prop as string])
					} catch {}
				}
			},
			{ returnNamespace: true, max: 5 } as never,
		),
	)
}
