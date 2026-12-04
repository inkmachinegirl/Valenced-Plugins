/// <reference types="@valenced/types/hidden" />
import {
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { exists, readFile, writeFile } from '@valenced/modules/native/fs'
import {
	disablePluginInActiveSlot,
	enablePluginInActiveSlot,
	getInternalPluginMeta,
	isPluginEnabledInActiveSlot,
	isPluginInternal,
	pList,
} from '@valenced/plugins/_'
import * as repositories from '@valenced/plugins/_/repositories'
import { pluginStorageDirFor } from '@valenced/plugins/constants'
import { useState } from 'react'
import { ScrollView, TurboModuleRegistry } from 'react-native'
import * as cloud from './cloud'

/**
 * Plugin Exporter: back up your plugins and restore them, from this plugin's settings.
 *
 * A backup is one JSON file:
 * - your repositories (Valenced's own internal ones left out);
 * - every plugin you installed (built-in Valenced plugins left out): id, name, version, the repo
 *   and channel it came from, whether it's on, and its settings file (storage.json in its storage
 *   folder, pluginStorageDirFor(id)).
 *
 * Restoring adds missing repos, installs missing plugins from their repos (planInstall +
 * installFromRepo, as Valenced's own installer does), writes each plugin's settings back and turns
 * each one on or off as it was. Settings are read by plugins when they start, so reload after.
 *
 * The same backup can live in the cloud instead (cloud.ts): Authorize with Discord once, then Back
 * up to cloud / Restore from cloud, optionally backed up by itself once a day.
 */

const OWN_ID = 'dev.ketsuyumi.plugin-exporter'

interface Settings {
	/** The cloud sign-in (kept out of backups). */
	cloud?: cloud.CloudSignIn
	/** Back up to the cloud by itself, at most once a day. */
	auto: boolean
	/** When the cloud last got a backup from this phone. */
	lastUpload?: number
	/** What the last automatic backup did. */
	autoStatus?: string
}
const DEFAULTS: Settings = { auto: true }
let storage: any
const settings = (): Settings => ({ ...DEFAULTS, ...(storage?.cache ?? {}) })
const saveSettings = (patch: Partial<Settings>) =>
	storage?.set?.({ ...settings(), ...patch }, true)

interface Backup {
	format: 'plugin-exporter'
	version: 1
	createdAt: string
	repos: string[]
	plugins: {
		id: string
		name: string
		version: string
		enabled: boolean
		repo: string | null
		channel?: string
		settings?: unknown
	}[]
}

const native = (name: string): any => {
	try {
		return (TurboModuleRegistry as any).get(name)
	} catch {
		return undefined
	}
}

function toast(text: string) {
	try {
		;(ToastActionCreators as any).open('plugin-exporter', { text })
	} catch {}
}

const storagePath = (id: string) => `${pluginStorageDirFor(id)}/storage.json`

async function readSettings(id: string): Promise<unknown> {
	try {
		const path = storagePath(id)
		if (!(await exists(path))) return undefined
		return JSON.parse(await readFile(path))
	} catch {
		return undefined
	}
}

/**
 * Plugins and repos are managed through Valenced's hidden API (valenced.hidden), which production
 * builds only give plugins with Developer Mode on (valenced.app/docs, Hidden API).
 */
function needDeveloperMode() {
	if (!(globalThis as any).valenced?.hidden?.plugins)
		throw new Error(
			"Valenced's Developer Mode is off on this phone. Turn it on in Settings › Valenced › Developer Mode, then try again",
		)
}

export async function makeBackup(): Promise<Backup> {
	needDeveloperMode()
	const plugins: Backup['plugins'] = []
	for (const p of pList.values() as Iterable<any>) {
		const meta = getInternalPluginMeta(p)
		if (isPluginInternal(meta)) continue
		const id = p.manifest.id
		plugins.push({
			id,
			name: p.manifest.name,
			version: p.manifest.version,
			enabled: isPluginEnabledInActiveSlot(p),
			repo: meta.source?.repo ?? null,
			channel: meta.source?.channel,
			// Its own settings hold the cloud sign-in: never put that in a backup.
			settings: id === OWN_ID ? undefined : await readSettings(id),
		})
	}
	plugins.sort((a, b) => a.name.localeCompare(b.name))
	let repos: string[] = []
	try {
		repos = (await repositories.listRepos())
			.filter(r => !r.internal)
			.map(r => r.url)
	} catch {}
	return {
		format: 'plugin-exporter',
		version: 1,
		createdAt: new Date().toISOString(),
		repos,
		plugins,
	}
}

const isCancel = (e: any) => /cancel/i.test(String(e?.code ?? e?.message ?? e))
const msg = (e: any) => String(e?.message ?? e)

async function saveFile(text: string, name: string): Promise<string> {
	const files = native('NativeFileModule')
	if (typeof files?.writeFile !== 'function')
		throw new Error("couldn't reach Discord's file writer")
	const path = String(await files.writeFile('cache', name, text, 'utf8'))
	const uri = `file://${encodeURI(path.replace(/^file:\/*/, '/'))}`
	let screenError: string | undefined
	// 1. Android's Save screen (you pick the folder).
	const picker = native('RNDocumentPicker')
	if (typeof picker?.saveDocument === 'function') {
		try {
			const picked = await picker.saveDocument({
				sourceUris: [uri],
				fileName: name,
				mimeType: 'application/json',
				copy: true,
			})
			const written = await picker.writeDocuments?.(picked)
			const err = (Array.isArray(written) ? written : []).find(
				(r: any) => r?.error,
			)?.error
			if (err) throw new Error(String(err))
			return `Saved ${name}`
		} catch (e: any) {
			if (isCancel(e)) throw new Error('cancelled')
			screenError = msg(e)
		}
	}
	// 2. Straight to Downloads, the way Discord saves media.
	const media = native('NativeMediaManagerModule')
	if (typeof media?.downloadMediaAssetWithContentType === 'function') {
		try {
			await media.downloadMediaAssetWithContentType(uri, 0, 'application/json')
			return `Saved ${name} to Downloads`
		} catch (e: any) {
			throw new Error(
				`Save screen: ${screenError ?? 'unavailable'}; Downloads: ${msg(e)}`,
			)
		}
	}
	throw new Error(
		`Save screen: ${screenError ?? 'unavailable'}. Use Copy instead`,
	)
}

/** Reads a picked file (a content:// address), trying each way a phone supports. */
async function readPicked(picker: any, files: any, item: any): Promise<string> {
	const tried: string[] = []
	const readPath = async (path: string) => {
		const plain = decodeURI(String(path).replace(/^file:\/\//, ''))
		try {
			return await readFile(plain)
		} catch {
			return String(await files.readFile(plain, 'utf8'))
		}
	}
	// 1. A local copy the picker makes (new picker: keepLocalCopy; old: fileCopyUri).
	if (item.fileCopyUri) {
		try {
			return await readPath(item.fileCopyUri)
		} catch (e: any) {
			tried.push(`copy: ${msg(e)}`)
		}
	}
	if (typeof picker?.keepLocalCopy === 'function') {
		try {
			const res = await picker.keepLocalCopy({
				files: [{ uri: item.uri, fileName: item.name ?? 'backup.json' }],
				destination: 'cachesDirectory',
			})
			const local = (Array.isArray(res) ? res[0] : res)?.localUri
			if (local) return await readPath(local)
			tried.push('copy: no local file')
		} catch (e: any) {
			tried.push(`copy: ${msg(e)}`)
		}
	}
	// 2. React Native's fetch reads content:// addresses through its blob module.
	try {
		const res = await fetch(item.uri)
		const text = await res.text()
		if (text) return text
		tried.push('fetch: empty')
	} catch (e: any) {
		tried.push(`fetch: ${msg(e)}`)
	}
	// 3. Discord's asset reader.
	try {
		return String(await files.readAsset(item.uri, 'utf8'))
	} catch (e: any) {
		tried.push(`asset: ${msg(e)}`)
	}
	throw new Error(`reading the file (${tried.join('; ')})`)
}

async function pickFile(): Promise<string> {
	const picker = native('RNDocumentPicker')
	const files = native('NativeFileModule')
	if (
		typeof picker?.pick !== 'function' ||
		typeof files?.readAsset !== 'function'
	)
		throw new Error(
			"the file picker isn't available; use Restore from clipboard instead",
		)
	let picked: any
	let lastError: unknown
	// Simplest options last: some phones' pickers fail on the fuller ones.
	for (const options of [
		{
			mode: 'open',
			type: ['*/*'],
			allowMultiSelection: false,
			requestLongTermAccess: false,
		},
		{ type: ['*/*'] },
		{ type: ['application/json', 'text/plain', 'application/octet-stream'] },
	]) {
		try {
			picked = await picker.pick(options)
			break
		} catch (e: any) {
			if (isCancel(e)) throw new Error('cancelled')
			lastError = e
		}
	}
	if (!picked) throw new Error(`file picker: ${msg(lastError)}`)
	const item = Array.isArray(picked) ? picked[0] : picked
	if (!item?.uri) throw new Error('no file picked')
	return readPicked(picker, files, item)
}

/**
 * Android drops clipboard text that is too big (about 1 MB per transfer) without an error, so the
 * copy is read back to check it really landed.
 */
async function copy(text: string, what: string) {
	const kb = Math.round(text.length / 1024)
	Clipboard.setString(text)
	let back = ''
	try {
		back = String((await Clipboard.getString()) ?? '')
	} catch {}
	if (back.length === text.length) return toast(`${what} copied (${kb} KB)`)
	throw new Error(
		`${what} is ${kb} KB, too big for Android's clipboard. Use Save backup file, or Copy plugin list only`,
	)
}

/** The backup in the text, even with something before or after it (a note's title or date). */
function parse(text: string): Backup {
	const start = text.indexOf('{')
	const end = text.lastIndexOf('}')
	if (start < 0 || end < start)
		throw new Error(
			`that isn't a Plugin Exporter backup (it starts with "${text.trim().slice(0, 30)}")`,
		)
	let b: any
	try {
		b = JSON.parse(text.slice(start, end + 1))
	} catch (e: any) {
		throw new Error(
			`the backup is cut off or changed (${e?.message ?? e}). Copy or save it again`,
		)
	}
	if (b?.format !== 'plugin-exporter' || !Array.isArray(b?.plugins))
		throw new Error("that isn't a Plugin Exporter backup")
	return b
}

export async function restore(b: Backup, log: (line: string) => void) {
	needDeveloperMode()
	const api: any = repositories
	// 1. Repositories.
	try {
		const current = await api.listRepos()
		const have = new Set(current.map((r: any) => r.url))
		const missing = b.repos.filter(u => !have.has(u))
		if (missing.length) {
			await api.setRepos([
				...current
					.filter((r: any) => !r.internal)
					.map((r: any) => ({ url: r.url, enabled: r.enabled })),
				...missing.map(url => ({ url, enabled: true })),
			])
			log(`Added ${missing.length} repo${missing.length === 1 ? '' : 's'}`)
		}
		for (const url of b.repos) await api.refreshRepo(url).catch(() => {})
	} catch (e: any) {
		log(`Repos: ${e?.message ?? e}`)
	}
	// 2. Missing plugins.
	let installed = 0
	for (const p of b.plugins) {
		if (pList.has(p.id)) continue
		if (!p.repo) {
			log(`${p.name}: was sideloaded, install its zip by hand`)
			continue
		}
		try {
			const plan = await api.planInstall(p.id, {
				targets: { [p.id]: { repo: p.repo, channel: p.channel } },
			})
			await api.installFromRepo(plan)
			installed++
		} catch (e: any) {
			log(`${p.name}: couldn't install (${e?.message ?? e})`)
		}
	}
	if (installed)
		log(`Installed ${installed} plugin${installed === 1 ? '' : 's'}`)
	// 3. Settings.
	let restored = 0
	for (const p of b.plugins) {
		if (p.settings === undefined || p.id === OWN_ID) continue
		try {
			await writeFile(storagePath(p.id), JSON.stringify(p.settings))
			restored++
		} catch (e: any) {
			log(`${p.name}: settings not restored (${e?.message ?? e})`)
		}
	}
	if (restored)
		log(`Restored settings of ${restored} plugin${restored === 1 ? '' : 's'}`)
	// 4. On / off.
	let switched = 0
	for (const p of b.plugins) {
		const plugin = pList.get(p.id)
		if (!plugin || p.id === OWN_ID) continue
		try {
			if (isPluginEnabledInActiveSlot(plugin) === p.enabled) continue
			if (p.enabled) await enablePluginInActiveSlot(plugin, true)
			else await disablePluginInActiveSlot(plugin)
			switched++
		} catch {}
	}
	if (switched)
		log(`Turned ${switched} plugin${switched === 1 ? '' : 's'} on or off`)
	log(
		installed
			? 'Done. Reload Discord, then run this restore once more so the newly installed plugins get switched on or off too.'
			: 'Done. Reload Discord so every plugin picks up its settings.',
	)
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function ago(ms: number): string {
	const min = Math.round((Date.now() - ms) / 60_000)
	if (min < 1) return 'just now'
	if (min < 60) return `${plural(min, 'minute')} ago`
	const h = Math.round(min / 60)
	if (h < 24) return `${plural(h, 'hour')} ago`
	return `${plural(Math.round(h / 24), 'day')} ago`
}

/** Runs [fn] with the cloud sign-in; forgets the sign-in if the server no longer knows it. */
async function withSignIn<T>(fn: (token: string) => Promise<T>): Promise<T> {
	const signIn = settings().cloud
	if (!signIn) throw new Error('Authorize with Discord first')
	try {
		return await fn(signIn.token)
	} catch (e) {
		if (cloud.signedOut(e)) {
			await saveSettings({ cloud: undefined })
			throw new Error('signed out of the cloud: Authorize with Discord again')
		}
		throw e
	}
}

/** Backs up to the cloud; returns what was sent. */
async function uploadNow(): Promise<string> {
	const b = await makeBackup()
	const text = JSON.stringify(b)
	const at = await withSignIn(token => cloud.upload(token, text))
	await saveSettings({ lastUpload: at })
	return `${plural(b.plugins.length, 'plugin')}, ${plural(b.repos.length, 'repo')} (${Math.max(1, Math.round(text.length / 1024))} KB)`
}

/** Once a day, if switched on: a fresh backup goes to the cloud by itself. */
async function autoBackup() {
	const s = settings()
	if (!cloud.CLOUD_URL || !s.auto || !s.cloud) return
	if (s.lastUpload && Date.now() - s.lastUpload < 20 * 3600_000) return
	if (!(globalThis as any).valenced?.hidden?.plugins) {
		await saveSettings({
			autoStatus: "Skipped: Valenced's Developer Mode is off",
		})
		return
	}
	try {
		const what = await uploadNow()
		await saveSettings({ autoStatus: `Backed up by itself: ${what}` })
	} catch (e: any) {
		await saveSettings({ autoStatus: `Couldn't back up by itself: ${msg(e)}` })
	}
}

function confirm(
	title: string,
	content: string,
	action: string,
	onPress: () => unknown,
	destructive = false,
	onCancel?: () => unknown,
) {
	const { AlertModal, AlertActionButton, Stack } = Design as any
	;(AlertActionCreators as any).openAlert(
		'plugin-exporter-confirm',
		<AlertModal
			title={title}
			content={content}
			actions={
				<Stack>
					<AlertActionButton
						text={action}
						variant={destructive ? 'destructive' : 'primary'}
						onPress={onPress}
					/>
					<AlertActionButton
						text="Cancel"
						variant="secondary"
						onPress={onCancel}
					/>
				</Stack>
			}
		/>,
	)
}

/** Asked only when Discord's own Authorize screen can't be opened. */
function askInstead(): Promise<boolean> {
	return new Promise(resolve => {
		// Closing the alert without a button press counts as Cancel after a while.
		const timer = setTimeout(() => resolve(false), 120_000)
		const answer = (yes: boolean) => () => {
			clearTimeout(timer)
			resolve(yes)
		}
		confirm(
			"Authorize Satou's Cloud Backup?",
			"It sees your Discord username and ID, nothing else (it can't read your messages or act as you). Your backup, with your plugins' settings, is kept on Satou's server.",
			'Authorize',
			answer(true),
			false,
			answer(false),
		)
	})
}

function CloudRows({
	busy,
	run,
	restoreFrom,
}: {
	busy: boolean
	run: (fn: () => Promise<void>) => () => Promise<void>
	restoreFrom: (text: string) => Promise<void>
}) {
	const { TableRow, TableRowGroup, TableSwitchRow } = Design as any
	const s: Settings = { ...DEFAULTS, ...(storage?.use?.() ?? {}) }
	if (!cloud.CLOUD_URL)
		return (
			<TableRowGroup title="Cloud">
				<TableRow
					label="Cloud backup isn't set up yet"
					subLabel="Use a file or the clipboard below for now"
				/>
			</TableRowGroup>
		)
	if (!s.cloud)
		return (
			<TableRowGroup title="Cloud">
				<TableRow
					label="Authorize with Discord"
					subLabel="Keep your backup online, tied to your Discord account: no file needed. On a new phone, authorize again and restore. Your backup, with your plugins' settings, is kept on Satou's server."
					disabled={busy}
					onPress={run(async () => {
						const signIn = await cloud.signIn(askInstead)
						await saveSettings({ cloud: signIn })
						toast(`Signed in as ${signIn.user.username}`)
					})}
				/>
			</TableRowGroup>
		)
	const token = s.cloud.token
	return (
		<TableRowGroup title={`Cloud: ${s.cloud.user.username}`}>
			<TableRow
				label="Back up to cloud"
				subLabel={
					s.lastUpload
						? `Last backup from this phone: ${ago(s.lastUpload)}`
						: 'Not backed up from this phone yet'
				}
				disabled={busy}
				onPress={run(async () => toast(`Backed up: ${await uploadNow()}`))}
			/>
			<TableRow
				label="Restore from cloud"
				subLabel="Adds missing repos and plugins and puts settings back"
				disabled={busy}
				onPress={run(async () => {
					const got = await withSignIn(cloud.download)
					if (!got)
						throw new Error(
							'no backup in the cloud yet: Back up to cloud first',
						)
					await restoreFrom(got.text)
				})}
			/>
			<TableSwitchRow
				label="Back up by itself every day"
				subLabel={
					s.autoStatus ?? 'A little after Discord starts, at most once a day'
				}
				value={s.auto}
				onValueChange={(auto: boolean) => saveSettings({ auto })}
			/>
			<TableRow
				label="Sign out"
				subLabel="Your backup stays in the cloud"
				disabled={busy}
				onPress={run(async () => {
					await cloud.signOut(token)
					await saveSettings({
						cloud: undefined,
						lastUpload: undefined,
						autoStatus: undefined,
					})
					toast('Signed out')
				})}
			/>
			<TableRow
				label="Delete my cloud backup"
				disabled={busy}
				onPress={() =>
					confirm(
						'Delete your cloud backup?',
						"It's removed from the server for good. Backups you saved as files aren't touched.",
						'Delete',
						run(async () => {
							await withSignIn(cloud.remove)
							await saveSettings({ lastUpload: undefined })
							toast('Cloud backup deleted')
						}),
						true,
					)
				}
			/>
		</TableRowGroup>
	)
}

function SettingsPage() {
	const { Stack, Text, TableRowGroup, TableRow } = Design as any
	const [busy, setBusy] = useState(false)
	const [lines, setLines] = useState<string[]>([])
	const [summary, setSummary] = useState<string>()
	const log = (line: string) => setLines(l => [...l, line])
	const run = (fn: () => Promise<void>) => async () => {
		if (busy) return
		setBusy(true)
		try {
			await fn()
		} catch (e: any) {
			const m = e?.message ?? String(e)
			if (m !== 'cancelled') {
				toast(`Failed: ${m}`)
				log(`Failed: ${m}`)
			}
		} finally {
			setBusy(false)
		}
	}
	const name = () =>
		`valenced-plugins-${new Date().toISOString().slice(0, 10)}.json`
	const restoreFrom = (text: string): Promise<void> => {
		const b = parse(text)
		setLines([
			`Backup from ${b.createdAt.slice(0, 10)}: ${b.plugins.length} plugins, ${b.repos.length} repos`,
		])
		return restore(b, log)
	}
	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 80 }}>
			<Stack spacing={16}>
				<Text variant="text-md/normal">
					Back up every plugin you installed, with its repo, version, on/off
					state and settings, to the cloud or a file. Restore it on any phone:
					missing repos and plugins are added, settings put back.
				</Text>
				<CloudRows busy={busy} run={run} restoreFrom={restoreFrom} />
				<TableRowGroup title="Back up">
					<TableRow
						label="Save backup file"
						subLabel="Pick where to save it (Downloads, Drive…)"
						disabled={busy}
						onPress={run(async () => {
							const b = await makeBackup()
							setSummary(`${b.plugins.length} plugins, ${b.repos.length} repos`)
							toast(await saveFile(JSON.stringify(b, null, 2), name()))
						})}
					/>
					<TableRow
						label="Copy backup"
						subLabel="Plugins, repos and settings, to paste somewhere safe (a note, a DM to yourself)"
						disabled={busy}
						onPress={run(async () => {
							const b = await makeBackup()
							setSummary(`${b.plugins.length} plugins, ${b.repos.length} repos`)
							await copy(JSON.stringify(b), 'Backup')
						})}
					/>
					<TableRow
						label="Copy plugin list only"
						subLabel="Without settings: much smaller, fits the clipboard when the full backup doesn't"
						disabled={busy}
						onPress={run(async () => {
							const b = await makeBackup()
							for (const p of b.plugins) delete p.settings
							setSummary(
								`${b.plugins.length} plugins, ${b.repos.length} repos (no settings)`,
							)
							await copy(JSON.stringify(b), 'Plugin list')
						})}
					/>
				</TableRowGroup>
				{summary ? (
					<Text variant="text-sm/medium" color="text-muted">
						Last backup: {summary}
					</Text>
				) : null}
				<TableRowGroup title="Restore">
					<TableRow
						label="Restore from file"
						disabled={busy}
						onPress={run(async () => restoreFrom(await pickFile()))}
					/>
					<TableRow
						label="Restore from clipboard"
						subLabel="After copying a backup"
						disabled={busy}
						onPress={run(async () => restoreFrom(await Clipboard.getString()))}
					/>
				</TableRowGroup>
				{lines.length ? (
					<TableRowGroup title="Log">
						{lines.map((l, i) => (
							<TableRow key={i} label={l} />
						))}
					</TableRowGroup>
				) : null}
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DEFAULTS },
	start({ cleanup, jsonStorage }) {
		storage = jsonStorage
		// Wait until Discord has settled, then check now and then while it stays open.
		const first = setTimeout(() => void autoBackup(), 90_000)
		const every = setInterval(() => void autoBackup(), 6 * 3600_000)
		cleanup(() => {
			clearTimeout(first)
			clearInterval(every)
			storage = undefined
		})
	},
	SettingsComponent: SettingsPage,
})
