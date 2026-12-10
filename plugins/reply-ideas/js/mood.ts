/**
 * Reads the mood of a message from its words, emoji and punctuation. Offline and instant: weighted
 * patterns per mood, summed; the strongest moods come first.
 */

export type MoodId =
	| 'hi'
	| 'bye'
	| 'howareyou'
	| 'wyd'
	| 'question'
	| 'thanks'
	| 'sorry'
	| 'sad'
	| 'happy'
	| 'excited'
	| 'angry'
	| 'stressed'
	| 'tired'
	| 'bored'
	| 'love'
	| 'compliment'
	| 'funny'
	| 'invite'
	| 'sick'
	| 'share'
	| 'agree'
	| 'neutral'

export type Valence = 'pos' | 'neg' | 'q' | 'neu'

export interface Mood {
	id: MoodId
	label: string
	emoji: string
	valence: Valence
}

export const MOODS: Mood[] = [
	{ id: 'hi', label: 'Greeting', emoji: '👋', valence: 'neu' },
	{ id: 'bye', label: 'Bye / night', emoji: '🌙', valence: 'neu' },
	{ id: 'howareyou', label: 'How are you', emoji: '🙂', valence: 'q' },
	{ id: 'wyd', label: 'What you doing', emoji: '👀', valence: 'q' },
	{ id: 'question', label: 'Question', emoji: '❓', valence: 'q' },
	{ id: 'thanks', label: 'Thanks', emoji: '🙏', valence: 'pos' },
	{ id: 'sorry', label: 'Apology', emoji: '😔', valence: 'neg' },
	{ id: 'sad', label: 'Sad', emoji: '😢', valence: 'neg' },
	{ id: 'happy', label: 'Good news', emoji: '😊', valence: 'pos' },
	{ id: 'excited', label: 'Excited', emoji: '🤩', valence: 'pos' },
	{ id: 'angry', label: 'Annoyed', emoji: '😠', valence: 'neg' },
	{ id: 'stressed', label: 'Stressed', emoji: '😰', valence: 'neg' },
	{ id: 'tired', label: 'Tired', emoji: '😴', valence: 'neg' },
	{ id: 'bored', label: 'Bored', emoji: '🥱', valence: 'neu' },
	{ id: 'love', label: 'Affection', emoji: '🥰', valence: 'pos' },
	{ id: 'compliment', label: 'Compliment', emoji: '💖', valence: 'pos' },
	{ id: 'funny', label: 'Joke', emoji: '😂', valence: 'pos' },
	{ id: 'invite', label: 'Plans / invite', emoji: '🎮', valence: 'q' },
	{ id: 'sick', label: 'Sick', emoji: '🤒', valence: 'neg' },
	{ id: 'share', label: 'Shared something', emoji: '🔗', valence: 'neu' },
	{ id: 'agree', label: 'Agreeing', emoji: '👍', valence: 'neu' },
	{ id: 'neutral', label: 'Anything', emoji: '💬', valence: 'neu' },
]

export const moodById = (id: string): Mood =>
	MOODS.find(m => m.id === id) ?? MOODS[MOODS.length - 1]

type Rule = [RegExp, number]

/** Word patterns, tested on folded text (lowercase, no accents, fancy letters made plain). */
const W = (body: string) =>
	new RegExp(`(?:^|[^a-z0-9'])(?:${body})(?![a-z0-9])`)

