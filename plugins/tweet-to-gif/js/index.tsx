import { AlertActionCreators, ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, TurboModuleRegistry, View } from 'react-native'
import { argument, createCommands, OptionType } from './commands'
import { LADDER, PAGE_HTML, START_STEP } from './page'
import { download, findVideo, parseLink, parseTime, type TweetLink, uploadLimit } from './tweet'
import { attachImage, watchUploads } from './upload'
import { findWebView } from './webview'

/**
 * Tweet to GIF: /gif <tweet link> makes a GIF of the post's video on your phone and puts it in
 * your message box, ready to send.
 *
 * 1. The fxtwitter API gives the video's address; the video is downloaded here.
 * 2. A WebView in the progress pop-up plays it and encodes the GIF (page.ts), shrinking it until
 *    it fits your upload limit.
 * 3. The GIF is written with Discord's file module and attached like a gallery pick.
 */

type Quality = 'best' | 'balanced' | 'small'
interface Settings {
	quality: Quality
	maxSeconds: number
	/** Largest GIF to make, MB (also never over your upload limit). */
	maxMb: number
}
const DEFAULTS: Settings = { quality: 'balanced', maxSeconds: 30, maxMb: 25 }

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
const commands = createCommands('Tweet to GIF', 2)

function toast(text: string, critical = false) {
	try {
		;(ToastActionCreators as any).open('tweet-to-gif', { text, variant: critical ? 'critical' : 'success' })
	} catch {}
}

const files = (): any => {
	try {
		return (TurboModuleRegistry as any).get('NativeFileModule')
	} catch {
		return undefined
	}
}

interface Job {
	link: TweetLink
	channelId: string
	quality: Quality
	start?: number
	end?: number
}

let jobCount = 0

function JobView({ job, close }: { job: Job; close: () => void }) {
	const { Text, Stack } = Design as any
	const WebView = findWebView()
	const [status, setStatus] = useState('Getting the post…')
	const [error, setError] = useState<string | null>(null)
	const web = useRef<any>(null)
	const ready = useRef<(() => void) | undefined>(undefined)
	// Made once: useRef(new Promise(...)) would make a new one on every render, and a render before
	// the page is ready would leave the first one waiting forever.
	const readyP = useRef<Promise<void> | undefined>(undefined)
	if (!readyP.current) readyP.current = new Promise<void>(ok => (ready.current = ok))
	const id = useRef(`j${++jobCount}`).current
	const result = useRef<{ done?: any; parts: string[] }>({ parts: [] })
	const finished = useRef<((v: any) => void) | undefined>(undefined)
	const failed = useRef<((e: Error) => void) | undefined>(undefined)
	const alive = useRef(true)

	useEffect(() => {
		const s = settings()
		const run = async () => {
			const video = await findVideo(job.link)
			if (!alive.current) return
			setStatus(video.count > 1 ? `Downloading video ${video.number} of ${video.count}…` : 'Downloading the video…')
			const b64 = await download(video.url)
			if (!alive.current) return
			setStatus('Starting…')
			await readyP.current
			const send = (code: string) => web.current?.injectJavaScript?.(`${code};true;`)
			// Parts of the video, each a multiple of 4 characters so they join back up.
			const PART = 400000
			for (let i = 0; i < b64.length; i += PART) send(`window.__xg.put(${JSON.stringify(id)},${JSON.stringify(b64.slice(i, i + PART))})`)
			const limit = Math.min(uploadLimit(job.channelId), s.maxMb) * 1000 * 1000 - 60000
			const done: any = await new Promise((ok, no) => {
				finished.current = ok
				failed.current = no
				send(
					`window.__xg.run(${JSON.stringify(id)},${JSON.stringify({
						start: job.start ?? 0,
						end: job.end ?? null,
						maxSeconds: s.maxSeconds,
						limit,
						step: START_STEP[job.quality] ?? 1,
						quality: job.quality,
					})})`,
				)
			})
			if (!alive.current) return
			setStatus('Adding it to your message…')
			const fm = files()
			if (typeof fm?.writeFile !== 'function') throw new Error("Discord's file writer wasn't found")
			const name = `tweet_${job.link.id}${video.count > 1 ? `_${video.number}` : ''}.gif`
			const path = String(await fm.writeFile('cache', name, result.current.parts.join(''), 'base64')).replace(/^file:\/\//, '')
			attachImage({ path, width: done.width, height: done.height, mime: 'image/gif' }, job.channelId)
			const notes = [
				`${(done.bytes / 1e6).toFixed(1)} MB, ${done.fps} fps, ${done.width}px`,
				done.cut ? `first ${done.seconds}s` : '',
				done.lowered ? 'made smaller to fit' : '',
			].filter(Boolean)
			toast(`GIF ready: ${notes.join(' · ')}. Tap send!`)
			close()
		}
		run().catch(e => {
			if (alive.current) setError(e?.message ?? String(e))
		})
		return () => {
			alive.current = false
			try {
				web.current?.injectJavaScript?.(`window.__xg&&window.__xg.cancel(${JSON.stringify(id)});true;`)
			} catch {}
		}
	}, [])

	const onMessage = (event: any) => {
		let m: any
		try {
			m = JSON.parse(String(event?.nativeEvent?.data ?? ''))
		} catch {
			return
		}
		if (m.type === 'ready') return ready.current?.()
		if (m.id !== id) return
		if (m.type === 'progress') {
			if (m.stage === 'colours') setStatus('Picking colours…')
			else setStatus(`Making the GIF… ${m.pct}%  (${m.fps} fps, ${m.width}px)`)
		} else if (m.type === 'error') failed.current?.(new Error(m.message))
		else if (m.type === 'done') {
			result.current = { done: m, parts: [] }
			if (!m.chunks) finished.current?.(m)
		} else if (m.type === 'chunk') {
			const r = result.current
			r.parts[m.index] = m.data
			if (r.done && r.parts.filter(Boolean).length === r.done.chunks) finished.current?.(r.done)
		}
	}

	return (
		<Stack spacing={12}>
			<View style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 10, overflow: 'hidden', backgroundColor: '#000' }}>
				{WebView ? (
					<WebView
						ref={web}
						source={{ html: PAGE_HTML, baseUrl: 'https://tweet-to-gif.local/' }}
						originWhitelist={['*']}
						javaScriptEnabled
						mediaPlaybackRequiresUserAction={false}
						allowsInlineMediaPlayback
						style={{ flex: 1, backgroundColor: '#000' }}
						onMessage={onMessage}
					/>
				) : null}
			</View>
			<Text variant="text-md/medium" color={error ? 'text-feedback-critical' : 'text-default'}>
				{WebView ? (error ?? status) : "Discord's WebView wasn't found, so the GIF can't be made here."}
			</Text>
		</Stack>
	)
}

