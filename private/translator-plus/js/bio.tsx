import { Stores } from '@valenced/discord/flux'
import { useEffect, useState } from 'react'
import { translateOne } from './batch'
import { findModule } from './find'
import { wrapMethod } from './patch'
import { hasWords, shownText } from './text'
import { DefaultSettings } from './types'
import type { JsonStorage } from '@valenced/json-storage'
import type { ComponentType } from 'react'
import type { Settings } from './types'

/**
 * The bio on someone's profile. Only what the profile shows changes: the editor has a text box of
 * its own, and your own bio is left as you wrote it.
 */

interface BioProps {
	bio?: string
	userId?: string
}

/** By language and text; '' when it needs no translation. */
const known = new Map<string, string>()
const MOST = 200

function Bio({
	Original,
	bioProps,
	storage,
}: {
	Original: ComponentType<BioProps>
	bioProps: BioProps
	storage: JsonStorage<Settings>
}) {
	const settings: Settings = {
		...DefaultSettings,
		...(storage.use() as Partial<Settings> | undefined),
	}
	const { provider, targetLang, translateBios, replaceOriginal } = settings
	const { bio, userId } = bioProps
	const me = (Stores as any)?.UserStore?.getCurrentUser?.()?.id
	const wanted =
		translateBios &&
		typeof bio === 'string' &&
		hasWords(bio) &&
		(!userId || userId !== me)
	const key = `${targetLang}|${replaceOriginal}|${bio}`
	const [, redraw] = useState(0)

	useEffect(() => {
		if (!wanted || known.has(key)) return
		let gone = false
		// Always by auto-detect: a person's bio needn't be in the language of your chats.
		translateOne(provider, bio, targetLang).then(
			result => {
				if (!result) return
				if (known.size >= MOST) known.clear()
				known.set(
					key,
					shownText(bio, result, 'auto', targetLang, replaceOriginal) ?? '',
				)
				if (!gone) redraw(n => n + 1)
			},
			// Stays as written, and is tried again the next time the profile opens.
			() => {},
		)
		return () => {
			gone = true
		}
	}, [wanted, key, bio, provider, targetLang, replaceOriginal])

	const text = (wanted && known.get(key)) || bio
	return <Original {...bioProps} bio={text} />
}

export function patchBio(
	cleanup: (fn: () => void) => void,
	storage: JsonStorage<Settings>,
) {
	let undo: (() => void) | undefined
	cleanup(
		findModule(
			'modules/profile_customization/native/BioText.tsx',
			[],
			(mod: any) => {
				undo = wrapMethod(mod, 'default', (args, original) => (
					<Bio
						Original={original as ComponentType<BioProps>}
						bioProps={args[0] ?? {}}
						storage={storage}
					/>
				))
			},
		),
	)
	cleanup(() => {
		undo?.()
		known.clear()
	})
}
