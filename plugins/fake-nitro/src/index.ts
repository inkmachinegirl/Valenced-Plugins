import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { getErrorStack } from '@valenced/utils/error'
import { softInstead as instead } from './patch'
import fakeifyExpressions from './patches/expressions/fakeify'
import realifyExpressions from './patches/expressions/realify'
import appIcons from './patches/icons'
import themes from './patches/themes'
import { SettingsComponent } from './settings'
import type {
	PluginApi,
	PluginSettingsComponent,
} from '@valenced/plugins/types'
import type { ComponentProps } from 'react'

export interface ApiOptions {
	jsonStorage: {
		expressions: {
			emojis: {
				transform: boolean
				size: number
			}
			stickers: {
				transform: boolean
				size: number
			}
			checkPermission: boolean
			hyperlink: 'invisible' | 'name' | false
		}
		stream: boolean
		themes: {
			preset: number | false
		}
	}
}

export type FakeNitroSettingsComponentProps = ComponentProps<
	PluginSettingsComponent<ApiOptions>
>

export type FakeNitroPluginContext = PluginApi<ApiOptions>

export let ProductCatalog: ProductCatalog
export let canActuallyUse: OmitThisParameter<ProductCatalog['canUserUse']>

/**
 * Perk enum values from discord_protos/users/v1/user.tsx. These are protobuf
 * enum numbers — wire-stable across client builds. `ProductCatalog.canUserUse`
 * receives one of these as its first argument (NOT a property off the catalog
 * object, which is why the old `this.STICKERS_EVERYWHERE` switch never matched
 * and the "Get Nitro" sticker upsell kept showing).
 */
const Perk = {
	CLIENT_THEMES: 17,
	STICKERS_EVERYWHERE: 3,
	APP_ICONS: 27,
	STREAM_MID_QUALITY: 9,
	STREAM_HIGH_QUALITY: 10,
} as const

export default plugin<ApiOptions>({
	jsonStorage: {
		load: true,
		default: {
			expressions: {
				emojis: {
					transform: true,
					size: 48,
				},
				stickers: {
					transform: true,
					size: 160,
				},
				checkPermission: true,
				hyperlink: false,
			},
			stream: true,
			themes: {
				preset: false,
			},
		},
	},
	start(api: PluginApi<ApiOptions>) {
		const { cleanup } = api

		cleanup(
			// modules/premium/ProductCatalog.tsx — canUserUse(perk, user)
			getModules(withProps<ProductCatalog>('canUserUse'), Catalog => {
				ProductCatalog = Catalog
				canActuallyUse = Catalog.canUserUse.bind(Catalog)

				cleanup(
					instead(Catalog, 'canUserUse', function (args, orig) {
						switch (args[0]) {
							// Emojis are faked on send instead (see fakeify).
							// case Perk.EMOJIS_EVERYWHERE:
							// case Perk.ANIMATED_EMOJIS:
							case Perk.CLIENT_THEMES:
							case Perk.STICKERS_EVERYWHERE:
							case Perk.APP_ICONS:
								return true
							case Perk.STREAM_MID_QUALITY:
							case Perk.STREAM_HIGH_QUALITY:
								if (api.jsonStorage.cache?.stream) return true
						}

						return Reflect.apply(orig, this, args)
					}),
				)
			}),
		)

		for (const patches of [
			appIcons,
			themes,
			fakeifyExpressions,
			realifyExpressions,
		])
			try {
				patches(api)
			} catch (e) {
				api.plugin.reportError(
					`Failed to apply patches for ${patches.name}: ${getErrorStack(e)}`,
				)
			}
	},
	SettingsComponent,
})

export interface ProductCatalog {
	canUserUse(this: ProductCatalog, product: any): boolean
	CLIENT_THEMES: any
	APP_ICONS: any
	ANIMATED_EMOJIS: any
	EMOJIS_EVERYWHERE: any
	STICKERS_EVERYWHERE: any
	STREAM_MID_QUALITY: any
	STREAM_HIGH_QUALITY: any
}
