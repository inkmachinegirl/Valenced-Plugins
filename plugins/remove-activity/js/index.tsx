import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { onModuleFinishedImporting } from '@valenced/discord/utils/modules/metro/subscriptions'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { useEffect, useState } from 'react'
import { ScrollView } from 'react-native'

/**
 * Remove Activity: your profile's Recent activity, with PC's "Clear Game History" (and Watch /
 * Listening / Activity History) on each entry.
 *
 * The same requests Discord's web client makes (module 839785 there):
 *   GET    /content-inventory/users/@me/outbox                 your entries (body.entries)
 *   DELETE /content-inventory/users/@me/outbox/entries/id/{id}/history   clear one
 * sent through Discord's own HTTP module (logged in as you). Entry types (ContentInventoryEntryType):
 * 1 played game, 2 watched media, 3 top game, 4 top artist, 5 listened session.
 *
 * It also notes the Discord code behind the profile's activity cards as it loads (shown under
 * Diagnostics), to add a long-press on the profile later.
 */

const PLAYED_GAME = 1
const WATCHED_MEDIA = 2
const TOP_GAME = 3
const TOP_ARTIST = 4
const LISTENED_SESSION = 5

interface Entry {
	id: string
	content_type?: number
	extra?: any
	started_at?: string
	ended_at?: string
	updated_at?: string
}

function http(): any {
	const [mod] = lookupModule(withProps<any>('getAPIBaseURL', 'get', 'put', 'del'))
	return mod
}

async function fetchEntries(): Promise<Entry[]> {
	const h = http()
	if (!h) throw new Error("Couldn't find Discord's connection")
	const res = await h.get({ url: '/content-inventory/users/@me/outbox' })
	return (res?.body?.entries ?? []) as Entry[]
}

async function clearEntry(id: string) {
	const h = http()
	if (!h) throw new Error("Couldn't find Discord's connection")
	await h.del({ url: `/content-inventory/users/@me/outbox/entries/id/${id}/history`, oldFormErrors: true })
}

function errorText(e: any) {
	return e?.body?.message ?? e?.message ?? String(e)
}

/** "Clear Game History" and friends, as on PC. */
function clearLabel(type?: number) {
	if (type === PLAYED_GAME || type === TOP_GAME) return 'game history'
	if (type === WATCHED_MEDIA) return 'watch history'
	if (type === LISTENED_SESSION || type === TOP_ARTIST) return 'listening history'
	return 'activity history'
}

function kind(type?: number) {
	switch (type) {
		case PLAYED_GAME:
			return 'Played'
		case TOP_GAME:
			return 'Top game'
		case WATCHED_MEDIA:
			return 'Watched'
		case LISTENED_SESSION:
			return 'Listened'
		case TOP_ARTIST:
			return 'Top artist'
		default:
			return 'Activity'
	}
}

/** A readable title for an entry, from whatever its kind carries. */
function titleOf(e: Entry): string {
	const x = e.extra ?? {}
	const track = Array.isArray(x.entries) ? x.entries[0] : undefined
	const candidates = [
		x.game_name,
		x.media_title,
		x.application_name,
		x.artist?.name,
		track?.media?.title,
		track?.title,
		track?.media?.name,
	]
	const title = candidates.find(c => typeof c === 'string' && c.trim())
	const sub = x.media_subtitle ?? track?.media?.artists?.[0]?.name ?? track?.artist
	return `${title ?? 'Activity'}${typeof sub === 'string' && sub ? ` · ${sub}` : ''}`
}

function whenOf(e: Entry): string {
	const t = Date.parse(e.ended_at ?? e.updated_at ?? e.started_at ?? '')
	return Number.isFinite(t) ? new Date(t).toLocaleDateString() : ''
}

// ---- diagnostics: the profile's activity card code, for a long-press later ----

const ABOUT = /content_?inventory|recent_?activit|user_profile[^.]*activit|activit[^/]*(card|row|item|entry|tab|section|feed|list)[^/]*\.tsx$/i
const seen = new Map<string, string>()
function note(path: string) {
	if (seen.has(path) || !ABOUT.test(path)) return
	try {
		const mod = lookupModuleWithImportedPath<any>(path)?.[0]
		const keys = mod && typeof mod === 'object' ? Object.keys(mod).slice(0, 20) : []
		seen.set(path, keys.map(k => (typeof mod[k] === 'function' ? `${k}()` : k)).join(', '))
	} catch {
		seen.set(path, '')
	}
}

