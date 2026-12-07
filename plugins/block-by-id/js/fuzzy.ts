/**
 * Loose matching for the People filter: capitals, accents and symbols don't matter, words can be
 * partial and in any order, and as a last resort the letters only have to come in order
 * ("cl srv" finds "Cool Server").
 */

/** Lowercase, accents removed, anything but letters and digits made a space. */
export function normalize(text: string): string {
	let s = text.toLowerCase()
	try {
		s = s.normalize('NFKD').replace(/[̀-ͯ]/g, '')
	} catch {}
	// Letters beyond ASCII (other scripts) are kept; punctuation, symbols and emoji aren't.
	return s.replace(/[^a-z0-9À-ɏͰ-῿぀-鿿가-힯]+/g, ' ').trim()
}

/** Whether the letters of [needle] come in order in [hay]. */
function inOrder(needle: string, hay: string): boolean {
	let i = 0
	for (const ch of hay)
		if (ch === needle[i] && ++i === needle.length) return true
	return needle.length === 0
}

/**
 * How well [query] (normalized) matches [fields] (normalized): 0 the same, 1 the start of one,
 * 2 inside one, 3 every word starts a word of one, 4 every word is somewhere across them,
 * 5 the letters come in order; -1 no match.
 */
export function matchScore(query: string, fields: string[]): number {
	if (!query) return 0
	const words = query.split(' ')
	let best = -1
	const better = (score: number) => {
		if (best < 0 || score < best) best = score
	}
	for (const f of fields) {
		if (!f) continue
		if (f === query) return 0
		if (f.startsWith(query)) better(1)
		else if (f.includes(query)) better(2)
		else {
			const tokens = f.split(' ')
			if (words.every(w => tokens.some(t => t.startsWith(w)))) better(3)
		}
	}
	if (best >= 0) return best
	const all = fields.join(' ')
	if (words.every(w => all.includes(w))) return 4
	const compact = query.replace(/ /g, '')
	if (
		compact.length >= 3 &&
		fields.some(f => inOrder(compact, f.replace(/ /g, '')))
	)
		return 5
	return -1
}