const RULES: Record<Exclude<MoodId, 'neutral' | 'share'>, Rule[]> = {
	hi: [
		[
			W(
				'hi+|hey+|hello+|heya|hiya|helo|hai|yo+|howdy|good morning|gm|mornin[g]?|good afternoon|good evening',
			),
			2,
		],
	],
	bye: [
		[
			W(
				'bye+|byee+|goodnight|good night|gn|gnight|night night|nini|cya|see ya|see you|ttyl|gtg|g2g|gotta go|sleep well|sweet dreams|going to (bed|sleep)|heading (out|off)',
			),
			3,
		],
	],
	howareyou: [
		[
			W(
				"how (are|r) (you|u|ya)|hru|how have (you|u) been|how('s| is| was) (your|ur) day|how('s| is) it going|how you doing|how u doing|(you|u) (good|ok|okay|alright)\\??|you doing (ok|okay|alright)",
			),
			4,
		],
	],
	wyd: [
		[
			W(
				"wyd|wbu|hbu|what (are|r) (you|u) doing|whatcha doing|what (are )?(you|u) up to|what'?s up|wassup|whats good|sup",
			),
			4,
		],
	],
	question: [],
	thanks: [
		[
			W(
				'thanks?|thx|thnx|ty|tysm|tyvm|thank (you|u)|appreciate (it|you|u)|you saved me|lifesaver',
			),
			4,
		],
	],
	sorry: [
		[
			W('sorry|sry|soz|my bad|mb|apologi[sz]e|forgive me|i messed up|my fault'),
			4,
		],
	],
	sad: [
		[
			W(
				'sad|crying|cried|cry|depressed|depressing|lonely|alone|hurt|heartbroken|broke up|miss (him|her|them)|upset|down bad|feel(ing)? (bad|awful|terrible|horrible|like shit|empty)|worst day|ugh+|sigh|lost my|passed away|died|not okay|not ok|i give up|hate my life',
			),
			3,
		],
		[/[😢😭☹🙁😞😔💔🥲😿😟😓]/u, 2],
	],
	happy: [
		[
			W(
				'happy|glad|yay+|great news|good news|got (the|a|my) (job|offer|place)|passed (my|the|it|our|all)|i passed|i won|we won|finally|proud|best day|so good|it worked|nailed it|aced',
			),
			3,
		],
		[/[😊😄😁🥳🎉✨☺😃🙌]/u, 2],
	],
	excited: [
		[
			W(
				"omg+|oh my god|can'?t wait|so excited|excited|hyped|lets go+|let'?s go+|yes+s|no way|guess what|i'm so (happy|excited)",
			),
			3,
		],
		[/!{2,}/, 1],
		[/[🤩😆🔥⚡💥]/u, 2],
	],
	angry: [
		[
			W(
				'angry|mad|pissed|annoy(ed|ing)|i hate|hate (this|it|them|him|her)|wtf|stfu|furious|so done|fed up|ffs|irritat(ed|ing)|ugh+ (this|they|he|she)|bullshit|ridiculous|unbelievable',
			),
			3,
		],
		[/[😠😡🤬🙄💢😤]/u, 2],
	],
	stressed: [
		[
			W(
				"stress(ed|ful)?|anxious|anxiety|panic(king)?|overwhelm(ed|ing)?|exams?|deadline|so much (work|homework|to do)|worried|nervous|scared|freaking out|can'?t do this",
			),
			3,
		],
		[/[😰😥😬😱😨]/u, 2],
	],
	tired: [
		[
			W(
				"tired|sleepy|exhausted|no sleep|can'?t sleep|insomnia|drained|need (a )?nap|barely awake|so done|long day|dead tired|eepy",
			),
			3,
		],
		[/[😴🥱💤😪]/u, 2],
	],
	bored: [
		[W("bored|boring|nothing to do|so bored|entertain me|i'?m bored"), 4],
		[/🥱/u, 1],
	],
	love: [
		[
			W(
				'love (you|u|ya)|ily+|ilysm|miss (you|u|ya)|luv (you|u)|xoxo|<3|you mean (a lot|so much|everything)|my (bestie|bff|love)',
			),
			4,
		],
		[/<3/, 2],
		[/[❤💕💖🥰😘💗💞💓💘😍]/u, 2],
	],
	compliment: [
		[
			W(
				"(you'?re|you are|ur|u r|youre) (so |really |very )?(cute|pretty|beautiful|smart|funny|amazing|awesome|the best|cool|sweet|kind|talented|gorgeous|adorable)|love (your|ur) (pfp|avatar|art|outfit|voice|hair|style)|nice (pfp|avatar|art|outfit)|(you|u) look (good|great|amazing|cute)",
			),
			5,
		],
	],
	funny: [
		[
			W(
				"lol+|lmao+|lmfao|haha+|hehe+|ahah+|rofl|i'?m dead|im dead|dead|crying laughing|bruh",
			),
			3,
		],
		[/(ha){2,}|(he){2,}|(ja){2,}/, 2],
		[/[😂🤣💀😹😆]/u, 3],
	],
	invite: [
		[
			W(
				"wanna|want to (play|come|hang|go|call|watch)|down to|you down|u down|let'?s (play|go|hang|call|watch|vc)|(are )?(you|u) free|join (me|us)|come (over|play|with)|play (with|something)|call\\??|vc\\??|hop on|get on|hang out",
			),
			4,
		],
	],
	sick: [
		[
			W(
				'sick|ill|fever|flu|covid|a cold|headache|migraine|throwing up|threw up|nauseous|doctor|hospital|feel(ing)? sick|stomach ache',
			),
			4,
		],
		[/[🤒🤢🤧😷🤮]/u, 3],
	],
	agree: [
		[
			/^(yes|yeah|yep|yup|true|exactly|fr|real|same|agreed|right|ok|okay|k|kk|sure|bet|facts|ikr|definitely|totally)[\s!.?]*$/,
			3,
		],
	],
}

