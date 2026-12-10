import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
	Animated,
	Dimensions,
	Keyboard,
	Modal,
	Platform,
	Pressable,
	ScrollView,
	View,
} from 'react-native'
import { palette } from './color'
import { addToMessage, send } from './input'
import { MOODS, readMood } from './mood'
import { ideas, TONES } from './replies'
import { findTarget } from './target'
import type { MoodId } from './mood'
import type { ToneId } from './replies'
import type { Target } from './target'

const KEY = 'reply-ideas'

export interface PanelOptions {
	animations: () => boolean
	tapSends: () => boolean
	keepOpen: () => boolean
	size: () => 'small' | 'medium' | 'large'
	/** Tones shown, in order. */
	tones: () => ToneId[]
	/** The tone the panel opens on (the last one used). */
	tone: () => ToneId
	setTone: (tone: ToneId) => void
}

function toast(text: string) {
	try {
		ToastActionCreators.open(KEY, { text } as never)
	} catch {}
}

function pick(text: string, sendNow: boolean, opts: PanelOptions) {
	const done = sendNow ? send(text) : addToMessage(text) || send(text)
	if (!done) return toast('Open a chat first')
	if (!opts.keepOpen()) closePanel()
}

type Colors = ReturnType<typeof palette>

function Chip({
	text,
	on,
	soft,
	colors,
	onPress,
	onLongPress,
	lines = 1,
	grow,
}: {
	text: string
	on?: boolean
	soft?: boolean
	colors: Colors
	onPress: () => void
	onLongPress?: () => void
	lines?: number
	grow?: boolean
}) {
	const { Text } = Design as any
	return (
		<Pressable
			onPress={onPress}
			onLongPress={onLongPress}
			delayLongPress={350}
			accessibilityRole="button"
			accessibilityLabel={text}
			accessibilityState={on === undefined ? undefined : { selected: on }}
			style={({ pressed }: { pressed: boolean }) => ({
				paddingHorizontal: 9,
				paddingVertical: grow ? 7 : 4,
				margin: 2,
				borderRadius: 12,
				maxWidth: '100%',
				backgroundColor: on
					? colors.tabOn
					: pressed || soft
						? colors.chipPressed
						: colors.chip,
			})}
		>
			<Text
				variant={grow ? 'text-sm/medium' : 'text-xs/semibold'}
				style={{ color: on ? colors.tabOnText : colors.text }}
				numberOfLines={lines}
			>
				{text}
			</Text>
		</Pressable>
	)
}

function Row({ children }: { children: any }) {
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			style={{ flexGrow: 0, marginTop: 4 }}
			contentContainerStyle={{ paddingHorizontal: 4 }}
			keyboardShouldPersistTaps="handled"
		>
			{children}
		</ScrollView>
	)
}

export function IdeasPanel({
	opts,
	target,
}: {
	opts: PanelOptions
	target: Target | undefined
}) {
	const { Text } = Design as any
	const colors = palette()
	const reading = useMemo(
		() => readMood(target?.text ?? '', target?.extra),
		[target],
	)
	const [mood, setMood] = useState<MoodId>(reading.moods[0])
	const tones = opts.tones()
	const [tone, setToneState] = useState<ToneId>(() =>
		tones.includes(opts.tone()) ? opts.tone() : (tones[0] ?? 'friendly'),
	)
	const setTone = (t: ToneId) => {
		setToneState(t)
		opts.setTone(t)
	}
	const detected = new Set(reading.moods)
	const moodOrder = [
		...reading.moods.map(id => MOODS.find(m => m.id === id)!).filter(Boolean),
		...MOODS.filter(m => !detected.has(m.id)),
	]
	const list = ideas(mood, tone, target?.name)
	const snippet = (
		target?.text || (target?.extra ? '(a picture, link or sticker)' : '')
	)
		.replace(/\s+/g, ' ')
		.trim()

	return (
		<View style={{ flex: 1 }}>
			<View style={{ paddingHorizontal: 10 }}>
				<Text
					variant="text-xs/medium"
					style={{ color: colors.muted }}
					numberOfLines={2}
				>
					{target
						? `${target.replying ? '↩ Replying to ' : ''}${target.name}: “${snippet.length > 140 ? `${snippet.slice(0, 139)}…` : snippet}”`
						: 'No message from someone else in this chat yet: pick a mood.'}
				</Text>
			</View>
			<Row>
				{moodOrder.map(m => (
					<Chip
						key={m.id}
						text={`${m.emoji} ${m.label}`}
						on={m.id === mood}
						soft={detected.has(m.id) && m.id !== 'neutral'}
						colors={colors}
						onPress={() => setMood(m.id)}
					/>
				))}
			</Row>
			<Row>
				{TONES.filter(t => tones.includes(t.id)).map(t => (
					<Chip
						key={t.id}
						text={`${t.emoji} ${t.label}`}
						on={t.id === tone}
						colors={colors}
						onPress={() => setTone(t.id)}
					/>
				))}
			</Row>
			<ScrollView
				style={{ flex: 1, marginTop: 4 }}
				contentContainerStyle={{
					flexDirection: 'row',
					flexWrap: 'wrap',
					paddingHorizontal: 4,
					paddingBottom: 24,
				}}
				keyboardShouldPersistTaps="handled"
			>
				{list.map(line => (
					<Chip
						key={line}
						text={line}
						grow
						lines={3}
						colors={colors}
						onPress={() => pick(line, opts.tapSends(), opts)}
						onLongPress={() => pick(line, true, opts)}
					/>
				))}
				<Text
					variant="text-xxs/medium"
					style={{ color: colors.muted, width: '100%', padding: 6 }}
				>
					{opts.tapSends()
						? 'Tap sends · hold sends'
						: 'Tap adds to your message · hold sends'}
				</Text>
			</ScrollView>
		</View>
	)
}

