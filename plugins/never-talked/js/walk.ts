import { Dispatcher } from '@valenced/discord/common/flux'

/**
 * Loads a big member list piece by piece while it is read (open, or read in the background while
 * you chat) in "only people who talked" mode, so
 * everyone gets checked, not only the ~100 people Discord loads where you are. It asks Discord
 * for the next 200 rows the way the list does when you scroll (GUILD_SUBSCRIPTIONS_CHANNEL,
 * actions/GuildSubscriptionsActionCreators.tsx), only once the rows already loaded are checked,
 * and at most every 20 seconds (5 when everyone loaded was already known). The top (0–99) stays loaded, like Discord does.
 */

const STEP_MS = 20_000
/** When everyone loaded is already known (after a restart, nothing to search): faster. */
const QUICK_STEP_MS = 5000
const TICK_MS = 2500
/** The list counts as closed when Discord hasn't read it for this long. */
const CLOSED_MS = 10_000
/** Rows asked for at a time (Discord's ranges are 100 rows). */
const RANGE = 100

interface Walk {
	channelId: string
	next: number
	total: number
	seenAt: number
	steppedAt: number
}

export const walkStatus = { loadedUpTo: 0, total: 0 }

/**
 * `poke` asks Discord to read the member list again (only an open list does), so a quiet open
 * list still counts as open.
 */
export function createWalker(
	waiting: (guildId: string) => number,
	poke: () => void,
) {
	const walks = new Map<string, Walk>()
	let timer: any

	function tick() {
		const now = Date.now()
		if ([...walks.values()].some(w => now - w.seenAt >= TICK_MS)) poke()
		for (const [guildId, w] of walks) {
			if (now - w.seenAt > CLOSED_MS) {
				walks.delete(guildId)
				continue
			}
			if (w.next >= w.total) continue
			const left = waiting(guildId)
			// Still checking the people loaded: don't load more yet.
			if (left > 15) continue
			if (now - w.steppedAt < (left === 0 ? QUICK_STEP_MS : STEP_MS)) continue
			const ranges = [[0, RANGE - 1]]
			for (let i = 0; i < 2 && w.next + i * RANGE < w.total; i++)
				ranges.push([w.next + i * RANGE, w.next + (i + 1) * RANGE - 1])
			try {
				;(Dispatcher as any).dispatch({
					type: 'GUILD_SUBSCRIPTIONS_CHANNEL',
					guildId,
					channelId: w.channelId,
					ranges,
				})
			} catch {}
			w.next += 2 * RANGE
			w.steppedAt = now
			walkStatus.loadedUpTo = Math.min(w.next, w.total)
			walkStatus.total = w.total
		}
		if (!walks.size) {
			clearInterval(timer)
			timer = undefined
		}
	}

	return {
		/** The member list of this server is being read (it's open). */
		open(guildId: string, channelId: string, total: number) {
			const w = walks.get(guildId)
			if (w && w.channelId === channelId) {
				w.seenAt = Date.now()
				w.total = total
			} else
				walks.set(guildId, {
					channelId,
					next: RANGE,
					total,
					seenAt: Date.now(),
					steppedAt: Date.now(),
				})
			if (!timer) timer = setInterval(tick, TICK_MS)
		},
		stop() {
			clearInterval(timer)
			timer = undefined
			walks.clear()
		},
	}
}
