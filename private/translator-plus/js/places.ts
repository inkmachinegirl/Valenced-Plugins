import { Stores } from '@valenced/discord/flux'
import type { JsonStorage } from '@valenced/json-storage'
import type { Settings } from './types'

/** The servers you are in, and which one a channel belongs to. */

/** Stands for every DM and group chat in a list of servers. */
export const DMS = '@me'

export interface Place {
	id: string
	name: string
	icon?: string
}

const S = () => Stores as any

/** The server of a channel or thread, [DMS] for a DM, undefined when Discord doesn't know it. */
export function placeOf(channelId: string | undefined): string | undefined {
	if (!channelId) return undefined
	try {
		const channel = S()?.ChannelStore?.getChannel?.(channelId)
		return channel ? channel.guild_id || DMS : undefined
	} catch {
		return undefined
	}
}

function place(guild: any): Place {
	return {
		id: String(guild.id),
		name: String(guild.name ?? guild.id),
		icon: guild.icon
			? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64`
			: undefined,
	}
}

/** DMs, then your servers in the order Discord lists them. */
export function places(): Place[] {
	const out: Place[] = [{ id: DMS, name: 'Direct messages' }]
	try {
		const all: Record<string, any> = S()?.GuildStore?.getGuilds?.() ?? {}
		const sorted: string[] =
			S()?.SortedGuildStore?.getFlattenedGuildIds?.() ?? []
		for (const id of new Set([...sorted, ...Object.keys(all)]))
			if (all[id]) out.push(place(all[id]))
	} catch {}
	return out
}

export function placeName(id: string): string {
	if (id === DMS) return 'Direct messages'
	try {
		return S()?.GuildStore?.getGuild?.(id)?.name ?? 'A server you left'
	} catch {
		return id
	}
}

/** Until 1.1.0 single channels were listed by ID: each becomes its server, once Discord knows it. */
export function channelsToServers(storage: JsonStorage<Settings>): void {
	const settings = storage.cache as Partial<Settings> | undefined
	for (const [from, to] of [
		['revChannels', 'servers'],
		['sendChannels', 'sendServers'],
	] as const) {
		const old = settings?.[from]
		if (!Array.isArray(old) || !old.length) continue
		const found = old.flatMap(id => placeOf(id) ?? [])
		if (!found.length) continue
		void storage.set({
			[to]: [...new Set([...(settings?.[to] ?? []), ...found])],
			[from]: [],
		})
	}
}
