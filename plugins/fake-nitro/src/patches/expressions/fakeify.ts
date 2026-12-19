import { Stores } from '@valenced/discord/flux'
import { getModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { canActuallyUse, ProductCatalog } from '../..'
import { promptNoPermissionsContinueAnyway } from '../../components/NoPermissionsAlert'
import { promptUnsupportedStickerAlert as showUnsupportedStickerAlert } from '../../components/UnsupportedStickerAlert'
import { softBefore as before, softInstead as instead } from '../../patch'
import type { DiscordModules } from '@valenced/discord/types'
import type { FC, MemoExoticComponent } from 'react'
import type { FakeNitroPluginContext } from '../..'
import type {
	BasicChannel,
	BasicEmoji,
	BasicMessageData,
	BasicSticker,
	EmojiConstants,
	EmojiPickerList,
	EmojiUtils,
} from './types'

const EMBED_LINKS = 1n << 14n
const USE_EXTERNAL_STICKERS = 1n << 37n

let EmojiUtilsModule!: EmojiUtils

export default function fakeifyExpressions(api: FakeNitroPluginContext) {
	patchEmojiPicker(api)
	patchStickerGates(api)
	patchEmojiUpsell(api)
	patchSendAndEditMessages(api)
}

/**
 * Hide the "Get Nitro" upsell button on the custom-emoji detail sheet.
 *
 * The sheet (`CustomEmojiContent`) renders that button purely when
 * `getEmojiPopoutData(...).type === EmojiPopoutType.GET_PREMIUM`
 * (modules/messages/getEmojiPopoutMessage.tsx). We flip a `GET_PREMIUM`
 * result to `UNAVAILABLE`, which makes the sheet render no CTA button while
 * keeping the rest of the popout (description, source-guild info) intact.
 *
 * IMPORTANT: we do NOT flip the global `canUseEmojisEverywhere` perk here.
 * That perk feeds `getEmojiUnavailableReason` -> `isEmojiPremiumLocked`, which
 * is what marks external emojis as `invalidEmojis` in the message parser. If
 * we flipped it, Discord would stop treating them as invalid and emoji
 * send-faking would silently break. This narrow data-level patch avoids that.
 */
function patchEmojiUpsell({ cleanup }: FakeNitroPluginContext) {
	cleanup(
		// modules/messages/getEmojiPopoutMessage.tsx
		getModuleWithImportedPath<{
			getEmojiPopoutData?: (...args: unknown[]) => { type?: string } | undefined
			EmojiPopoutType?: { GET_PREMIUM: string; UNAVAILABLE: string }
		}>('modules/messages/getEmojiPopoutMessage.tsx', mod => {
			if (!mod.getEmojiPopoutData) return

			const GET_PREMIUM = mod.EmojiPopoutType?.GET_PREMIUM ?? 'GET_PREMIUM'
			const UNAVAILABLE = mod.EmojiPopoutType?.UNAVAILABLE ?? 'UNAVAILABLE'

			cleanup(
				instead(mod, 'getEmojiPopoutData', function (args, orig) {
					const result = orig.apply(this, args) as { type?: string } | undefined

					if (result && result.type === GET_PREMIUM) result.type = UNAVAILABLE

					return result
				}),
			)
		}),
	)
}

/**
 * Unlock the sticker picker.
 *
 * In current Discord mobile the per-sticker padlock is NOT driven by
 * `sticker.available` anymore (that's what the upstream plugin patched, and
 * why stickers stayed locked after the Valenced update while emojis worked).
 * The lock is now computed from:
 *   - `StickerSendability.isSendableSticker(sticker, user, channel)`  (per sticker)
 *   - `StickerCategoryUtils.isStickerCategoryNitroLocked(...)`        (per section)
 * Both live in stable util modules, so we neutralise them at the source.
 * Sending is still faked separately in `patchSendAndEditMessages`, which uses
 * the *unpatched* `canActuallyUse` — so this only affects the picker UI.
 */
function patchStickerGates({ cleanup }: FakeNitroPluginContext) {
	cleanup(
		// modules/stickers/StickerSendability.tsx
		getModuleWithImportedPath<{
			isSendableSticker?: (...args: unknown[]) => unknown
			getStickerSendability?: (...args: unknown[]) => unknown
			StickerSendability?: { SENDABLE: number }
		}>('modules/stickers/StickerSendability.tsx', mod => {
			if (mod.isSendableSticker)
				cleanup(instead(mod, 'isSendableSticker', () => true))
			if (mod.getStickerSendability)
				cleanup(
					instead(
						mod,
						'getStickerSendability',
						() => mod.StickerSendability?.SENDABLE ?? 0,
					),
				)
		}),
		// modules/stickers/StickerCategoryUtils.tsx
		getModuleWithImportedPath<{
			isStickerCategoryNitroLocked?: (...args: unknown[]) => unknown
		}>('modules/stickers/StickerCategoryUtils.tsx', mod => {
			if (mod.isStickerCategoryNitroLocked)
				cleanup(instead(mod, 'isStickerCategoryNitroLocked', () => false))
		}),
	)
}

function patchEmojiPicker({
	cleanup,
	plugin,
	unscoped: {
		discord: {
			utils: {
				modules: {
					finders: { lookupModuleWithImportedPath },
				},
			},
		},
		modules: {
			finders: {
				getModules,
				filters: { withProps },
			},
		},
	},
}: FakeNitroPluginContext) {
	cleanup(
		// utils/EmojiUtils.tsx
		getModules(withProps<EmojiUtils>('countEmoji'), exports => {
			EmojiUtilsModule = exports

			const [EmojiConstants] = lookupModuleWithImportedPath<EmojiConstants>(
				'modules/emojis/EmojiConstants.tsx',
			)

			if (!EmojiConstants) {
				plugin.reportError('Failed to find EmojiConstants module')
				plugin.disable()
				return
			}

			const ALLOWED_INTENTIONS = new Set([
				EmojiConstants.EmojiIntention.CHAT,
				EmojiConstants.EmojiIntention.AUTO_SUGGESTION,
			])

			cleanup(
				instead(
					exports.default,
					'getEmojiUnavailableReason',
					function (args, orig) {
						const [{ intention, bypass }] = args

						if (ALLOWED_INTENTIONS.has(intention) && !bypass) return null

						return orig.apply(this, args)
					},
				),
				// modules/emoji_picker/native/components/EmojiPickerList.tsx
				getModuleWithImportedPath(
					'modules/emoji_picker/native/components/EmojiPickerList.tsx',
					(EmojiPickerListModule: {
						default: MemoExoticComponent<EmojiPickerList>
					}) => {
						const emptySet = new Set<string>()

						cleanup(
							before(EmojiPickerListModule.default, 'type', args => {
								const [props] = args

								const isPickingForChat = ALLOWED_INTENTIONS.has(
									props.emojiPickerIntention,
								)

								if (isPickingForChat) {
									for (const cat of props.categories) {
										if ('emojisDisabled' in cat) {
											cat.emojisDisabled = emptySet
											cat.isNitroLocked = false
										}
									}
								}

								return args
							}),
						)
					},
				),
				getModuleWithImportedPath<{
					default: FC<{
						stickers: BasicSticker[]
						isSectionNitroLocked?: boolean
					}>
				}>(
					'modules/stickers/native/StickerPickerListRow.tsx',
					StickerPickerListRowModule => {
						cleanup(
							before(StickerPickerListRowModule, 'default', args => {
								const [props] = args

								// Clear the section-level nitro lock so the row never
								// short-circuits to "locked" before per-sticker checks.
								if ('isSectionNitroLocked' in props)
									props.isSectionNitroLocked = false

								props.stickers = props.stickers.map(
									(sticker: BasicSticker) => ({
										...sticker,
										available: true,
									}),
								)

								return args
							}),
						)
					},
				),
			)
		}),
	)
}

function patchSendAndEditMessages({
	cleanup,
	jsonStorage: storage,
}: FakeNitroPluginContext) {
	cleanup(
		getModules(
			withProps<{
				sendMessage: (
					channelId: string,
					data: BasicMessageData,
					_: unknown,
					extraData: object,
				) => Promise<any>
				editMessage: (
					channelId: string,
					_: unknown,
					data: BasicMessageData,
				) => Promise<any>
				sendStickers: (
					channelId: string,
					stickerIds: string[],
					_: unknown,
					extraData: object,
				) => Promise<any>
			}>('sendMessage'),
			MessageActionCreators => {
				const PermissionStore =
					Stores.PermissionStore as DiscordModules.Flux.Store<{
						can: (perm: bigint, channel: BasicChannel) => boolean
					}>

				const ChannelStore = Stores.ChannelStore as DiscordModules.Flux.Store<{
					getChannel: (id: string) => BasicChannel | undefined
				}>

				const StickersStore =
					Stores.StickersStore as DiscordModules.Flux.Store<{
						getStickerById(id: string): BasicSticker | undefined
					}>

				async function patchSendOrEditArgs(
					channelId: string,
					data: BasicMessageData,
				) {
					const settings = await storage.get()
					const channel = ChannelStore.getChannel(channelId)

					const canEmbedLinks =
						channel &&
						(channel.isPrivate() || PermissionStore.can(EMBED_LINKS, channel))

					let bypassed = false

					function replaceEmoji(emoji: BasicEmoji) {
						const link = buildEmojiUrl(emoji, settings.expressions.emojis.size)

						data.content = data.content.replace(
							buildEmojiString(emoji),
							linkWithConfig(link, emoji.name, settings.expressions.hyperlink),
						)
					}

					if (data.invalidEmojis?.length) {
						bypassed = true

						for (const emoji of data.invalidEmojis) {
							replaceEmoji(emoji)
						}

						data.invalidEmojis = []
					}

					if (data.validNonShortcutEmojis?.length) {
						const bypassedEmojis = new Set<BasicEmoji>()

						for (const emoji of data.validNonShortcutEmojis) {
							const unavailableReason =
								EmojiUtilsModule.default.getEmojiUnavailableReason(
									// @ts-expect-error: We don't need the intention prop really
									{
										channel,
										emoji,
										bypass: true,
									},
								)

							if (unavailableReason === null) continue

							bypassedEmojis.add(emoji)
							replaceEmoji(emoji)
						}

						data.validNonShortcutEmojis = data.validNonShortcutEmojis.filter(
							e => !bypassedEmojis.has(e),
						)

						bypassed ||= bypassedEmojis.size > 0
					}

					if (
						bypassed &&
						settings.expressions.checkPermission &&
						!canEmbedLinks &&
						!(await promptNoPermissionsContinueAnyway())
					) {
						throw new Error('Fake Nitro: Canceled by user')
					}
				}

				cleanup(
					instead(
						MessageActionCreators,
						'sendMessage',
						async function patchSendMessage(args, orig) {
							const settings = await storage.get()
							if (settings.expressions.emojis.size)
								await patchSendOrEditArgs(args[0], args[1])
							return orig.apply(this, args)
						},
					),
					instead(
						MessageActionCreators,
						'editMessage',
						async function patchEditMessage(args, orig) {
							const settings = await storage.get()
							if (settings.expressions.emojis.size)
								await patchSendOrEditArgs(args[0], args[2])
							return orig.apply(this, args)
						},
					),
					instead(
						MessageActionCreators,
						'sendStickers',
						async function (args, original) {
							const settings = await storage.get()
							if (!settings.expressions.stickers.size)
								return await original.apply(this, args)

							const [channelId, stickerIds, _, extra] = args
							const channel = ChannelStore.getChannel(channelId)

							if (!channel) return

							const isPrivateChannel = channel.isPrivate()

							const canUseExternalStickers =
								canActuallyUse(ProductCatalog.STICKERS_EVERYWHERE) &&
								(isPrivateChannel ||
									PermissionStore.can(USE_EXTERNAL_STICKERS, channel))

							const canEmbedLinks =
								isPrivateChannel || PermissionStore.can(EMBED_LINKS, channel)

							const stickers = stickerIds
								.map((id: string) => {
									const sticker = StickersStore.getStickerById(id)

									if (
										!sticker ||
										'pack_id' in sticker ||
										(sticker.available &&
											(canUseExternalStickers ||
												sticker.guild_id === channel?.guild_id))
									)
										return undefined

									const link = buildStickerUrl(
										sticker,
										settings.expressions.stickers.size,
									)

									return linkWithConfig(
										link,
										sticker.name,
										settings.expressions.hyperlink,
									)
								})
								.filter(Boolean)

							if (stickers.length) {
								if (
									!canEmbedLinks &&
									settings.expressions.checkPermission &&
									!(await promptNoPermissionsContinueAnyway())
								) {
									throw new Error('Fake Nitro: Canceled by user')
								}

								return await MessageActionCreators.sendMessage(
									channelId,
									{
										content: stickers.join(' '),
									},
									_,
									extra,
								)
							}

							return await original.apply(this, args)
						},
					),
				)
			},
		),
	)
}

function buildEmojiString(emoji: BasicEmoji) {
	return `<${emoji.animated ? 'a' : ''}:${emoji.name.replace(/~\d+$/, '')}:${emoji.id}>`
}

function buildEmojiUrl(emoji: BasicEmoji, size: number) {
	return `https://cdn.discordapp.com/emojis/${emoji.id}.webp?size=${size}&name=${encodeURIComponent(emoji.name)}${emoji.animated ? '&animated=true' : ''}`
}

function buildStickerUrl(sticker: BasicSticker, size: number) {
	return `https://media.discordapp.net/stickers/${sticker.id}.${stickerFormatTypeToExtension(sticker.format_type)}?size=${size}&name=${encodeURIComponent(sticker.name)}`
}

function stickerFormatTypeToExtension(formatType: number) {
	switch (formatType) {
		case 1:
		// APNG
		case 2:
			return 'png'
		case 3:
			// LOTTIE stickers are not supported
			showUnsupportedStickerAlert()
			throw new Error('Fake Nitro: Lottie stickers are not supported')
		case 4:
			return 'gif'
	}
}

function linkWithConfig(
	link: string,
	name: string,
	config: 'invisible' | 'name' | false,
) {
	switch (config) {
		case 'invisible':
			return `[⠀](${link})`
		case 'name':
			return `[${name}](${link})`
		default:
			return link
	}
}
