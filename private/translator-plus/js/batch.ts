import { keepLineStarts } from './text'
import { translateText } from './translator'
import type { TranslationProvider } from './types'

/**
 * Many messages in one request, and the right language for short ones. On its own, "tak" is taken
 * for Indonesian and "kurwa" for Shona; told that the chat is in Polish, both come out right.
 */

export interface Translated {
	text: string
	detected?: string
}

const URL =
	'https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&dt=t'
const MAX_TEXTS = 40
const MAX_LETTERS = 4000
/** Without Google's batches each message is a request of its own: only the newest ones. */
const MAX_SINGLE = 15

async function google(
	texts: string[],
	source: string,
	target: string,
): Promise<Translated[]> {
	const response = await fetch(
		`${URL}&sl=${encodeURIComponent(source)}&tl=${encodeURIComponent(target)}`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: texts.map(text => `q=${encodeURIComponent(text)}`).join('&'),
		},
	)
	if (!response.ok) throw new Error(`Google answered ${response.status}`)
	const data: unknown = await response.json()
	if (!Array.isArray(data) || data.length !== texts.length)
		throw new Error('Google sent an answer of another shape')
	// [text, language] with auto-detect, only the text with a fixed language.
	return data.map((item, i) => {
		const [text, detected] = Array.isArray(item) ? item : [item]
		if (typeof text !== 'string') throw new Error('Google sent no text')
		return {
			text: keepLineStarts(texts[i], text),
			detected: typeof detected === 'string' ? detected : undefined,
		}
	})
}

function chunks(texts: string[]): string[][] {
	const out: string[][] = []
	let size = 0
	for (const text of texts) {
		const last = out.at(-1)
		if (!last || last.length >= MAX_TEXTS || size + text.length > MAX_LETTERS) {
			out.push([text])
			size = text.length
		} else {
			last.push(text)
			size += text.length
		}
	}
	return out
}

/** One answer per text, in order; undefined for those left out. Newest texts are last. */
async function ask(
	provider: TranslationProvider,
	texts: string[],
	source: string,
	target: string,
): Promise<(Translated | undefined)[]> {
	if (provider === 'google')
		try {
			const out: Translated[] = []
			for (const chunk of chunks(texts))
				out.push(...(await google(chunk, source, target)))
			return out
		} catch {}
	const skipped = Math.max(0, texts.length - MAX_SINGLE)
	const out: (Translated | undefined)[] = Array(skipped).fill(undefined)
	for (const text of texts.slice(skipped))
		out.push(await translateText(provider, text, source, target))
	return out
}

const base = (code: string) => code.toLowerCase().split('-')[0]
/** Letters in the words themselves, not in links, mentions or emoji. */
const letters = (text: string) =>
	text.replace(/https?:\/\/\S+|<[^>\s]+>/g, '').replace(/[^\p{L}]/gu, '').length

/** How much of each language was seen, by channel, and everywhere for a channel with too little. */
const seen = new Map<string, Map<string, number>>()
const EVERYWHERE = ''

function count(channelId: string, language: string, amount: number) {
	for (const key of [channelId, EVERYWHERE]) {
		const languages = seen.get(key) ?? new Map<string, number>()
		languages.set(language, (languages.get(language) ?? 0) + amount)
		seen.set(key, languages)
	}
}

/** The language a channel is mostly written in besides [target], if enough was seen to tell. */
export function mainLanguage(channelId: string, target: string) {
	for (const key of [channelId, EVERYWHERE]) {
		const languages = [...(seen.get(key) ?? [])]
		const others = languages
			.filter(([language]) => base(language) !== base(target))
			.sort((a, b) => b[1] - a[1])
		const [best] = others
		if (!best || best[1] < 20) continue
		const inTarget = languages.find(([l]) => base(l) === base(target))?.[1] ?? 0
		return { language: best[0], most: best[1] > inTarget }
	}
	return undefined
}

export function forgetLanguages() {
	seen.clear()
}

/** One text in any language, for something outside a chat. */
export async function translateOne(
	provider: TranslationProvider,
	text: string,
	target: string,
): Promise<Translated | undefined> {
	return (await ask(provider, [text], 'auto', target))[0]
}

/** Long enough for its detected language to be believed. */
const isLong = (text: string) => letters(text) >= 12

export async function translateAll(
	channelId: string,
	provider: TranslationProvider,
	texts: string[],
	source: string,
	target: string,
): Promise<(Translated | undefined)[]> {
	const results = await ask(provider, texts, source, target)
	if (source !== 'auto') return results
	results.forEach((result, i) => {
		if (result?.detected && isLong(texts[i]))
			count(channelId, result.detected, letters(texts[i]))
	})
	const main = mainLanguage(channelId, target)
	if (!main) return results
	// Short ones taken for some third language, or for English in a chat that mostly isn't.
	const unsure = results.flatMap((result, i) => {
		if (!result?.detected || isLong(texts[i])) return []
		const detected = base(result.detected)
		if (detected === base(main.language)) return []
		return detected !== base(target) || main.most ? [i] : []
	})
	if (!unsure.length) return results
	try {
		const again = await ask(
			provider,
			unsure.map(i => texts[i]),
			main.language,
			target,
		)
		unsure.forEach((i, n) => {
			if (again[n])
				results[i] = { text: again[n].text, detected: main.language }
		})
	} catch {}
	return results
}