function startJob(job: Job) {
	const { AlertModal, AlertActionButton } = Design as any
	const key = `tweet-to-gif-${Date.now()}`
	const close = () => (AlertActionCreators as any).dismissAlert(key)
	;(AlertActionCreators as any).openAlert(
		key,
		<AlertModal
			title="Tweet to GIF"
			content={<JobView job={job} close={close} />}
			actions={<AlertActionButton text="Cancel" variant="secondary" onPress={close} />}
		/>,
	)
}

function SettingsPage() {
	const { Stack, Text, TableRow, TableRowGroup } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) => storage?.set?.({ ...s, ...patch }, true)
	const status = commands.registryStatus()
	const pick = <K extends keyof Settings>(key: K, value: Settings[K], label: string, sub?: string) => (
		<TableRow
			key={`${key}-${value}`}
			label={label}
			subLabel={s[key] === value ? `Selected${sub ? ` · ${sub}` : ''}` : sub}
			onPress={() => set({ [key]: value } as Partial<Settings>)}
		/>
	)
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<Text variant="text-sm/medium" color="text-muted">
					In any chat, type /gif and paste a tweet link. The GIF is made on your phone and added to your message box, so
					you can add text and send it. Add start and end to take part of the video, like start 0:03 end 0:08.
				</Text>
				<TableRowGroup title="Quality">
					{pick('quality', 'best', 'Best', `${LADDER[START_STEP.best][0]} fps, ${LADDER[START_STEP.best][1]}px; bigger, slower`)}
					{pick('quality', 'balanced', 'Balanced', `${LADDER[START_STEP.balanced][0]} fps, ${LADDER[START_STEP.balanced][1]}px`)}
					{pick('quality', 'small', 'Small', `${LADDER[START_STEP.small][0]} fps, ${LADDER[START_STEP.small][1]}px; quick to load`)}
				</TableRowGroup>
				<TableRowGroup title="Longest GIF">
					{pick('maxSeconds', 10, '10 seconds')}
					{pick('maxSeconds', 20, '20 seconds')}
					{pick('maxSeconds', 30, '30 seconds')}
					{pick('maxSeconds', 60, '60 seconds', 'slow to make')}
				</TableRowGroup>
				<TableRowGroup title="Largest GIF">
					{pick('maxMb', 10, '10 MB', 'loads fast for everyone')}
					{pick('maxMb', 25, '25 MB')}
					{pick('maxMb', 50, '50 MB', 'needs Nitro or a boosted server')}
				</TableRowGroup>
				<Text variant="text-xs/medium" color="text-muted">
					It's never bigger than what you can upload where you send it (10 MB, more with Nitro or server boosts): if it
					would be, it's made smaller (fewer frames per second, narrower) until it fits.
				</Text>
				<TableRowGroup title="Status">
					<TableRow
						label="/gif command"
						subLabel={status.found ? 'Ready' : 'Waiting for Discord’s command list (open a chat once)'}
					/>
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		cleanup(watchUploads('[Tweet to GIF]'))
		cleanup(
			commands.registerCommand({
				name: 'gif',
				description: "Make a GIF of a tweet's video",
				options: [
					{ name: 'link', description: 'The tweet link (x.com, twitter.com, fxtwitter…)', type: OptionType.String, required: true },
					{ name: 'start', description: 'Start here, like 3 or 0:03', type: OptionType.String },
					{ name: 'end', description: 'Stop here, like 8 or 0:08', type: OptionType.String },
					{
						name: 'quality',
						description: 'How big and smooth',
						type: OptionType.String,
						choices: [
							{ name: 'best', value: 'best' },
							{ name: 'balanced', value: 'balanced' },
							{ name: 'small', value: 'small' },
						],
					},
				],
				execute(args, context) {
					const channelId = context?.channel?.id
					const reply = (content: string): void => {
						if (channelId) commands.showClientMessage({ channelId, content })
						else toast(content, true)
					}
					const link = parseLink(argument<string>(args, 'link', ''))
					if (!link) return reply("That isn't a tweet link. Paste one like https://x.com/name/status/123…")
					if (!channelId) return reply('Use it in a chat.')
					const start = parseTime(argument(args, 'start', ''))
					const end = parseTime(argument(args, 'end', ''))
					if (Number.isNaN(start) || Number.isNaN(end))
						return reply('Start and end look like 3, 3.5 or 0:03.')
					startJob({
						link,
						channelId,
						quality: argument<Quality>(args, 'quality', settings().quality),
						start,
						end,
					})
				},
			}),
			() => {
				storage = undefined
			},
		)
	},
	SettingsComponent: SettingsPage,
})
