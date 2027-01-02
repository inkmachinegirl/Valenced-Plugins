import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { wrapMethod } from '../patch'
import { hasWords } from '../text'
import { translateText } from '../translator'
import { DefaultSettings, isChannelAutoTranslateSend } from '../types'
import type { JsonStorage } from '@valenced/json-storage'
import type { Settings } from '../types'

export interface BasicMessageData {
	content?: string
	[key: string]: unknown
}

export interface MessageActionCreatorsModule {
	sendMessage: (
		channelId: string,
		data: BasicMessageData,
		...rest: unknown[]
	) => Promise<unknown>
}

/**
 * Patch MessageActionCreators.sendMessage to automatically translate outgoing message text
 * if the active channel or global setting is configured for send auto-translation.
 */
export function patchMessageSend(
	cleanup: (cb: () => void) => void,
	storage: JsonStorage<Settings>,
	showToast?: (msg: string) => void,
): void {
	cleanup(
		getModules(
			withProps<MessageActionCreatorsModule>('sendMessage'),
			MessageActionCreators => {
				const undo = wrapMethod(
					MessageActionCreators,
					'sendMessage',
					function (args, original) {
						const channelId = args[0] as string | undefined
						const messageData = args[1] as BasicMessageData | undefined
						const settings: Settings = {
							...DefaultSettings,
							...(storage.cache as Partial<Settings> | undefined),
						}
						const content = messageData?.content
						// GIFs are sent as a link: nothing to translate, so Discord sends it as it is.
						if (
							!messageData ||
							typeof content !== 'string' ||
							!hasWords(content) ||
							content.startsWith('/') ||
							content.startsWith('!') ||
							!isChannelAutoTranslateSend(channelId, settings)
						)
							return original.apply(this, args)

						return translateText(
							settings.provider,
							content,
							settings.sendSourceLang || 'auto',
							settings.sendTargetLang || 'en',
						)
							.then(
								res => {
									messageData.content = res.text
								},
								error => {
									const message =
										error instanceof Error ? error.message : String(error)
									showToast?.(
										`Auto-translate failed; sending original message: ${message}`,
									)
								},
							)
							.then(() => original.apply(this, args))
					},
				)
				if (undo) cleanup(undo)
			},
		),
	)
}
