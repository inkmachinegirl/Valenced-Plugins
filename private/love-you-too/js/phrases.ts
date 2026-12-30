/** Which messages are someone telling you they love you. No Discord in here, so it can be tested. */

export type Said = 'ily' | 'love'

/** Words that may come before "love you" when there's no "i" ("aww love you", "goodnight love you"). */
const BEFORE =
	/^(aw+|omg|ok|okay|and|n|so|well|hey|hi|hii+|baby|babe|bby|bye|cya|gn|gm|good|night|goodnight|goodmorning|morning|lol|lmao|haha+|hehe+|yes|yeah|yay|thanks|thank|you|ty|tysm|really|just|always|forever|still|pls|please|also|btw|honestly|mwah|we|sleep|sweet|dreams|well|take|care)$/
/** Words that may sit between "i" and "love". */
const MIDDLE =
	/^(really|do|just|so|will|always|still|also|truly|honestly|fucking|freaking|genuinely|actually|love|low|key|lowkey|highkey|literally)$/
/** Anywhere in the message, these mean it isn't simply that. */
const NOT =
	/\b(not|dont|don't|do not|didnt|didn't|doesnt|doesn't|never|cant|can't|wont|won't|wouldnt|wouldn't|no longer|anymore|used to|if|but|hate|sorry|unless|pretend|would|should|could|id|i'd|he|she|they|him|her|them|who|why|said|says|say)\b/

const isLove = (w: string) => /^(l+o+v+e+|l+u+v+)$/.test(w)
const isYou = (w: string) => /^(y+o+u+|u+|y+a+)$/.test(w)
const isIly = (w: string) => /^i+l+y+(s+m+)?$/.test(w)
/** "i love you too", "more", "2": an answer, not the start of one. "to" is "love you to come". */
const ANSWER = /^(to+|two|2|more|most|back|for|when|bcs|because|cuz)$/

export function whatTheySaid(content: string): Said | undefined {
	const text = content
		.toLowerCase()
		.replace(/’/g, "'")
		// Links, mentions and custom emoji.
		.replace(/https?:\/\/\S+|<[^>]*>/g, ' ')
	// Quoting someone, or asking.
	if (/^\s*>/m.test(text) || text.includes('?')) return undefined
	if (NOT.test(text)) return undefined
	const words = text
		.replace(/[^a-z0-9'\u00c0-\u1fff\u3040-\uabff]+/g, ' ')
		.trim()
		.split(/\s+/)
	if (words.length > 10) return undefined

	const at = words.findIndex(isIly)
	if (at >= 0) return after(words, at + 1) ? 'ily' : undefined

	for (let i = 0; i < words.length - 1; i++) {
		if (!isLove(words[i]) || !isYou(words[i + 1])) continue
		if (!after(words, i + 2)) return undefined
		const before = words.slice(0, i)
		const me = before.map(w => /^i+$/.test(w)).lastIndexOf(true)
		const ok =
			me >= 0
				? before.slice(me + 1).every(w => MIDDLE.test(w))
				: before.every(w => BEFORE.test(w))
		return ok ? 'love' : undefined
	}
	return undefined
}

/** A few words may follow (a name, "so much", "sm"), but not an answer or a whole other thought. */
function after(words: string[], from: number): boolean {
	const rest = words.slice(from)
	return rest.length <= 4 && !rest.some(w => ANSWER.test(w))
}
