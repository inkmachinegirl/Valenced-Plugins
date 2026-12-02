import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { argument, createCommands, OptionType } from './commands'
import { activitySharing, turnOnActivitySharing } from './sharing'
import {
	buildActivity,
	DEFAULT_APP_ID,
	DEFAULTS,
	discordView,
	getMonitor,
	kindFor,
	type Kind,
	type Line,
	type Monitor,
	type Picture,
	refresh,
	type Settings,
	start,
	subscribe,
} from './presence'

/**
 * Now Playing Status: what your phone plays, as your Discord status ("Listening to <song>"), set
 * from inside Discord. The settings page is also the monitor: what's playing, exactly what's
 * sent, and whether Discord is showing it.
 */

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
const save = (s: Settings) => storage?.set?.(s, true)
const commands = createCommands('Now Playing Status', 3)

function toast(text: string, critical = false) {
	try {
		;(ToastActionCreators as any).open('now-playing-status', { text, variant: critical ? 'critical' : 'success' })
	} catch {}
}

function useMonitor(): Monitor {
	const [m, setM] = useState(getMonitor())
	useEffect(() => subscribe(() => setM(getMonitor())), [])
	// Ticks the progress and "seconds ago" text.
	const [, tick] = useState(0)
	useEffect(() => {
		const id = setInterval(() => tick(n => n + 1), 1000)
		return () => clearInterval(id)
	}, [])
	return m
}

