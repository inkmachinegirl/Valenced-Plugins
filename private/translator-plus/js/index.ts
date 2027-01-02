import { getAssetIdByName } from '@valenced/assets'
import {
	ActionSheetActionCreators,
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Dispatcher } from '@valenced/discord/common/flux'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { after, before } from '@valenced/patcher'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import { createElement } from 'react'
import { mainLanguage } from './batch'
import { patchBio } from './bio'
import { findModule } from './find'
import { getLanguageName } from './languages'
import { keptOriginal, startLive } from './live'
import { wrapMethod } from './patch'
import { patchChatBar } from './patches/chatBar'
import { patchMessageSend } from './patches/messageSend'
import SettingsComponent from './settings'
import { embedsAreReady, hasWords, shownText } from './text'
import { translateText } from './translator'
import { DefaultSettings } from './types'
import type { DiscordModules } from '@valenced/discord/types'
import type { JsonStorage } from '@valenced/json-storage'
import type { ComponentType, ReactElement } from 'react'
import type {
	ActionSheetRowElement,
	ActionSheetRowProps,
	ChannelMessagesCache,
	DiscordMessage,
	MessageLongPressActionSheetProps,
	MessageStore,
	Settings,
	TranslatedMessageState,
	TranslationProvider,
} from './types'

function isActionSheetRow(node: unknown): node is ActionSheetRowElement {
	if (typeof node !== 'object' || node === null || !('props' in node)) {
		return false
	}
	const props = (node as { props?: unknown }).props
	if (typeof props !== 'object' || props === null) {
		return false
	}
	const p = props as Record<string, unknown>
	const hasLabel = typeof p.label === 'string' || typeof p.message === 'string'
	const hasPress =
		typeof p.onPress === 'function' || typeof p.onPressRow === 'function'
	return hasLabel && hasPress
}

function findRowArray(node: unknown, depth = 0): unknown[] | undefined {
	if (typeof node !== 'object' || node === null || depth > 15) {
		return undefined
	}
	if (Array.isArray(node)) {
		for (const child of node) {
			const found = findRowArray(child, depth + 1)
			if (found) return found
		}
		return undefined
	}
	if (!('props' in node)) return undefined
	const props = (node as { props?: unknown }).props
	if (typeof props !== 'object' || props === null) return undefined
	const p = props as { children?: unknown }
	const children = p.children
	if (Array.isArray(children)) {
		if (children.some(isActionSheetRow)) {
			return children
		}
		for (const child of children) {
			const found = findRowArray(child, depth + 1)
			if (found) return found
		}
	} else if (children) {
		if (isActionSheetRow(children)) {
			const array = [children]
			p.children = array
			return array
		}
		return findRowArray(children, depth + 1)
	}
	return undefined
}

const TOAST_KEY = 'hieuxyz.translator.toast'
const ALERT_KEY = 'hieuxyz.translator.alert'
const TRANSLATE_ROW_KEY = 'hieuxyz-translate'
const RESTORE_ROW_KEY = 'hieuxyz-restore'

export const originalMessages = new Map<string, TranslatedMessageState>()
export const localTranslations = new Map<string, string>()
export const localTranslatedObjects = new Map<
	string,
	{ embeds?: unknown[]; components?: unknown[] }
>()

let channelMessages: ChannelMessagesCache | undefined
let messageStore: MessageStore | undefined