function SettingsPage() {
	const { Stack, Text, Button, TableRowGroup, TableRow } = Design as any
	const [entries, setEntries] = useState<Entry[] | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [armed, setArmed] = useState<string | null>(null) // first tap of a two-tap confirm
	const [busy, setBusy] = useState<string | null>(null)
	const [showDiag, setShowDiag] = useState(false)

	const load = () => {
		setError(null)
		setEntries(null)
		fetchEntries().then(setEntries, e => setError(errorText(e)))
	}
	useEffect(load, [])
	useEffect(() => {
		if (!armed) return
		const t = setTimeout(() => setArmed(null), 3000)
		return () => clearTimeout(t)
	}, [armed])

	const clear = async (ids: string[], key: string) => {
		if (armed !== key) return setArmed(key)
		setArmed(null)
		setBusy(key)
		const done = new Set<string>()
		let failure: string | null = null
		for (const id of ids) {
			try {
				await clearEntry(id)
				done.add(id)
			} catch (e) {
				failure ??= errorText(e)
			}
		}
		setBusy(null)
		setEntries(prev => (prev ?? []).filter(e => !done.has(e.id)))
		setError(failure ? `${done.size ? `Cleared ${done.size}; ` : ''}${failure}` : null)
	}

	const me = (Stores as any).UserStore?.getCurrentUser?.()
	const diag = [...seen.entries()].map(([p, d]) => `${p}${d ? `: ${d}` : ''}`)

	return (
		<ScrollView contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-sm/medium" color="text-muted">
					Your profile's Recent activity{me?.username ? ` (@${me.username})` : ''}. Clear removes that entry's
					history from your profile, like Clear Game History on PC. It can't be undone.
				</Text>
				<Stack direction="horizontal" spacing={8}>
					<Button text="Refresh" variant="secondary" size="sm" onPress={load} />
					{entries?.length ? (
						<Button
							text={armed === 'all' ? `Tap again to clear all ${entries.length}` : 'Clear all'}
							variant="destructive"
							size="sm"
							loading={busy === 'all'}
							onPress={() => clear(entries.map(e => e.id), 'all')}
						/>
					) : null}
				</Stack>
				{error ? (
					<Text variant="text-sm/medium" color="text-danger">
						{error}
					</Text>
				) : null}
				<TableRowGroup title={entries ? `Recent activity (${entries.length})` : 'Recent activity'}>
					{entries === null && !error ? <TableRow label="Loading…" /> : null}
					{entries?.length === 0 ? <TableRow label="Nothing in your recent activity" /> : null}
					{(entries ?? []).map(e => (
						<TableRow
							key={e.id}
							label={titleOf(e)}
							subLabel={[kind(e.content_type), whenOf(e), `clears ${clearLabel(e.content_type)}`].filter(Boolean).join(' · ')}
							trailing={
								<Button
									text={armed === e.id ? 'Tap to confirm' : 'Clear'}
									variant={armed === e.id ? 'destructive' : 'secondary'}
									size="sm"
									loading={busy === e.id}
									onPress={() => clear([e.id], e.id)}
								/>
							}
						/>
					))}
				</TableRowGroup>
				{entries?.length ? (
					<Text variant="text-xs/medium" color="text-muted">
						Reopen your profile to see cleared entries gone.
					</Text>
				) : null}

				<TableRowGroup title="Diagnostics">
					<TableRow
						label={showDiag ? 'Hide' : `Profile activity code seen (${diag.length})`}
						subLabel="For adding long-press on the profile itself: open your profile's Activity tab, then copy this."
						onPress={() => setShowDiag(v => !v)}
					/>
					{showDiag ? (
						<TableRow
							label="Copy list"
							subLabel={diag.join('\n') || "Nothing yet: open your profile's Activity tab."}
							onPress={() => void Clipboard.setString(diag.join('\n') || 'nothing found')}
						/>
					) : null}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin({
	start({ cleanup }) {
		cleanup(
			onModuleFinishedImporting((_id: unknown, path: string) => {
				try {
					note(path)
				} catch {}
			}),
			() => seen.clear(),
		)
	},
	SettingsComponent: SettingsPage,
})
