import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Discord's own per-server activity setting, in your synced settings (PreloadedUserSettings,
 * privacy):
 *
 * - activityRestrictedGuildIds: servers where your activity is hidden;
 * - activityJoiningRestrictedGuildIds: servers where people can't join your activity;
 * - defaultGuildsActivityRestricted (OFF 0 / ON_FOR_LARGE_GUILDS 1 / ON 2) and its V2
 *   (UNSET 0 / OFF 1 / ON_FOR_LARGE_GUILDS 2 / ON 3): servers you join later.
 *
 * It's what PC shows as Server > Privacy Settings > Activity Status. Written with Discord's
 * settings writer, so it's saved to your account and Discord applies it.
 */

const S = () => Stores as any

export interface State {
	hidden: Set<string>
	joining: Set<string>
	/** New servers start hidden. */
	newHidden: boolean
}

function privacy(): any {
	try {
		return S().UserSettingsProtoStore?.settings?.privacy ?? {}
	} catch {
		return {}
	}
}

const ids = (list: unknown): Set<string> =>
	new Set(Array.isArray(list) ? list.map(v => String(v)) : [])

export function current(): State {
	const p = privacy()
	const v2 = p.defaultGuildsActivityRestrictedV2
	return {
		hidden: ids(p.activityRestrictedGuildIds),
		joining: ids(p.activityJoiningRestrictedGuildIds),
		newHidden: v2 ? v2 === 3 : p.defaultGuildsActivityRestricted === 2,
	}
}

/** Discord's writer for your synced settings. */
export function settingsWriter(): any {
	for (const name of ['PreloadedUserSettingsActionCreators', 'updateAsync']) {
		try {
			const [mod] = lookupModule((withProps as any)(name), { initialize: false } as any) as unknown as [any?]
			const w = mod?.PreloadedUserSettingsActionCreators ?? mod
			if (typeof w?.updateAsync === 'function') return w
		} catch {}
	}
	return undefined
}

/** IDs in the same form Discord keeps them (strings, or bigints on builds that use those). */
function asIds(list: Iterable<string>, like: unknown[] | undefined): unknown[] {
	const big = Array.isArray(like) && typeof like[0] === 'bigint'
	return [...list].map(id => (big ? BigInt(id) : id))
}

export interface Change {
	hidden: Set<string>
	/** Servers this plugin added to the no-joining list (so only those are taken off again). */
	addedJoining: Set<string>
	newHidden?: boolean
	syncJoining: boolean
}

/** Writes the change; returns the updated set of no-joining servers this plugin added. */
export async function apply(change: Change): Promise<Set<string>> {
	const w = settingsWriter()
	if (!w) throw new Error("Discord's settings writer wasn't found. Open Discord's settings once and try again.")
	const added = new Set(change.addedJoining)
	await w.updateAsync(
		'privacy',
		(p: any) => {
			const before = ids(p.activityRestrictedGuildIds)
			const sample = p.activityRestrictedGuildIds?.length ? p.activityRestrictedGuildIds : p.activityJoiningRestrictedGuildIds
			p.activityRestrictedGuildIds = asIds(change.hidden, sample)
			if (change.syncJoining) {
				const joining = ids(p.activityJoiningRestrictedGuildIds)
				for (const id of change.hidden)
					if (!joining.has(id)) {
						joining.add(id)
						added.add(id)
					}
				// Shared again: undo only what this plugin added.
				for (const id of before)
					if (!change.hidden.has(id) && added.has(id)) {
						joining.delete(id)
						added.delete(id)
					}
				p.activityJoiningRestrictedGuildIds = asIds(joining, sample)
			}
			if (change.newHidden !== undefined) {
				p.defaultGuildsActivityRestricted = change.newHidden ? 2 : 0
				p.defaultGuildsActivityRestrictedV2 = change.newHidden ? 3 : 1
			}
		},
		0,
	)
	return added
}

export interface GuildInfo {
	id: string
	name: string
	icon?: string
}

export function guilds(): GuildInfo[] {
	try {
		const all = S().GuildStore?.getGuilds?.() ?? {}
		return Object.values(all as Record<string, any>)
			.map(g => ({
				id: String(g.id),
				name: String(g.name ?? g.id),
				icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : undefined,
			}))
			.sort((a, b) => a.name.localeCompare(b.name))
	} catch {
		return []
	}
}