function cloneMessage(
	message: DiscordMessage,
	content: string,
	embeds?: unknown[],
	components?: unknown[],
): DiscordMessage {
	const proto = Object.getPrototypeOf(message) as object | null
	const clone = (proto ? Object.create(proto) : {}) as DiscordMessage
	Object.defineProperties(clone, Object.getOwnPropertyDescriptors(message))
	clone.content = content
	if (embeds !== undefined) {
		clone.embeds = embeds
	}
	if (components !== undefined) {
		clone.components = components
	}
	return clone
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function translateField(
	value: unknown,
	provider: TranslationProvider,
	source: string,
	target: string,
): Promise<unknown> {
	if (typeof value !== 'string' || !hasWords(value)) return value
	try {
		const res = await translateText(provider, value, source, target)
		return res.text
	} catch {
		return value
	}
}

async function translateEmbed(
	embed: Record<string, unknown>,
	provider: TranslationProvider,
	source: string,
	target: string,
): Promise<Record<string, unknown>> {
	const cloned: Record<string, unknown> = { ...embed }
	for (const key of ['rawTitle', 'title', 'rawDescription', 'description']) {
		if (typeof cloned[key] === 'string') {
			cloned[key] = await translateField(cloned[key], provider, source, target)
		}
	}

	if (Array.isArray(cloned.fields)) {
		cloned.fields = await Promise.all(
			cloned.fields.map(async rawField => {
				if (!isRecord(rawField)) return rawField
				const field: Record<string, unknown> = { ...rawField }
				for (const key of ['rawName', 'name', 'rawValue', 'value']) {
					if (typeof field[key] === 'string') {
						field[key] = await translateField(
							field[key],
							provider,
							source,
							target,
						)
					}
				}
				return field
			}),
		)
	}

	if (isRecord(cloned.footer) && typeof cloned.footer.text === 'string') {
		cloned.footer = {
			...cloned.footer,
			text: await translateField(cloned.footer.text, provider, source, target),
		}
	}

	if (isRecord(cloned.author) && typeof cloned.author.name === 'string') {
		cloned.author = {
			...cloned.author,
			name: await translateField(cloned.author.name, provider, source, target),
		}
	}

	return cloned
}

async function translateComponentTree(
	component: Record<string, unknown>,
	provider: TranslationProvider,
	source: string,
	target: string,
): Promise<Record<string, unknown>> {
	const cloned: Record<string, unknown> = { ...component }
	for (const key of ['label', 'placeholder', 'content', 'description']) {
		if (typeof cloned[key] === 'string') {
			cloned[key] = await translateField(cloned[key], provider, source, target)
		}
	}

	if (Array.isArray(cloned.options)) {
		cloned.options = await Promise.all(
			cloned.options.map(async rawOpt => {
				if (!isRecord(rawOpt)) return rawOpt
				const opt: Record<string, unknown> = { ...rawOpt }
				for (const key of ['label', 'description']) {
					if (typeof opt[key] === 'string') {
						opt[key] = await translateField(opt[key], provider, source, target)
					}
				}
				return opt
			}),
		)
	}

	if (isRecord(cloned.accessory)) {
		cloned.accessory = await translateComponentTree(
			cloned.accessory,
			provider,
			source,
			target,
		)
	}

	if (Array.isArray(cloned.components)) {
		cloned.components = await Promise.all(
			cloned.components.map(child =>
				isRecord(child)
					? translateComponentTree(child, provider, source, target)
					: child,
			),
		)
	}

	return cloned
}

function refreshMessages(): void {
	queueMicrotask(() => {
		try {
			messageStore?.emitChange?.()
		} catch {}
	})
}

function dispatchRerenderOnly(channelId: string, messageId: string): void {
	const payload = {
		type: 'MESSAGE_UPDATE',
		message: {
			id: messageId,
			channel_id: channelId,
		},
	}

	if (Dispatcher && typeof Dispatcher.dispatch === 'function') {
		if (
			typeof Dispatcher.isDispatching === 'function' &&
			Dispatcher.isDispatching()
		) {
			queueMicrotask(() => {
				void Dispatcher.dispatch(payload)
			})
		} else {
			void Dispatcher.dispatch(payload)
		}
	}
}

export function showToast(text: string): void {
	if (ToastActionCreators && typeof ToastActionCreators.open === 'function') {
		try {
			ToastActionCreators.open(TOAST_KEY, { text })
			return
		} catch {}
	}

	if (
		AlertActionCreators &&
		typeof AlertActionCreators.openAlert === 'function'
	) {
		try {
			AlertActionCreators.openAlert(
				ALERT_KEY,
				createElement(Design.AlertModal, {
					title: 'Translator',
					content: createElement(Design.Text, null, text),
					actions: createElement(Design.AlertActionButton, {
						text: 'Okay',
						variant: 'primary',
						onPress: () => AlertActionCreators.dismissAlert(ALERT_KEY),
					}),
				}),
			)
			return
		} catch {}
	}
}

export async function translateMessage(
	message: DiscordMessage,
	storage: JsonStorage<Settings>,
): Promise<void> {
	const stored = originalMessages.get(message.id)
	const originalContent = stored
		? stored.originalContent
		: (message.content ?? '')
	const text = originalContent.trim()
	const channelId = message.channel_id
	const rawEmbeds = stored?.originalEmbeds ?? message.embeds
	const rawComponents = stored?.originalComponents ?? message.components

	const hasText = hasWords(text)
	const hasEmbeds = embedsAreReady(rawEmbeds) && rawEmbeds.length > 0
	const hasComponents = Array.isArray(rawComponents) && rawComponents.length > 0

	if (!hasText && !hasEmbeds && !hasComponents) {
		showToast('Nothing to translate here')
		return
	}

	const current = {
		...DefaultSettings,
		...(storage.cache as Partial<Settings> | undefined),
	}

	const provider = current.provider || DefaultSettings.provider
	const target = current.targetLang || DefaultSettings.targetLang
	// A short message on its own is often taken for the wrong language; the channel's is a better guess.
	const source =
		(current.sourceLang || DefaultSettings.sourceLang) === 'auto' &&
		text.length < 16
			? (mainLanguage(channelId, target)?.language ?? 'auto')
			: current.sourceLang || DefaultSettings.sourceLang
	keptOriginal.delete(message.id)

	try {
		let updatedContent = originalContent
		if (hasText) {
			const result = await translateText(provider, text, source, target)
			const shown = shownText(
				originalContent,
				result,
				source,
				target,
				current.replaceOriginal,
			)
			if (shown !== undefined) updatedContent = shown
			else if (!hasEmbeds && !hasComponents) {
				showToast(`Already in ${getLanguageName(target)}`)
				return
			}
		}

		let translatedEmbeds: unknown[] | undefined
		if (hasEmbeds && Array.isArray(rawEmbeds)) {
			translatedEmbeds = await Promise.all(
				rawEmbeds.map(e =>
					isRecord(e) ? translateEmbed(e, provider, source, target) : e,
				),
			)
		}

		let translatedComponents: unknown[] | undefined
		if (hasComponents && Array.isArray(rawComponents)) {
			translatedComponents = await Promise.all(
				rawComponents.map(c =>
					isRecord(c) ? translateComponentTree(c, provider, source, target) : c,
				),
			)
		}

		if (!stored) {
			originalMessages.set(message.id, {
				channelId,
				originalContent,
				originalEmbeds: Array.isArray(rawEmbeds) ? [...rawEmbeds] : undefined,
				originalComponents: Array.isArray(rawComponents)
					? [...rawComponents]
					: undefined,
			})
		}
		localTranslations.set(message.id, updatedContent)
		if (translatedEmbeds || translatedComponents) {
			localTranslatedObjects.set(message.id, {
				embeds: translatedEmbeds,
				components: translatedComponents,
			})
		}

		try {
			const collection = channelMessages?.getOrCreate(channelId)
			if (collection?.has(message.id)) {
				channelMessages?.commit(
					collection.update(message.id, msg =>
						cloneMessage(
							msg,
							updatedContent,
							translatedEmbeds,
							translatedComponents,
						),
					),
				)
			}
		} catch {}

		refreshMessages()
		dispatchRerenderOnly(channelId, message.id)
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error)
		showToast(`⚠️ Translation failed: ${errorMessage}`)
	}
}

