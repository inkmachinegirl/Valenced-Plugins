import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { useMemo, useState } from 'react'
import { Image, Pressable, View } from 'react-native'

const S = () => Stores as any

interface Person {
	id: string
	name: string
	avatar?: string
	search: string
}

/** Everyone you have a DM with, most recent first. */
function people(): Person[] {
	try {
		const ids: string[] =
			S().PrivateChannelSortStore?.getPrivateChannelIds?.() ??
			Object.keys(S().ChannelStore?.getMutablePrivateChannels?.() ?? {})
		const out = new Map<string, Person>()
		for (const channelId of ids) {
			const c = S().ChannelStore?.getChannel?.(channelId)
			if (c?.type !== 1) continue
			const id = c.getRecipientId?.() ?? c.recipients?.[0]
			const u = S().UserStore?.getUser?.(id)
			if (!u || u.bot || out.has(id)) continue
			const name =
				S().RelationshipStore?.getNickname?.(id) || u.globalName || u.username
			out.set(id, {
				id,
				name,
				avatar: u.getAvatarURL?.(undefined, 64, false),
				search: `${name} ${u.username} ${id}`.toLowerCase(),
			})
		}
		return [...out.values()]
	} catch {
		return []
	}
}

/** Rows drawn at once; searching reaches the rest. */
const PICKER_MAX = 40

export function PeoplePicker({
	chosen,
	onChange,
}: {
	chosen: string[]
	onChange: (ids: string[]) => void
}) {
	const { Text, TextInput } = Design as any
	const [query, setQuery] = useState('')
	const all = useMemo(people, [])
	const q = query.trim().toLowerCase()
	const found = all.filter(p => !q || p.search.includes(q))
	const picked = new Set(chosen)
	const rows = [
		...found.filter(p => picked.has(p.id)),
		...found.filter(p => !picked.has(p.id)),
	]
	return (
		<View style={{ gap: 8 }}>
			<TextInput
				placeholder="Search your DMs"
				value={query}
				onChange={setQuery}
				isClearable
			/>
			{rows.slice(0, PICKER_MAX).map(p => {
				const on = picked.has(p.id)
				return (
					<Pressable
						key={p.id}
						accessibilityRole="checkbox"
						accessibilityState={{ checked: on }}
						accessibilityLabel={p.name}
						onPress={() =>
							onChange(
								on ? chosen.filter(id => id !== p.id) : [...chosen, p.id],
							)
						}
						style={{
							flexDirection: 'row',
							alignItems: 'center',
							gap: 12,
							padding: 8,
							borderRadius: 12,
							backgroundColor: on ? 'rgba(88,101,242,0.25)' : 'transparent',
						}}
					>
						<Image
							source={{ uri: p.avatar }}
							style={{
								width: 32,
								height: 32,
								borderRadius: 16,
								backgroundColor: 'rgba(127,127,127,0.25)',
							}}
						/>
						<Text
							variant="text-md/medium"
							numberOfLines={1}
							style={{ flex: 1 }}
						>
							{p.name}
						</Text>
						{on ? <Text variant="text-md/semibold">✓</Text> : null}
					</Pressable>
				)
			})}
			{rows.length > PICKER_MAX ? (
				<Text variant="text-sm/medium" color="text-muted">
					{`${rows.length - PICKER_MAX} more. Search to find them.`}
				</Text>
			) : null}
			{rows.length ? null : (
				<Text variant="text-sm/medium" color="text-muted">
					No DMs found.
				</Text>
			)}
		</View>
	)
}