const clock = (ms: number) => {
	const s = Math.max(0, Math.floor(ms / 1000))
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const ago = (t: number) => {
	const s = Math.round((Date.now() - t) / 1000)
	return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`
}
const time = (t: number) => new Date(t).toTimeString().slice(0, 8)

const VERB = { 0: 'Playing', 2: 'Listening to', 3: 'Watching' } as Record<number, string>

/** The status as others see it: the short line, then the card. */
function Preview({ activity }: { activity: any }) {
	const { Text } = Design as any
	if (!activity) return null
	const line =
		activity.status_display_type === 2 ? activity.details : activity.status_display_type === 1 ? activity.state : activity.name
	return (
		<View style={{ gap: 2, padding: 12, borderRadius: 12, backgroundColor: 'rgba(127,127,127,0.12)' }}>
			<Text variant="text-xs/semibold" color="text-muted">
				STATUS LINE
			</Text>
			<Text variant="text-md/semibold">
				{VERB[activity.type] ?? ''} {line}
			</Text>
			<Text variant="text-xs/semibold" color="text-muted" style={{ marginTop: 8 }}>
				PROFILE CARD
			</Text>
			<Text variant="text-sm/semibold">
				{VERB[activity.type] ?? ''} {activity.name}
			</Text>
			<Text variant="text-sm/medium">{activity.details}</Text>
			{activity.state ? (
				<Text variant="text-sm/medium" color="text-muted">
					{activity.state}
				</Text>
			) : null}
			{activity.timestamps?.end ? (
				<Text variant="text-xs/medium" color="text-muted">
					{clock(Date.now() - activity.timestamps.start)} / {clock(activity.timestamps.end - activity.timestamps.start)}
				</Text>
			) : null}
			{activity.assets?.large_image ? (
				<Text variant="text-xs/medium" color="text-muted">
					With cover
				</Text>
			) : null}
		</View>
	)
}

const PHASE_COLOR: Record<string, string> = {
	showing: 'text-feedback-positive',
	off: 'text-muted',
	'nothing-playing': 'text-muted',
	'paused-hidden': 'text-muted',
	'app-off': 'text-muted',
}

function SettingsPage() {
	const { Text, Stack, TableRowGroup, TableRow, TableSwitchRow, TextInput } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const m = useMonitor()
	const set = (patch: Partial<Settings>) => {
		save({ ...s, ...patch })
		setTimeout(refresh, 0)
	}
	const view = discordView()
	const sharing = activitySharing()
	const media = m.media
	const pick = <K extends 'kind' | 'line' | 'picture'>(key: K, value: Settings[K], label: string, sub?: string) => (
		<TableRow
			key={`${key}-${value}`}
			label={label}
			subLabel={s[key] === value ? `Selected${sub ? ` · ${sub}` : ''}` : sub}
			onPress={() => set({ [key]: value } as Partial<Settings>)}
		/>
	)
	const seen = Object.entries(s.seen).sort((a, b) => a[1].localeCompare(b[1]))

	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
			<Stack spacing={20}>
				<TableRowGroup>
					<TableSwitchRow
						label="Show what I'm playing"
						subLabel="As your Discord status, from any music or video app"
						value={s.on}
						onValueChange={(on: boolean) => set({ on })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Monitor">
					<TableRow
						label={m.detail || 'Starting…'}
						subLabel={m.error || (m.sentAt ? `Last sent ${ago(m.sentAt)}` : 'Nothing sent yet')}
					/>
					{media ? (
						<TableRow
							label={`${media.playing ? '▶' : '⏸'} ${media.title}`}
							subLabel={[
								media.artist,
								media.app || media.pkg,
								media.duration > 0 ? `${clock(media.position)} / ${clock(media.duration)}` : '',
							]
								.filter(Boolean)
								.join(' · ')}
						/>
					) : null}
					<TableRow
						label="Discord"
						subLabel={
							m.sent
								? view.ours
									? 'Showing it in your status'
									: view.accepted
										? sharing === false
											? 'Discord took it but keeps it out of your status, because "Share your activity" is off'
											: 'Discord took it but keeps it out of your status'
										: "Discord hasn't taken it (it can take a few seconds)"
								: view.others.length
									? `Showing: ${view.others.map(a => a?.name).join(', ')}`
									: 'No activity in your status'
						}
					/>
					<TableRow
						label="Share your activity"
						subLabel={
							sharing === false
								? 'Off in Discord: nobody sees your activity. Tap to turn it on'
								: sharing
									? 'On'
									: "Couldn't read it (Discord's default is on)"
						}
						arrow={sharing === false}
						onPress={
							sharing === false
								? () =>
										turnOnActivitySharing().then(
											() => toast('Activity sharing is on'),
											(e: any) => toast(e?.message ?? "Couldn't turn it on", true),
										)
								: undefined
						}
					/>
					{m.coverNote && s.cover ? <TableRow label="Picture" subLabel={m.coverNote} /> : null}
				</TableRowGroup>
				<Text variant="text-xs/semibold" color={(PHASE_COLOR[m.phase] ?? 'text-feedback-critical') as any}>
					{m.phase === 'showing' ? 'Live' : m.phase.replace(/-/g, ' ')}
				</Text>

				{m.sent ? (
					<Preview activity={m.sent} />
				) : media && s.on ? (
					<View style={{ opacity: 0.5 }}>
						<Preview activity={buildActivity(s, media)} />
					</View>
				) : null}

				<TableRowGroup title="Type">
					{pick('kind', 'auto' as Kind, 'Automatic', 'Watching for video apps, Listening for the rest')}
					{pick('kind', 'listening' as Kind, 'Listening to')}
					{pick('kind', 'watching' as Kind, 'Watching')}
					{pick('kind', 'playing' as Kind, 'Playing')}
				</TableRowGroup>
				{media ? (
					<Text variant="text-xs/medium" color="text-muted">
						Now: {kindFor(s, media)}
					</Text>
				) : null}

				<TableRowGroup title="Status line shows">
					{pick('line', 'song' as Line, 'The song', 'Listening to Song name')}
					{pick('line', 'artist' as Line, 'The artist', 'Listening to Artist')}
					{pick('line', 'app' as Line, 'The app', 'Listening to Spotify')}
				</TableRowGroup>

				<TableRowGroup title="Picture">
					{pick('picture', 'app' as Picture, 'App icon', 'The app\'s logo, with the song\'s cover as a small badge')}
					{pick('picture', 'cover' as Picture, 'Song cover', 'The cover, with the app\'s logo as a small badge')}
				</TableRowGroup>

				<TableRowGroup title="Details">
					<TableSwitchRow
						label="Keep it while paused"
						subLabel="Off: your status clears when you pause"
						value={s.showPaused}
						onValueChange={(showPaused: boolean) => set({ showPaused })}
					/>
					<TableSwitchRow
						label="Progress bar"
						subLabel="Time played and length"
						value={s.progress}
						onValueChange={(progress: boolean) => set({ progress })}
					/>
					<TableSwitchRow
						label="Picture"
						subLabel="Cover from the player, iTunes, Deezer or the YouTube video. Off: no picture"
						value={s.cover}
						onValueChange={(cover: boolean) => set({ cover })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Apps">
					{seen.length ? (
						seen.map(([pkg, name]) => (
							<TableSwitchRow
								key={pkg}
								label={name}
								subLabel={pkg}
								value={!s.off.includes(pkg)}
								onValueChange={(v: boolean) =>
									set({ off: v ? s.off.filter(p => p !== pkg) : [...s.off, pkg] })
								}
							/>
						))
					) : (
						<TableRow label="Apps appear here once they play something" />
					)}
				</TableRowGroup>

				<TableRowGroup title="Log">
					{m.log.length ? (
						m.log.slice(0, 15).map((e, i) => (
							<TableRow key={`${e.t}-${i}`} label={e.text} subLabel={time(e.t)} />
						))
					) : (
						<TableRow label="Nothing yet" />
					)}
				</TableRowGroup>

				<Stack spacing={8}>
					<Text variant="text-sm/semibold">Discord application ID (optional)</Text>
					{TextInput ? (
						<TextInput
							placeholder={DEFAULT_APP_ID}
							value={s.appId}
							onChange={(appId: string) => save({ ...s, appId: appId.replace(/\D/g, '') })}
							isClearable
						/>
					) : null}
					<Text variant="text-xs/medium" color="text-muted">
						Discord needs an app for the status. Empty uses Multi Scrobbler's. Covers are shown through it.
					</Text>
				</Stack>

				<Text variant="text-xs/medium" color="text-muted">
					Needs the Media Bridge app with notification access. Media Controls isn't needed (it's used if this plugin's own part isn't running). Type /nowplaying in any
					chat to turn it on or off.
				</Text>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(start(settings, save))
		cleanup(
			commands.registerCommand({
				name: 'nowplaying',
				description: 'Turn your now-playing status on or off',
				options: [
					{
						name: 'turn',
						description: 'on or off (leave empty to switch)',
						type: OptionType.String,
						choices: [
							{ name: 'on', value: 'on' },
							{ name: 'off', value: 'off' },
						],
					},
				],
				execute(args, context) {
					const s = settings()
					const want = argument<string>(args, 'turn', '')
					const on = want ? want === 'on' : !s.on
					save({ ...s, on })
					setTimeout(refresh, 0)
					const m = getMonitor()
					const text = on
						? `Now playing status is on${m.media ? `: ${m.media.title}` : ''}`
						: 'Now playing status is off'
					const channelId = context?.channel?.id
					if (channelId) commands.showClientMessage({ channelId, content: text })
					else toast(text)
				},
			}),
			() => {
				storage = undefined
			},
		)
	},
	SettingsComponent: SettingsPage,
})