/**
 * Drawn by the plugin itself in a React Native Modal over the chat, as Meow Picker's picker is.
 * Only the newest host on screen opens it (the chat bar's, or the settings page's).
 */
let openWith: { opts: PanelOptions; target: Target | undefined } | undefined
const listeners = new Set<() => void>()
const notify = () => {
	for (const fn of listeners) fn()
}
/** Read by key: the build tool rewrites `Animated.View`. */
const AnimatedView: any = (Animated as any)['View']

export function closePanel() {
	openWith = undefined
	notify()
}

const hosts: number[] = []
let nextHost = 0

export function PanelHost() {
	const [, tick] = useState(0)
	const [keyboard, setKeyboard] = useState(0)
	const slide = useRef(new Animated.Value(0)).current
	const me = useRef(-1)
	if (me.current === -1) me.current = nextHost++
	useEffect(() => {
		hosts.push(me.current)
		const on = () => tick(n => n + 1)
		listeners.add(on)
		notify()
		return () => {
			listeners.delete(on)
			const i = hosts.indexOf(me.current)
			if (i !== -1) hosts.splice(i, 1)
			notify()
		}
	}, [])
	const open = !!openWith && hosts[hosts.length - 1] === me.current
	useEffect(() => {
		if (!open) return
		if (openWith?.opts.animations() === false) slide.setValue(1)
		else {
			slide.setValue(0)
			Animated.timing(slide, {
				toValue: 1,
				duration: 180,
				useNativeDriver: true,
			}).start()
		}
		const show = Keyboard.addListener(
			Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
			(e: any) => setKeyboard(e?.endCoordinates?.height ?? 0),
		)
		const hide = Keyboard.addListener(
			Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
			() => setKeyboard(0),
		)
		return () => {
			show.remove()
			hide.remove()
			setKeyboard(0)
		}
	}, [open])
	if (!open || !openWith) return null
	const screen = Dimensions.get('window').height
	const share =
		{ small: 0.38, medium: 0.5, large: 0.64 }[openWith.opts.size()] ?? 0.38
	const height = Math.min(Math.round(screen * share), screen - keyboard - 80)
	const colors = palette()
	return (
		<Modal
			visible
			transparent
			animationType="none"
			statusBarTranslucent
			onRequestClose={closePanel}
		>
			<View
				style={{
					position: 'absolute',
					top: 0,
					left: 0,
					right: 0,
					bottom: 0,
					zIndex: 1000,
					elevation: 1000,
				}}
			>
				<Pressable
					accessibilityLabel="Close reply ideas"
					onPress={closePanel}
					style={{
						position: 'absolute',
						top: 0,
						left: 0,
						right: 0,
						bottom: 0,
						backgroundColor: 'rgba(0,0,0,0.15)',
					}}
				/>
				<AnimatedView
					style={{
						position: 'absolute',
						left: 6,
						right: 6,
						bottom: keyboard ? keyboard + 4 : 8,
						height,
						paddingTop: 2,
						paddingBottom: 2,
						borderRadius: 16,
						overflow: 'hidden',
						backgroundColor: colors.panel,
						borderWidth: 1,
						borderColor: colors.border,
						transform: [
							{
								translateY: slide.interpolate({
									inputRange: [0, 1],
									outputRange: [height, 0],
								}),
							},
						],
					}}
				>
					<Pressable
						onPress={closePanel}
						accessibilityLabel="Close"
						style={{ alignItems: 'center', paddingTop: 2, paddingBottom: 4 }}
					>
						<View
							style={{
								width: 32,
								height: 4,
								borderRadius: 2,
								backgroundColor: colors.handle,
							}}
						/>
					</Pressable>
					<IdeasPanel
						key={`${openWith.target?.channelId}:${openWith.target?.text}`}
						opts={openWith.opts}
						target={openWith.target}
					/>
				</AnimatedView>
			</View>
		</Modal>
	)
}

/** Opens the panel for the chat on screen (or [channelId]). */
export function openPanel(opts: PanelOptions, channelId?: string) {
	if (!hosts.length) return toast('Open a chat first')
	try {
		Keyboard.dismiss()
	} catch {}
	let target: Target | undefined
	try {
		target = findTarget(channelId)
	} catch {}
	openWith = { opts, target }
	notify()
}
