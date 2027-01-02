import { SearchInput, TableRowAssetIcon } from '@valenced/components'
import { Design } from '@valenced/discord/design'
import { useMemo, useState } from 'react'
import { Image } from 'react-native'
import { places } from '../places'
import { PipModal } from './PipModal'

/** Tick the servers to translate; stays open so several can be picked. */
export function ServerPickerModal({
	title,
	picked,
	onToggle,
	onClose,
}: {
	title: string
	picked: string[]
	onToggle: (id: string) => void
	onClose: () => void
}) {
	const { TableRow, TableRowGroup } = Design
	const [query, setQuery] = useState('')
	const all = useMemo(places, [])
	const search = query.trim().toLowerCase()
	const shown = all.filter(({ name }) => name.toLowerCase().includes(search))

	return (
		<PipModal
			visible
			onClose={onClose}
			title={title}
			fixedHeader={
				<SearchInput
					placeholder="Search your servers..."
					onChange={(v: string) => setQuery(v)}
				/>
			}
		>
			<TableRowGroup>
				{shown.length ? (
					shown.map(({ id, name, icon }) => (
						<TableRow
							key={id}
							label={name}
							icon={
								icon ? (
									<Image
										source={{ uri: icon }}
										style={{ width: 28, height: 28, borderRadius: 9 }}
									/>
								) : undefined
							}
							onPress={() => onToggle(id)}
							trailing={
								picked.includes(id) ? (
									<TableRowAssetIcon name="CheckmarkLargeIcon" />
								) : undefined
							}
						/>
					))
				) : (
					<TableRow label="No server by that name" />
				)}
			</TableRowGroup>
		</PipModal>
	)
}
