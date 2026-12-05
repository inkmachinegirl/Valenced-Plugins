import {
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { after } from '@valenced/patcher'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, TurboModuleRegistry, View } from 'react-native'
import { PAGE_HTML } from './page'
import { pickerDiag, startPicker } from './picker'
import { STORAGE_NAME, storageChat, upload } from './storage'
import { getModuleByPath } from './modules'
import { findWebView } from './webview'
import type { ChatBox, PickedGif } from './picker'
import { sendDiag, startSendHook } from './send'

/**
 * Sticker GIFs: GIFs you pick in the GIF picker are sent at sticker size, for everyone.
 *
 * Normally a picked GIF is sent as a Tenor/Giphy link, and every app shows that link big. Here the
 * GIF is remade on your phone as a GIF file that fits in a sticker-sized square (160 px, like
 * Discord's stickers) and sent as a link to that file, which every app draws at the file's own
 * size. (Not as an upload: the phone app stretches uploads to the message's width.)
 *
 * 1. picker.ts catches the pick (the Tenor link isn't sent).
 * 2. The GIF (its MP4, GIF or WebP) is downloaded and remade in a WebView (page.ts).
 * 3. storage.ts uploads it to your private "Sticker GIFs" chat, and its link is sent where you
 *    picked the GIF, the way Discord sends a GIF's link (a reply stays a reply).
 */

interface Settings {
	on: boolean
	/** Longest side, px. */
	size: number
	/** The private chat the GIFs are uploaded to (made on first use). */
	storageId?: string
}
const DEFAULTS: Settings = { on: true, size: 160 }
const SIZES: Array<[number, string, string?]> = [
	[128, 'Small', '128 px'],
	[160, 'Sticker', "160 px, the size of Discord's stickers"],
	[200, 'Large', '200 px'],
	[240, 'Larger', '240 px'],
]
/** Frames a second taken from GIFs that come as video. */
const FPS = 20
const MAX_SECONDS = 15

let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })

const files = (): any => {
	try {
		return (TurboModuleRegistry as any).get('NativeFileModule')
	} catch {
		return undefined
	}
}

/** Your upload limit here, MB (Nitro and server boosts raise it). From Tweet to GIF. */
function uploadLimit(channelId: string): number {
	const S = Stores as any
	let mb = 10
	try {
		const tier = S.UserStore?.getCurrentUser?.()?.premiumType
		if (tier === 2) mb = 500
		else if (tier === 1 || tier === 3) mb = 50
	} catch {}
	try {
		const guildId = S.ChannelStore?.getChannel?.(channelId)?.guild_id
		const boost = guildId ? S.GuildStore?.getGuild?.(guildId)?.premiumTier : 0
		if (boost === 2) mb = Math.max(mb, 50)
		else if (boost === 3) mb = Math.max(mb, 100)
	} catch {}
	return mb
}