export function restoreOriginalMessage(messageId: string): void {
	const stored = originalMessages.get(messageId)
	if (!stored) return

	const channelId = stored.channelId
	const originalContent = stored.originalContent
	const originalEmbeds = stored.originalEmbeds
	const originalComponents = stored.originalComponents

	keptOriginal.add(messageId)
	originalMessages.delete(messageId)
	localTranslations.delete(messageId)
	localTranslatedObjects.delete(messageId)

	try {
		const collection = channelMessages?.getOrCreate(channelId)
		if (collection?.has(messageId)) {
			channelMessages?.commit(
				collection.update(messageId, msg =>
					cloneMessage(
						msg,
						originalContent,
						originalEmbeds,
						originalComponents,
					),
				),
			)
		}
	} catch {}

	refreshMessages()
	dispatchRerenderOnly(channelId, messageId)

	showToast('Restored original message')
}

function restoreAll(): void {
	for (const [messageId, state] of originalMessages) {
		try {
			const collection = channelMessages?.getOrCreate(state.channelId)
			if (collection?.has(messageId)) {
				channelMessages?.commit(
					collection.update(messageId, msg =>
						cloneMessage(
							msg,
							state.originalContent,
							state.originalEmbeds,
							state.originalComponents,
						),
					),
				)
			}
		} catch {}
		dispatchRerenderOnly(state.channelId, messageId)
	}
	originalMessages.clear()
	localTranslations.clear()
	localTranslatedObjects.clear()
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	start({ cleanup, jsonStorage: storage }) {
		let unpatchSheet: (() => void) | undefined

		cleanup(
			findModule(
				'lib/ChannelMessages.tsx',
				['getOrCreate', 'commit'],
				(ns: any) => {
					channelMessages =
						typeof ns?.getOrCreate === 'function' ? ns : ns?.default
				},
			),
		)

		const hookMessageStore = (store: MessageStore) => {
			if (messageStore || typeof store?.getMessage !== 'function') return
			messageStore = store
			const undo = wrapMethod(store, 'getMessage', function (args, original) {
				if (localTranslations.size === 0 && localTranslatedObjects.size === 0) {
					return Reflect.apply(original, this, args)
				}
				const messageId =
					typeof args[1] === 'string'
						? args[1]
						: typeof args[0] === 'string'
							? args[0]
							: undefined
				if (
					messageId &&
					!localTranslations.has(messageId) &&
					!localTranslatedObjects.has(messageId)
				) {
					return Reflect.apply(original, this, args)
				}

				const result = Reflect.apply(original, this, args) as
					| DiscordMessage
					| null
					| undefined
				if (!result) return result

				const translated = localTranslations.get(result.id)
				const extra = localTranslatedObjects.get(result.id)
				if (translated != null || extra != null) {
					return cloneMessage(
						result,
						translated ?? result.content ?? '',
						extra?.embeds,
						extra?.components,
					)
				}
				return result
			})
			if (undo) cleanup(undo)
		}

		cleanup(
			findModule(
				'stores/MessageStore.tsx',
				[],
				(ns: { default: MessageStore }) => hookMessageStore(ns.default),
			),
		)
		if (Stores?.MessageStore)
			hookMessageStore(Stores.MessageStore as unknown as MessageStore)

		patchChatBar(cleanup, storage, showToast)
		patchMessageSend(cleanup, storage, showToast)
		patchBio(cleanup, storage)
		startLive(cleanup, {
			storage,
			originals: originalMessages,
			translations: localTranslations,
			collection: channelId => channelMessages?.getOrCreate(channelId),
			commit: collection => channelMessages?.commit(collection),
			withContent: (message, content) => cloneMessage(message, content),
			restoreAll,
			refresh: refreshMessages,
			toast: showToast,
		})

		cleanup(() => {
			unpatchSheet?.()
			unpatchSheet = undefined

			restoreAll()
			refreshMessages()
			channelMessages = undefined
			messageStore = undefined
		})

		const unpatchOpenLazy = before(
			ActionSheetActionCreators,
			'openLazy',
			args => {
				const [sheetPromise, key, rawProps] = args
				if (key !== 'MessageLongPressActionSheet') return args

				const props = rawProps as MessageLongPressActionSheetProps | undefined
				const message = props?.message
				if (!message?.id) return args

				sheetPromise.then(instance => {
					if (
						typeof instance !== 'object' ||
						instance === null ||
						!('default' in instance)
					) {
						return
					}

					const target = instance as Record<
						'default',
						(...fnArgs: unknown[]) => ReactElement | null
					>

					if (typeof target.default !== 'function') return

					unpatchSheet?.()
					const unpatch = after(target, 'default', tree => {
						if (!tree) return tree

						const rows = findRowArray(tree)
						if (!rows) return tree

						const hasTranslate = rows.some(
							r =>
								typeof r === 'object' &&
								r !== null &&
								'key' in r &&
								(r as { key?: unknown }).key === TRANSLATE_ROW_KEY,
						)
						const hasRestore = rows.some(
							r =>
								typeof r === 'object' &&
								r !== null &&
								'key' in r &&
								(r as { key?: unknown }).key === RESTORE_ROW_KEY,
						)
						if (hasTranslate || hasRestore) return tree

						const sample = rows.find(isActionSheetRow)
						if (!sample) return tree

						const isTranslated = originalMessages.has(message.id)

						const createRow = (
							rowKey: string,
							label: string,
							onPress: () => void,
							icon?: ReactElement,
						) => {
							const rowProps: ActionSheetRowProps = sample.props.onPressRow
								? {
										key: rowKey,
										message: label,
										onPressRow: onPress,
										icon,
									}
								: {
										key: rowKey,
										label,
										onPress,
										icon,
									}

							return createElement(
								sample.type as ComponentType<ActionSheetRowProps>,
								rowProps,
							)
						}

						const RowIcon =
							(
								sample.type as ComponentType<ActionSheetRowProps> & {
									Icon?: ComponentType<DiscordModules.Components.TableRowIconProps>
								}
							).Icon ?? Design.ActionSheetRow?.Icon

						const translateIconComponent = lookupGeneratedIconComponent(
							'LanguageIcon',
							'GlobeEarthIcon',
							'GlobeIcon',
							'ChatIcon',
						)
						let translateIcon: ReactElement | undefined
						if (RowIcon) {
							if (translateIconComponent) {
								translateIcon = createElement(RowIcon, {
									IconComponent: translateIconComponent,
								})
							} else {
								try {
									const assetId =
										getAssetIdByName('LanguageIcon') ??
										getAssetIdByName('GlobeEarthIcon') ??
										getAssetIdByName('ic_language')
									if (assetId !== undefined) {
										translateIcon = createElement(RowIcon, {
											source: assetId,
										})
									}
								} catch {}
							}
						}

						const refreshIconComponent = lookupGeneratedIconComponent(
							'RetryIcon',
							'RefreshIcon',
						)
						let refreshIcon: ReactElement | undefined
						if (RowIcon) {
							if (refreshIconComponent) {
								refreshIcon = createElement(RowIcon, {
									IconComponent: refreshIconComponent,
								})
							} else {
								try {
									const assetId =
										getAssetIdByName('RetryIcon') ??
										getAssetIdByName('RefreshIcon')
									if (assetId !== undefined) {
										refreshIcon = createElement(RowIcon, {
											source: assetId,
										})
									}
								} catch {}
							}
						}

						const insertIndex = Math.min(1, rows.length)

						if (isTranslated) {
							const restoreRow = createRow(
								RESTORE_ROW_KEY,
								'Restore Original',
								() => {
									ActionSheetActionCreators.hideActionSheet()
									restoreOriginalMessage(message.id)
								},
								refreshIcon,
							)
							rows.splice(insertIndex, 0, restoreRow)
						} else {
							const translateRow = createRow(
								TRANSLATE_ROW_KEY,
								'Translate',
								() => {
									ActionSheetActionCreators.hideActionSheet()
									void translateMessage(message, storage)
								},
								translateIcon,
							)
							rows.splice(insertIndex, 0, translateRow)
						}

						return tree
					})

					unpatchSheet = unpatch
					cleanup(unpatch)
				})

				return args
			},
		)

		cleanup(unpatchOpenLazy)
	},
	SettingsComponent,
})
