/**
 * Keyword matching. A keyword is one of:
 * - a word or phrase: matched as whole words, ignoring case, accents and look-alike letters
 *   (fullwidth or "fancy" Unicode letters fold to plain ones), e.g. `free nitro`;
 * - with `*` as a wildcard: `scam*` also matches "scammer", `*coin` matches "bitcoin";
 * - `/regex/` for anything else (case is ignored).
 * With "Match parts of words" on, plain keywords match inside words too.
 */

export interface Compiled {
	keyword: string
	test(text: string, folded: string): boolean
}

export interface Hit {
	keyword: string
}

/** What separates words: spaces, punctuation and emoji. Everything else counts as a letter. */
const SEP =
	'[\\s!-/:-@\\[-`{-~\\u00a0-\\u00bf\\u2000-\\u206f\\u2190-\\u2bff\\u3000-\\u303f\\ud83c-\\ud83e\\udc00-\\udfff]'

/** Combining accents, left over once NFKD splits "é" into "e" + accent. */
const MARKS = /[\u0300-\u036f]/g
/** Soft hyphen, zero-width spaces and joiners, direction marks, BOM: used to split up words. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g

/** Lowercase, without accents or invisible characters, with fancy letters folded to plain ones. */
export function fold(text: string): string {
	let s = String(text ?? '')
	try {
		s = s.normalize('NFKD')
	} catch {}
	return s.replace(MARKS, '').replace(INVISIBLE, '').toLowerCase()
}

const escapeRegex = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

/** One keyword as a matcher, or a reason it can't be used. */
export function compileOne(
	keyword: string,
	partial: boolean,
): Compiled | string {
	const raw = keyword.trim()
	if (!raw) return 'Empty'
	const rx = /^\/([\s\S]+)\/([a-z]*)$/.exec(raw)
	if (rx) {
		try {
			const re = new RegExp(rx[1], `${rx[2].replace(/[gyi]/g, '')}i`)
			return {
				keyword: raw,
				test: (text, folded) => re.test(text) || re.test(folded),
			}
		} catch (e) {
			return `Not a valid regex: ${(e as Error)?.message ?? e}`
		}
	}
	const word = fold(raw).replace(/\s+/g, ' ')
	if (!word.replace(/\*/g, '').trim()) return 'Needs at least one letter'
	const body = word
		.split('*')
		.map(part => escapeRegex(part).replace(/ /g, '\\s+'))
		.join('\\S*')
	const left = partial || word.startsWith('*') ? '' : `(?:^|${SEP})`
	const right = partial || word.endsWith('*') ? '' : `(?=$|${SEP})`
	const re = new RegExp(`${left}${body}${right}`)
	return { keyword: raw, test: (_text, folded) => re.test(folded) }
}

export interface Matcher {
	/** The first keyword found in [text], if any. */
	find(text: unknown): string | undefined
	/** Keywords that couldn't be used, with why. */
	errors: { keyword: string; error: string }[]
	size: number
}

export function compile(keywords: string[], partial: boolean): Matcher {
	const list: Compiled[] = []
	const errors: Matcher['errors'] = []
	for (const k of keywords) {
		const c = compileOne(k, partial)
		if (typeof c === 'string') errors.push({ keyword: k, error: c })
		else list.push(c)
	}
	return {
		errors,
		size: list.length,
		find(text) {
			if (typeof text !== 'string' || !text || !list.length) return undefined
			const folded = fold(text)
			for (const c of list) {
				try {
					if (c.test(text, folded)) return c.keyword
				} catch {}
			}
			return undefined
		},
	}
}

/** A short one-line excerpt of [text] for the prompt and the log. */
export function snippet(text: string, max = 160): string {
	const s = String(text ?? '')
		.replace(/\s+/g, ' ')
		.trim()
	return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
