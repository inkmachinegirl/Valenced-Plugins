/**
 * A Save button on the open picture. Discord's own viewer has saving off for profile pictures, and
 * the original turned it on by rewriting the options as the viewer opens: when that hook misses,
 * nothing can be saved, and when it lands, Save is still tucked away in the ⋮ menu. This goes by
 * the picture on show instead, whoever opened the viewer and with whatever options.
 */

import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { View } from 'react-native'
import { findModule } from '../lib/find'
import { TAG } from '../lib/media'
import { wrapMethod } from '../lib/patch'
import { reportError } from '../lib/report'
import { savePicture, saveTarget, status } from '../lib/save'

const PATH =
	'modules/media_viewer/native/components/overlay/MediaModalOverlayHeader.tsx'
const NAME = 'MediaModalOverlayHeader'

function SaveButton({ uri }: { uri: string }) {
	const { Button } = Design as any
	const [state, setState] = useState<'ready' | 'saving' | 'saved'>('ready')
	return (
		<View
			pointerEvents="box-none"
			style={{
				position: 'absolute',
				left: 0,
				right: 0,
				bottom: 96,
				alignItems: 'center',
				zIndex: 10,
			}}
		>
			<Button
				text={
					state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : 'Save'
				}
				size="md"
				disabled={state === 'saving'}
				onPress={() => {
					setState('saving')
					savePicture(uri).then(
						saved => setState(saved ? 'saved' : 'ready'),
						() => setState('ready'),
					)
				}}
			/>
		</View>
	)
}

export default function patchSaveButton(): () => void {
	let undo: (() => void) | undefined
	const stop = findModule(PATH, [NAME], (mod: any) => {
		// The component itself, or a memo around it.
		const [host, key] =
			typeof mod?.[NAME]?.type === 'function'
				? [mod[NAME], 'type']
				: [mod, NAME]
		undo = wrapMethod(host, key, function (args, original) {
			const tree = original.apply(this, args)
			const uri = args[0]?.source?.uri
			if (!saveTarget(uri)) return tree
			status['Save button'] = 'works'
			return (
				<>
					{tree}
					<SaveButton key={uri} uri={uri} />
				</>
			)
		})
		if (undo) status['Save button'] = 'ready, open a picture'
		else {
			status['Save button'] = "couldn't be added on this Discord version"
			reportError(`${TAG} ${NAME} could not be patched`)
		}
	})
	return () => {
		stop()
		undo?.()
	}
}
