import {
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { useRef, useState } from 'react'
import { ScrollView } from 'react-native'
import {
	canDelete,
	deleteAll,
	myId,
	stopDeleting,
	watchActions,
} from './remove'
import { currentGuildId, guildName, searchGuild } from './search'
import type { Target } from './remove'

const toast = (text: string) => {
	try {
		;(ToastActionCreators as any).open('search-delete', { text } as never)
	} catch {}
}

type Phase = 'idle' | 'searching' | 'results' | 'deleting' | 'done'

function SettingsComponent({ api }: { api: any }) {
	const { Stack, Text, Button, TextInput, TableRowGroup, TableSwitchRow } =
		Design as any

	const s = { word: '', onlyMine: true, ...(api.jsonStorage.use?.() ?? {}) }
	const setStored = (patch: any) =>
		api.jsonStorage.set({ ...s, ...patch }, true)

	const [word, setWord] = useState<string>(s.word ?? '')
	const [phase, setPhase] = useState<Phase>('idle')
	const [progress, setProgress] = useState('')
	const [status, setStatus] = useState('')
	const [found, setFound] = useState<Target[]>([])
	const stopRef = useRef(false)

	const gid = currentGuildId()
	const gname = guildName(gid)
	const onlyMine = s.onlyMine !== false
	const busy = phase === 'searching' || phase === 'deleting'

	const runSearch = async () => {
		const term = word.trim()
		if (!term) {
			toast('Type a word or phrase first')
			return
		}
		if (!gid) {
			setStatus(
				'Open a channel in the server first — search runs in the server you have open.',
			)
			return
		}
		setStored({ word: term })
		setFound([])
		setStatus('')
		setProgress('Searching…')
		setPhase('searching')
		stopRef.current = false
		try {
			const res = await searchGuild(
				{
					guildId: gid,
					content: term,
					authorId: onlyMine ? myId() : undefined,
				},
				p =>
					setProgress(
						`Searching… found ${p.found}${p.total != null ? ` of ~${p.total}` : ''}`,
					),
				() => stopRef.current,
			)
			const deletable = res.filter(canDelete)
			setFound(deletable)
			setPhase('results')
			setStatus(
				res.length === deletable.length
					? `Found ${deletable.length} message${deletable.length === 1 ? '' : 's'} containing “${term}”.`
					: `Found ${res.length}; ${deletable.length} you can delete (${res.length - deletable.length} aren’t yours and you can’t delete them here).`,
			)
		} catch (e: any) {
			setPhase('idle')
			setStatus(e?.message ?? String(e))
		}
	}

	const runDelete = async () => {
		setPhase('deleting')
		setProgress('Starting…')
		const res = await deleteAll(found, (done, total) =>
			setProgress(`Deleting ${done} of ${total}…`),
		)
		setFound(res.failed.concat(res.skipped))
		setPhase('done')
		setStatus(
			[
				`Deleted ${res.deleted.length}.`,
				res.failed.length ? `${res.failed.length} failed.` : '',
				res.skipped.length ? `${res.skipped.length} left (stopped).` : '',
			]
				.filter(Boolean)
				.join(' '),
		)
	}

	const confirmDelete = () => {
		if (!found.length) return
		const { AlertModal, AlertActionButton } = Design as any
		const key = `search-delete-${Date.now()}`
		const close = () => (AlertActionCreators as any).dismissAlert(key)
		const minutes = Math.ceil((found.length * 4) / 60)
		const how = minutes > 1 ? `about ${minutes} minutes` : 'a minute or less'
		;(AlertActionCreators as any).openAlert(
			key,
			<AlertModal
				title={`Delete ${found.length} message${found.length === 1 ? '' : 's'}?`}
				content={`This permanently deletes ${onlyMine ? 'your' : 'these'} messages containing “${word.trim()}” in ${gname ?? 'this server'}. It cannot be undone, and takes ${how} (3–5s each so it won’t hit rate limits).`}
				actions={
					<>
						<AlertActionButton
							text={`Delete ${found.length}`}
							variant="destructive"
							onPress={() => {
								close()
								void runDelete()
							}}
						/>
						<AlertActionButton
							text="Cancel"
							variant="secondary"
							onPress={close}
						/>
					</>
				}
			/>,
		)
	}

	const stop = () => {
		stopRef.current = true
		stopDeleting()
	}

	const preview = found.slice(0, 12)

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
			<Stack spacing={16}>
				<Text variant="text-md/semibold">Search & Delete</Text>
				<Text variant="text-sm/normal" color="text-muted">
					Finds your own messages in the server you have open that contain a
					word or phrase, then deletes them all at once — no jumping to each
					one. It searches, shows you how many it found, and only deletes after
					you confirm. Deleting is permanent and can’t be undone.
				</Text>

				<Text variant="text-sm/medium">
					Server:{' '}
					<Text variant="text-sm/semibold">
						{gname ?? (gid ? gid : 'none — open a server channel first')}
					</Text>
				</Text>

				{TextInput ? (
					<TextInput
						placeholder="Word or phrase (e.g. book)"
						value={word}
						onChange={setWord}
						returnKeyType="search"
						isClearable
						editable={!busy}
					/>
				) : null}

				<TableRowGroup title="Scope">
					<TableSwitchRow
						label="Only my messages"
						subLabel="On: delete just your own. Off: also delete others’ messages in channels where you have Manage Messages (ignored elsewhere)."
						value={onlyMine}
						onValueChange={(v: boolean) => setStored({ onlyMine: v })}
						disabled={busy}
					/>
				</TableRowGroup>

				<Button
					text={phase === 'searching' ? 'Searching…' : 'Search'}
					variant="primary"
					onPress={runSearch}
					disabled={busy || !word.trim()}
				/>

				{busy ? (
					<>
						<Text variant="text-sm/medium" color="text-muted">
							{progress}
						</Text>
						<Button text="Stop" variant="secondary" onPress={stop} />
					</>
				) : null}

				{status ? <Text variant="text-sm/semibold">{status}</Text> : null}

				{phase === 'results' && found.length ? (
					<Button
						text={`Delete all (${found.length})`}
						variant="destructive"
						onPress={confirmDelete}
					/>
				) : null}

				{preview.length ? (
					<>
						<Text variant="text-sm/semibold">
							Preview ({preview.length} of {found.length})
						</Text>
						{preview.map(m => (
							<Text
								key={m.messageId}
								variant="text-xs/normal"
								color="text-muted"
								numberOfLines={2}
							>
								• {m.content?.trim() || '(no text)'}
							</Text>
						))}
					</>
				) : null}
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: { word: string; onlyMine: boolean } }>({
	jsonStorage: { load: true, default: { word: '', onlyMine: true } },
	start({ cleanup }) {
		try {
			cleanup(watchActions())
		} catch {}
	},
	SettingsComponent,
})