const MIME_BY_EXT: Record<string, string> = {
	mp4: 'video/mp4',
	webm: 'video/webm',
	gif: 'image/gif',
	webp: 'image/webp',
	png: 'image/png',
	avif: 'image/avif',
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** The first bytes of base64 data (no atob needed). */
function head(b64: string, n: number): number[] {
	const out: number[] = []
	for (let i = 0; out.length < n && i + 3 < b64.length; i += 4) {
		const v =
			(B64.indexOf(b64[i]) << 18) |
			(B64.indexOf(b64[i + 1]) << 12) |
			((B64.indexOf(b64[i + 2]) & 63) << 6) |
			(B64.indexOf(b64[i + 3]) & 63)
		out.push((v >> 16) & 255, (v >> 8) & 255, v & 255)
	}
	return out.slice(0, n)
}

/** What a file is, from its first bytes: servers don't always say, or say it right. */
function sniff(b64: string): string | undefined {
	const b = head(b64, 16)
	const text = (from: number, to: number) =>
		String.fromCharCode(...b.slice(from, to))
	if (text(0, 4) === 'GIF8') return 'image/gif'
	if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
	if (text(4, 8) === 'ftyp')
		return /^avi[fs]/.test(text(8, 12)) ? 'image/avif' : 'video/mp4'
	if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
		return 'video/webm'
	if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png'
	return undefined
}

/** The GIF's file as base64, with what kind of file it is. */
async function download(url: string): Promise<{ b64: string; mime: string }> {
	const r = await fetch(url)
	if (!r.ok) throw new Error(`Couldn't download the GIF (HTTP ${r.status})`)
	const blob = await r.blob()
	if (blob.size > 50 * 1024 * 1024) throw new Error('That GIF is too big')
	const dataUrl: string = await new Promise((ok, no) => {
		const reader = new FileReader()
		reader.onload = () => ok(String(reader.result))
		reader.onerror = () => no(new Error("Couldn't read the GIF"))
		reader.readAsDataURL(blob)
	})
	const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
	let mime =
		sniff(b64) ??
		String(blob.type || '')
			.split(';')[0]
			.trim()
			.toLowerCase()
	if (!/^(video|image)\//.test(mime)) {
		const ext = /\.(\w+)(?:\?|#|$)/.exec(url)?.[1]?.toLowerCase() ?? ''
		mime = MIME_BY_EXT[ext] ?? 'video/mp4'
	}
	return { b64, mime }
}

/** What to download: what the picker plays (MP4 for most), else the GIF itself. */
function sourceOf(gif: PickedGif): string | undefined {
	for (const raw of [gif.src, gif.gifSrc]) {
		if (typeof raw !== 'string' || !raw) continue
		const url = raw.startsWith('//') ? `https:${raw}` : raw
		if (/^https?:\/\//.test(url)) return url
	}
	return undefined
}

interface Job {
	url: string
	channelId: string
	/** Sends the small GIF's link where the GIF was picked. */
	send: (url: string) => void
	size: number
}

let jobCount = 0

function toast(text: string, critical = false) {
	try {
		;(ToastActionCreators as any).open('sticker-gifs', {
			text,
			variant: critical ? 'critical' : 'info',
		})
	} catch {}
}

function JobView({
	job,
	close,
	hidden = false,
}: {
	job: Job
	close: () => void
	/** Runs out of sight, with nothing on screen; an error shows a toast. */
	hidden?: boolean
}) {
	const { Text, Stack } = Design as any
	const WebView = findWebView()
	const [status, setStatus] = useState('Downloading the GIF…')
	const [error, setError] = useState<string | null>(null)
	const web = useRef<any>(null)
	const ready = useRef<(() => void) | undefined>(undefined)
	// Made once: useRef(new Promise(...)) would make a new one on every render, and a render before
	// the page is ready would leave the first one waiting forever.
	const readyP = useRef<Promise<void> | undefined>(undefined)
	if (!readyP.current)
		readyP.current = new Promise<void>(ok => (ready.current = ok))
	const id = useRef(`s${++jobCount}`).current
	const result = useRef<{ done?: any; parts: string[] }>({ parts: [] })
	const finished = useRef<((v: any) => void) | undefined>(undefined)
	const failed = useRef<((e: Error) => void) | undefined>(undefined)
	const alive = useRef(true)

	useEffect(() => {
		const run = async () => {
			if (!WebView) throw new Error("Discord's WebView wasn't found")
			const { b64, mime } = await download(job.url)
			if (!alive.current) return
			setStatus('Making it sticker size…')
			await readyP.current
			const send = (code: string) =>
				web.current?.injectJavaScript?.(`${code};true;`)
			const PART = 400000
			for (let i = 0; i < b64.length; i += PART)
				send(
					`window.__sg.put(${JSON.stringify(id)},${JSON.stringify(b64.slice(i, i + PART))})`,
				)
			const limit = uploadLimit(job.channelId) * 1000 * 1000 - 60000
			const done: any = await new Promise((ok, no) => {
				finished.current = ok
				failed.current = no
				send(
					`window.__sg.run(${JSON.stringify(id)},${JSON.stringify({
						mime,
						size: job.size,
						fps: FPS,
						maxSeconds: MAX_SECONDS,
						limit,
					})})`,
				)
			})
			if (!alive.current) return
			const fm = files()
			if (typeof fm?.writeFile !== 'function')
				throw new Error("Discord's file writer wasn't found")
			const name = `sticker_gif_${Date.now().toString(36)}.gif`
			const path = String(
				await fm.writeFile(
					'cache',
					name,
					result.current.parts.join(''),
					'base64',
				),
			).replace(/^file:\/\//, '')
			if (!alive.current) return
			setStatus('Uploading…')
			const chatId = await storageChat(settings().storageId, id =>
				storage?.set?.({ ...settings(), storageId: id }, true),
			)
			const url = await upload(chatId, { path, name, size: done.bytes })
			if (!alive.current) return
			close()
			pickerDiag.last = 'Sent at sticker size'
			job.send(url)
		}
		run().catch(e => {
			const message = e?.message ?? String(e)
			pickerDiag.last = `Not sent: ${message}`
			if (!alive.current) return
			if (hidden) {
				toast(`Sticker GIFs: the GIF wasn't sent (${message})`, true)
				close()
			} else setError(message)
		})
		return () => {
			alive.current = false
			try {
				web.current?.injectJavaScript?.(
					`window.__sg&&window.__sg.cancel(${JSON.stringify(id)});true;`,
				)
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
		if (m.type === 'progress') setStatus(`Making it sticker size… ${m.pct}%`)
		else if (m.type === 'error') failed.current?.(new Error(m.message))
		else if (m.type === 'done') {
			result.current = { done: m, parts: [] }
			if (!m.chunks) finished.current?.(m)
		} else if (m.type === 'chunk') {
			const r = result.current
			r.parts[m.index] = m.data
			if (r.done && r.parts.filter(Boolean).length === r.done.chunks)
				finished.current?.(r.done)
		}
	}

	const page = WebView ? (
		<WebView
			ref={web}
			source={{ html: PAGE_HTML, baseUrl: 'https://sticker-gifs.local/' }}
			originWhitelist={['*']}
			javaScriptEnabled
			mediaPlaybackRequiresUserAction={false}
			allowsInlineMediaPlayback
			style={{ flex: 1, backgroundColor: 'transparent' }}
			onMessage={onMessage}
		/>
	) : null

	if (hidden)
		return (
			<View
				pointerEvents="none"
				style={{
					position: 'absolute',
					top: 0,
					left: 0,
					width: job.size,
					height: job.size,
				}}
			>
				{page}
			</View>
		)

	return (
		<Stack spacing={12}>
			<View
				style={{
					width: job.size,
					height: job.size,
					maxWidth: '100%',
					alignSelf: 'center',
					borderRadius: 8,
					overflow: 'hidden',
				}}
			>
				{page}
			</View>
			<Text
				variant="text-md/medium"
				color={error ? 'text-feedback-critical' : 'text-default'}
			>
				{error ?? status}
			</Text>
		</Stack>
	)
}

/**
 * Jobs run out of sight: their pages sit in a host added to Discord's toast container
 * (modules/toast/native/AppToastContainer.tsx), which is always on screen, the way Floating
 * Browser adds its window. The host is nearly transparent (1%, not 0: Android skips drawing a
 * fully transparent view, which could pause the page) and doesn't take touches.
 */
interface HostJob {
	key: number
	job: Job
}
let hostJobs: HostJob[] = []
let hostMounted = false
const hostListeners = new Set<() => void>()
const emitHost = () => {
	for (const on of hostListeners)
		try {
			on()
		} catch {}
}

function Host() {
	const [, tick] = useState(0)
	useEffect(() => {
		hostMounted = true
		const on = () => tick(n => n + 1)
		hostListeners.add(on)
		on()
		return () => {
			hostListeners.delete(on)
			hostMounted = false
		}
	}, [])
	if (!hostJobs.length) return null
	return (
		<View
			pointerEvents="none"
			style={{
				position: 'absolute',
				top: 0,
				left: 0,
				width: 240,
				height: 240,
				opacity: 0.01,
			}}
		>
			{hostJobs.map(({ key, job }) => (
				<JobView
					key={key}
					job={job}
					hidden
					close={() => {
						hostJobs = hostJobs.filter(j => j.key !== key)
						emitHost()
					}}
				/>
			))}
		</View>
	)
}

function startHost(cleanup: (...fns: Array<() => unknown>) => unknown) {
	cleanup(
		getModuleByPath(
			'modules/toast/native/AppToastContainer.tsx',
			null,
			(mod: any) => {
				if (typeof mod?.default !== 'function') return
				cleanup(
					after(mod, 'default', (rendered: any) => (
						<>
							{rendered}
							<Host />
						</>
					)),
				)
			},
			'[Sticker GIFs]',
		),
		() => {
			hostJobs = []
			emitHost()
		},
	)
}

let hostKeys = 0

function startJob(job: Job) {
	hostJobs = [...hostJobs, { key: ++hostKeys, job }]
	if (hostMounted) return emitHost()
	// The toast container draws the host the next time it renders: a toast makes it render.
	toast('Making a sticker GIF…')
	setTimeout(() => {
		if (hostMounted) return emitHost()
		// Still not there: show the job in a window instead.
		const queued = hostJobs
		hostJobs = []
		for (const { job } of queued) openJobWindow(job)
	}, 1500)
}

function openJobWindow(job: Job) {
	const { AlertModal, AlertActionButton } = Design as any
	const key = `sticker-gifs-${Date.now()}`
	const close = () => (AlertActionCreators as any).dismissAlert(key)
	;(AlertActionCreators as any).openAlert(
		key,
		<AlertModal
			title="Sticker GIF"
			content={<JobView job={job} close={close} />}
			actions={
				<AlertActionButton text="Cancel" variant="secondary" onPress={close} />
			}
		/>,
	)
}

/** A GIF was picked in the chat box: take it if it can be made sticker size. */
function onPick(gif: PickedGif, box: ChatBox): boolean {
	const channelId = (Stores as any).SelectedChannelStore?.getChannelId?.()
	return takeGif(gif, channelId, url => box.sendLink(url))
}

/** A picked GIF is being sent to [channelId]: take it if it can be made sticker size. */
function takeGif(
	gif: PickedGif,
	channelId: string | undefined,
	send: (url: string) => void,
): boolean {
	const s = settings()
	if (!s.on) {
		pickerDiag.last = 'Sent as usual: the switch is off'
		return false
	}
	const url = sourceOf(gif)
	if (!url) {
		pickerDiag.last = "Sent as usual: the GIF picker didn't give the GIF's file"
		return false
	}
	if (!channelId) {
		pickerDiag.last = "Sent as usual: couldn't tell which chat is open"
		return false
	}
	pickerDiag.last = 'Making it small…'
	startJob({ url, channelId, send, size: s.size })
	return true
}

function SettingsPage() {
	const { Stack, Text, TableRow, TableRowGroup, TableSwitchRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	const set = (patch: Partial<Settings>) =>
		storage?.set?.({ ...s, ...patch }, true)
	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={24}>
				<Text variant="text-sm/medium" color="text-muted">
					GIFs you pick in the GIF picker are remade on your phone as small GIF
					files and sent at sticker size. Everyone sees them small, on every
					app, not only you. Each one is kept in a private chat with only you in
					it, and sent from there as a link.
				</Text>
				<TableRowGroup title="GIFs">
					<TableSwitchRow
						label="Send GIFs at sticker size"
						subLabel="Off: GIFs are sent as links, full size, as usual"
						value={s.on}
						onValueChange={(on: boolean) => set({ on })}
					/>
				</TableRowGroup>
				<TableRowGroup title="Size">
					{SIZES.map(([size, label, sub]) => (
						<TableRow
							key={size}
							label={label}
							subLabel={s.size === size ? `Selected · ${sub}` : sub}
							onPress={() => set({ size })}
						/>
					))}
				</TableRowGroup>
				<TableRowGroup title="Status">
					<TableRow label="GIF picker" subLabel={pickerDiag.status} />
					<TableRow label="Sending" subLabel={sendDiag.status} />
					<TableRow label="Last GIF picked" subLabel={pickerDiag.last} />
					<TableRow
						label={`Private ${STORAGE_NAME} chat`}
						subLabel={
							s.storageId
								? 'Made: your GIFs are uploaded there. Deleting them there breaks them where you sent them'
								: 'Made the first time you send a GIF: a group chat with only you in it'
						}
					/>
				</TableRowGroup>
				<Text variant="text-xs/medium" color="text-muted">
					GIFs longer than {MAX_SECONDS} seconds are cut there. The size is the
					longest side; GIFs are never made bigger than they are.
				</Text>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		const failed = (e: any) => {
			pickerDiag.last = `Sent as usual: error (${e?.message ?? e})`
			toast(`Sticker GIFs: sent as usual (${e?.message ?? e})`, true)
		}
		startHost(cleanup)
		startPicker(cleanup, onPick, failed)
		// In case the chat box wasn't caught: picked GIFs are caught again where they're sent.
		startSendHook(cleanup, takeGif, failed)
		cleanup(() => {
			storage = undefined
		})
	},
	SettingsComponent: SettingsPage,
})
