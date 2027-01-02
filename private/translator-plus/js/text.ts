/** What is worth translating, and what to show for it. No Discord in here, so it can be tested. */

/** Links (GIFs and pictures are sent as one), mentions, custom emoji and code. */
const NOT_WORDS = /https?:\/\/\S+|<[^>\s]+>|```[\s\S]*?```|`[^`]*`/g

/** Whether there are any words left once links, mentions, emoji, numbers and signs are gone. */
export function hasWords(text: string | undefined): boolean {
	const rest = (text ?? '').replace(NOT_WORDS, ' ')
	// A letter of any alphabet has an upper and lower case, or sits past the signs (CJK, Arabic…).
	for (const c of rest)
		if (
			c.toLowerCase() !== c.toUpperCase() ||
			/[\u0590-\u1fff\u3040-\ud7ff\uf900-\ufdff]/.test(c)
		)
			return true
	return false
}

const base = (code: string) => code.toLowerCase().split('-')[0]
const plain = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim()

/** The text to show, or undefined when it already was in that language. */
export function shownText(
	original: string,
	result: { text: string; detected?: string },
	source: string,
	target: string,
	replaceOriginal: boolean,
): string | undefined {
	if (!result.text.trim() || plain(result.text) === plain(original))
		return undefined
	if (
		source === 'auto' &&
		result.detected &&
		base(result.detected) === base(target) &&
		base(target) !== 'zh'
	)
		return undefined
	return replaceOriginal ? result.text : `${original}\n\n${result.text}`
}

/**
 * Embeds as Discord's store keeps them have `srcIsAnimated` on every picture. The ones in a message
 * straight from the server don't, and the chat shows "Something went wrong here" if they get in.
 */
export function embedsAreReady(embeds: unknown): embeds is unknown[] {
	return (
		Array.isArray(embeds) &&
		embeds.every(embed =>
			[
				embed?.image,
				embed?.thumbnail,
				embed?.video,
				...(Array.isArray(embed?.images) ? embed.images : []),
			].every(media => !media || typeof media.srcIsAnimated === 'boolean'),
		)
	)
}