/** Lowercase, accents dropped, fancy/fullwidth letters folded to plain ones. */
export function fold(text: string): string {
	let s = String(text ?? '')
	try {
		s = s.normalize('NFKD')
	} catch {}
	return s.replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/** Words a question starts with (only at the very start of the message). */
const QUESTION_START =
	/^(do|does|did|can|could|would|will|should|is|are|was|were|have|has|why|what|when|where|who|which|how|wanna)(?![a-z0-9])/

export interface Reading {
	/** Moods found, strongest first; `neutral` when nothing stands out. */
	moods: MoodId[]
	scores: Partial<Record<MoodId, number>>
}

/** The moods of [text]. [extra]: attachments, links or stickers came with it. */
export function readMood(text: string, extra = false): Reading {
	const raw = String(text ?? '')
	const folded = fold(raw).trim()
	const scores: Partial<Record<MoodId, number>> = {}
	const add = (id: MoodId, n: number) => {
		scores[id] = (scores[id] ?? 0) + n
	}
	for (const [id, rules] of Object.entries(RULES) as [MoodId, Rule[]][])
		for (const [re, weight] of rules) {
			const target = re.unicode ? raw : folded
			if (re.test(target)) add(id, weight)
		}
	// A question: "?" at the end, or starting like one. Weaker than the specific kinds.
	const asks =
		/\?\s*\S{0,3}\s*$/.test(raw) || QUESTION_START.test(folded)
	if (asks && !scores.howareyou && !scores.wyd && !scores.invite)
		add('question', /\?/.test(raw) ? 2 : 1)
	// SHOUTING with letters: excitement, or anger if anger words are there.
	const letters = raw.replace(/[^A-Za-z]/g, '')
	if (letters.length >= 6 && letters === letters.toUpperCase())
		add(scores.angry ? 'angry' : 'excited', 2)
	// A link or picture: "shared something", strongest when it came with little or no text.
	if (extra || /https?:\/\//.test(raw))
		add('share', raw.replace(/https?:\/\/\S+/g, '').trim() ? 1 : 3)
	const moods = (Object.entries(scores) as [MoodId, number][])
		.filter(([, n]) => n > 0)
		.sort((a, b) => b[1] - a[1])
		.map(([id]) => id)
	return { moods: moods.length ? moods : ['neutral'], scores }
}
