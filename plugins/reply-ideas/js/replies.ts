import { moodById } from './mood'
import type { MoodId, Valence } from './mood'

/**
 * Reply ideas by tone and mood. Each tone has general lines for upbeat, down, question and
 * neutral messages; most moods add lines of their own. `{name}` becomes the other person's name.
 * Lines are separated by `|`.
 */

export type ToneId =
	| 'friendly'
	| 'supportive'
	| 'funny'
	| 'chill'
	| 'neutral'
	| 'cold'
	| 'distant'
	| 'bored'
	| 'needy'
	| 'hyped'
	| 'sarcastic'
	| 'polite'
	| 'flirty'
	| 'dramatic'
	| 'cat'

export interface Tone {
	id: ToneId
	label: string
	emoji: string
}

export const TONES: Tone[] = [
	{ id: 'friendly', label: 'Friendly', emoji: '😊' },
	{ id: 'supportive', label: 'Supportive', emoji: '🫂' },
	{ id: 'funny', label: 'Funny', emoji: '😂' },
	{ id: 'chill', label: 'Chill', emoji: '😎' },
	{ id: 'neutral', label: 'Neutral', emoji: '😐' },
	{ id: 'cold', label: 'Cold', emoji: '🧊' },
	{ id: 'distant', label: 'Distant', emoji: '🌫️' },
	{ id: 'bored', label: 'Bored', emoji: '🥱' },
	{ id: 'needy', label: 'Needy', emoji: '🥺' },
	{ id: 'hyped', label: 'Hyped', emoji: '🔥' },
	{ id: 'sarcastic', label: 'Sarcastic', emoji: '🙃' },
	{ id: 'polite', label: 'Polite', emoji: '🎩' },
	{ id: 'flirty', label: 'Flirty', emoji: '😏' },
	{ id: 'dramatic', label: 'Dramatic', emoji: '🎭' },
	{ id: 'cat', label: 'Cat', emoji: '🐱' },
]

type Lines = Partial<Record<ToneId, string>>

const GENERAL: Record<ToneId, Record<Valence, string>> = {
	friendly: {
		pos: "omg yay!! 🥳|that's so good to hear|love that for you",
		neg: "aw no :( you ok?|that sucks, i'm sorry|i'm here if you need me",
		q: 'hmm good question|yeah i think so!|not sure tbh, what do you think?',
		neu: 'haha yeah|oh nice|fair enough',
	},
	supportive: {
		pos: "i'm really happy for you 💛|you deserve this|proud of you",
		neg: "i'm here for you, always|that sounds really hard. want to talk about it?|go easy on yourself, okay? 💛",
		q: "whatever you decide, i've got your back|let's figure it out together|take your time",
		neu: "i'm here if you need anything|thanks for telling me 💛|always happy to hear from you",
	},
	funny: {
		pos: "WE LOVE TO SEE IT|this calls for a celebration (i'm already dancing)|certified W moment",
		neg: "who do i need to fight|sending an emergency cat 🐈|that's illegal, i'm calling the internet police",
		q: 'the answer is yes. what was the question|ask me again after snacks|my lawyer says no comment',
		neu: 'real|lmaooo|ok but why is this so me',
	},
	chill: {
		pos: 'nice nice|ayy good stuff|love it',
		neg: "damn, that's rough|ah that sucks|it'll sort itself out",
		q: 'eh, could be|idk, whatever works|sure why not',
		neu: 'fair|yeah yeah|all good',
	},
	neutral: {
		pos: "that's good|nice to hear|okay, good",
		neg: "that's unfortunate|i see, sorry to hear that|okay, hope it gets better",
		q: 'not sure|possibly|let me check',
		neu: 'okay|i see|alright',
	},
	cold: {
		pos: 'ok|cool.|good for you',
		neg: 'ok.|that happens|noted',
		q: 'no|maybe|idk',
		neu: 'k|ok|mhm',
	},
	distant: {
		pos: "oh nice|ah, good for you|that's cool",
		neg: 'ah, that sucks|hm, sorry|hope it works out',
		q: "not sure, we'll see|maybe another time|i'll let you know",
		neu: 'ah ok|hm, i see|yeah',
	},
	bored: {
		pos: 'cool i guess|nice ig|oh. yay',
		neg: 'damn|rip|that sucks i guess',
		q: 'idk|whatever|probably',
		neu: 'mhm|lol ok|cool',
	},
	needy: {
		pos: 'omg tell me EVERYTHING 🥺|yay!! but also talk to me more|can we celebrate together pls 🥺',
		neg: "nooo come here 🥺 let me help|talk to me, i'm not going anywhere|please don't go quiet on me 🥺",
		q: "only if you stay and talk to me 🥺|yes if it means more time with you|whatever you want, just don't leave 🥺",
		neu: 'hiii talk to me more 🥺|why do you reply so slow 😭|i missed you',
	},
	hyped: {
		pos: "LET'S GOOOO 🔥🔥|YESSSS THAT'S HUGE|NO WAY!!! i'm so hyped",
		neg: "nah we're bouncing back from this 💪|comeback arc starts now|we move!! next one's yours",
		q: "YES. 100%. absolutely|bet!! let's do it|ofc!!",
		neu: "YOOO|LET'S GO|real!!",
	},
	sarcastic: {
		pos: "wow, look at you, so impressive 🙄|oh great, now you'll never shut up about it|congrats i guess, nerd",
		neg: 'wow, what a shocking turn of events|tragic. truly. anyway|who could have possibly seen that coming',
		q: 'let me consult my crystal ball|obviously. duh|wow, what a question',
		neu: 'fascinating|wow. riveting|groundbreaking stuff',
	},
	polite: {
		pos: "That's wonderful news, congratulations!|I'm very glad to hear that.|That's great, well done.",
		neg: "I'm sorry to hear that. Is there anything I can do?|That sounds difficult, I hope it improves soon.|Please take care of yourself.",
		q: "Good question, let me think about it.|I believe so, yes.|I'm not entirely sure, but I'll find out.",
		neu: 'Thank you for letting me know.|Understood.|Sounds good.',
	},
	flirty: {
		pos: 'you being happy is my favourite thing 😏|that smile must look good on you rn|cute. you, i mean',
		neg: "c'mere, i'll make it better 😏|whoever upset you clearly doesn't know what they're missing|you deserve a hug. i volunteer",
		q: 'only if you ask nicely 😏|for you? obviously|maybe. depends what i get',
		neu: "hey you 😏|you're cute when you text me|thinking about you btw",
	},
	dramatic: {
		pos: 'I AM SOBBING. THIS IS THE BEST DAY OF MY LIFE|someone call the news, history has been made|i need to sit down, this is too much joy',
		neg: "NO. I REFUSE TO ACCEPT THIS|the universe has betrayed us both|i'm writing a strongly worded letter to the sky",
		q: 'you DARE ask me such a thing??|the fate of the world rests on this answer|i need three to five business days to recover from this question',
		neu: "and that's on what??|the plot thickens|i'm literally on the floor",
	},
	cat: {
		pos: "mrrp!! that's amazing 😺|*happy tail swish*|purrrr i'm so happy for u",
		neg: '*curls up next to you* mrrp 🫂|meow… sending headbonks|*sits on your lap until it gets better*',
		q: 'mrrp? 🐱|*tilts head*|meow (yes)',
		neu: 'meow|mrrp :3|*blinks slowly*',
	},
}

const BY_MOOD: Partial<Record<MoodId, Lines>> = {
	hi: {
		friendly: "heyy!! how are you?|hiii {name} 👋|hey! what's up?",
		supportive: 'hey! so good to hear from you 💛',
		funny:
			'hello this is your daily reminder that i exist|oh no, they found me',
		chill: "yo|heyy what's good|sup",
		neutral: 'hi|hello',
		cold: 'hi.|hey',
		distant: 'hey|oh, hi',
		bored: 'hey|hi i guess',
		needy: 'HIII finally 🥺 i missed you|hi hi hi talk to me 🥺',
		hyped: 'HEYYY 🎉|YOOO {name}!!',
		sarcastic: 'oh look who remembered i exist',
		polite: 'Hello! How are you doing?|Hi, nice to hear from you.',
		flirty: 'well hello there 😏|hey you, was just thinking about you',
		dramatic: "THEY'RE ALIVE!!|after all these years… hello",
		cat: 'mrrp! hi :3|*headbonks you hello*',
	},
	bye: {
		friendly: 'byee talk soon!|night night! sleep well 🌙|see ya!',
		supportive: 'take care of yourself 💛|rest well, you deserve it',
		funny: 'no. you live here now|bye forever (see you in 5 min)',
		chill: 'later|cya|night',
		neutral: 'bye|goodnight',
		cold: 'bye.|ok bye',
		distant: 'bye|ok, later',
		bored: 'bye',
		needy: "noo don't go yet 🥺|already?? 🥺 text me when you wake up",
		hyped: 'BYEEE LOVE YOU',
		sarcastic: 'finally, peace and quiet',
		polite: 'Goodbye, take care!|Have a good night.',
		flirty: 'goodnight, dream of me 😏|sleep well cutie',
		dramatic: 'and so they leave me… alone… in the dark',
		cat: '*curls up* night night mrrp 🌙|meow bye :3',
	},
	howareyou: {
		friendly:
			"i'm good! hbu?|pretty good actually, you?|doing alright, how about you?",
		supportive: "i'm good! more importantly how are YOU?",
		funny:
			'physically here, mentally on a beach somewhere|thriving (lie)|running on snacks and vibes',
		chill: 'chillin, you?|eh not bad, you?',
		neutral: 'fine, you?|okay, and you?',
		cold: 'fine.|fine. you?',
		distant: 'okay i guess|fine, busy',
		bored: 'same as always|meh',
		needy: "better now that you're here 🥺|tired but you made it better",
		hyped: 'AMAZING!! you?',
		sarcastic: 'oh, just living the dream',
		polite: "I'm doing well, thank you! And you?",
		flirty: 'better now that you asked 😏',
		dramatic: "i'm surviving. barely. thanks for asking",
		cat: 'purring, thank u :3 u?',
	},
	wyd: {
		friendly: "not much! you?|just chilling, hbu?|nothing really, what's up?",
		funny:
			"staring at the ceiling, it's going great|professional procrastination",
		chill: 'nm just vibing|laying around lol',
		neutral: 'not much, you?',
		cold: 'nothing.|busy',
		distant: 'a few things, why?|busy rn',
		bored: 'literally nothing|dying of boredom',
		needy: 'waiting for you to text me 🥺|nothing, talk to me',
		hyped: 'gaming!! wanna join??',
		sarcastic: 'solving world hunger, obviously',
		polite: 'Not much at the moment, what about you?',
		flirty: 'thinking about you, obviously 😏',
		dramatic: 'contemplating the meaning of existence',
		cat: 'napping in a sunbeam 🐱|knocking things off tables',
	},
	question: {
		friendly:
			'ooh good question, let me think|yes!! i think so|hmm not sure, what do you think?',
		chill: 'prob yeah|idk tbh',
		cold: 'no.|no idea',
		polite: 'Let me check and get back to you.',
		cat: 'mrrp? *thinks*',
	},
	thanks: {
		friendly: 'np!! anytime|of course! 😊|happy to help!',
		supportive: 'always 💛|anytime, you know that',
		funny: "that'll be $5|i accept payment in snacks",
		chill: 'np|ofc|no worries',
		neutral: "you're welcome|no problem",
		cold: 'sure|yep',
		distant: 'yeah sure|np',
		bored: 'mhm',
		needy: 'anything for you 🥺|you owe me a call now 🥺',
		hyped: 'ANYTIME!!',
		sarcastic: "yes, i'm amazing, i know",
		polite: "You're very welcome!|My pleasure.",
		flirty: 'you can thank me later 😏|anything for you',
		dramatic: 'i live to serve',
		cat: '*purrs* np :3',
	},
	sorry: {
		friendly:
			"it's okay, really!|don't worry about it 😊|all good, no hard feelings",
		supportive:
			"it's okay, i'm not mad 💛|thank you for saying that, it means a lot",
		funny: "you're forgiven. this time 😤|apology accepted, pay me in memes",
		chill: "all good|nah you're fine",
		neutral: "it's fine|okay",
		cold: 'ok.|whatever',
		distant: "it's fine|okay",
		needy: "it's okay, just don't leave me again 🥺",
		sarcastic: 'wow, an apology, mark the calendar',
		polite: "Thank you for apologising, it's alright.",
		dramatic: 'i… forgive you. but i will never forget',
		cat: '*forgives you with a headbonk*',
	},
	sad: {
		friendly: "aw no, what happened?|i'm sorry :( wanna talk?|hey, you okay?",
		supportive:
			"i'm really sorry you're going through this. i'm here 💛|you don't have to go through it alone|that's so hard. take all the time you need",
		funny: "who hurt you. give me names|sending an emergency cat 🐈 (it's me)",
		chill: "damn, that's rough. you good?",
		cold: 'that sucks.',
		distant: 'oh, sorry',
		bored: 'damn',
		needy: 'noo come here 🥺 please talk to me',
		hyped: "nah we're turning this around, i got you 💪",
		polite: "I'm so sorry. Let me know if I can help.",
		flirty: "c'mere, let me fix that 🫂",
		dramatic: 'WHO DID THIS TO YOU',
		cat: '*curls up next to you* 🫂|*gentle headbonk*',
	},
	happy: {
		friendly: "omg yay!! 🥳|that's amazing, congrats!!|so happy for you!!",
		supportive: "you deserve this so much 💛|i'm so proud of you",
		funny: "W. massive W.|this calls for a party (i'm bringing chips)",
		chill: 'ayy nice one|good stuff',
		cold: 'good for you',
		needy: 'tell me everything!! 🥺',
		hyped: "LET'S GOOO 🔥|YESSS CONGRATS",
	},
	excited: {
		friendly: "omg yes!!|that's so exciting!!|wait tell me more!!",
		chill: 'yoo nice',
		cold: 'ok',
		bored: 'cool',
		hyped: "NO WAYYY|I'M SO HYPED FOR YOU",
		cat: '*zoomies*|mrrrp!!! :3',
	},
	angry: {
		friendly: "ugh that's so annoying|wtf?? what happened",
		supportive:
			"that sounds so frustrating, want to vent?|you have every right to be mad|i'm on your side",
		funny: "who do i need to fight|say the word and i'll throw hands",
		chill: "damn that's annoying|let it go, not worth it",
		cold: 'calm down|ok',
		distant: 'yikes',
		bored: 'eh',
		needy: "please don't be mad at me 🥺|are you mad at me?? 🥺",
		hyped: "LET'S GO GET THEM",
		sarcastic: 'wow, shocking, people being annoying',
		polite: "That sounds really frustrating, I'm sorry.",
		dramatic: 'THIS IS AN OUTRAGE',
		cat: '*hisses at whoever did this*|*fluffs up tail angrily*',
	},
	stressed: {
		friendly: "oh no, that's a lot|you've got this!!",
		supportive:
			"take a breath, one thing at a time 💛|you're doing better than you think|want help with any of it?",
		funny:
			'have you tried screaming into a pillow? 10/10|step 1: snacks. step 2: panic later',
		chill: "it'll be fine, take it easy|one step at a time",
		cold: "you'll manage",
		needy: 'take a break and talk to me 🥺',
		polite: 'That sounds like a lot, I hope it eases up soon.',
		cat: '*sits on your keyboard so you take a break*',
	},
	tired: {
		friendly: 'go get some sleep!!|aw rest up 😴|same honestly',
		supportive: 'please rest, you deserve it 💛|take care of yourself, okay?',
		funny: "sleep is just a free trial. take it|coffee's on me ☕",
		chill: 'go nap lol|mood',
		cold: 'then sleep',
		bored: 'same',
		needy: 'noo stay up a bit longer with me 🥺',
		flirty: "go to sleep, i'll be in your dreams 😏",
		cat: '*curls up for a nap with you* 😴|mrrp… sleepy',
	},
	bored: {
		friendly: "wanna do something?|let's play something!|same lol, wanna call?",
		funny: 'count the ceiling tiles, works every time|entertain me then',
		chill: 'same lol|wanna game?',
		cold: 'find something to do',
		needy: "talk to me then 🥺|i'm right here!! entertain meee",
		hyped: "LET'S DO SOMETHING!!",
		flirty: 'i can think of something fun 😏',
		cat: '*knocks a cup off the table for entertainment*',
	},
	love: {
		friendly: "aww 🥰|love you too!!|you're the best",
		supportive: 'you mean so much to me 💛',
		funny: 'i know 😌|ew feelings (love you too)',
		chill: 'love ya too',
		cold: 'ok.|yeah',
		distant: 'aw, thanks',
		needy: "love you more 🥺 don't leave|say it again 🥺",
		sarcastic: 'gross. (me too)',
		polite: 'That means a lot to me, thank you.',
		flirty: 'i know you do 😏|prove it',
		dramatic: 'MY HEART CANNOT HANDLE THIS',
		cat: '*purrs loudly*|*headbonks with love*',
	},
	compliment: {
		friendly: "aww thank you!! 🥰|stoppp you're too nice|you're sweet!!",
		funny: "i know, i'm amazing|finally someone noticed",
		chill: 'appreciate it|thanks',
		cold: 'thanks',
		distant: 'oh, thanks',
		needy: 'really?? 🥺 say more',
		sarcastic: "tell me something i don't know",
		polite: "Thank you, that's very kind of you.",
		flirty: "you're not so bad yourself 😏|keep talking 😏",
		cat: '*purrs smugly* :3',
	},
	funny: {
		friendly: "LMAOOO|i'm crying 😭|STOP 😂",
		funny: "i'm wheezing|this is my new personality",
		chill: 'lmao|lol real',
		cold: 'lol|ha',
		distant: 'haha',
		bored: 'lol',
		polite: "Haha, that's funny!",
		dramatic: "I'M ON THE FLOOR. CALL AN AMBULANCE",
		cat: '*laughs in meow* 😹',
	},
	invite: {
		friendly: "yes!! when?|sure, i'm down!|sounds fun, count me in!",
		funny: 'only if there are snacks',
		chill: "bet|sure i'm down|ye why not",
		cold: "no thanks|can't",
		distant: "maybe, i'll see|not sure i can",
		bored: 'i guess',
		needy: "YES finally 🥺 i'm so in",
		hyped: "LET'S GOOO I'M IN",
		sarcastic: "wow, i'm invited? honoured",
		polite:
			"I'd love to, thank you for inviting me!|Unfortunately I can't make it, but thanks for asking.",
		flirty: "it's a date then 😏",
		cat: "mrrp! i'll be there :3",
	},
	sick: {
		friendly: 'oh no!! feel better soon!|aw get well soon 🤒',
		supportive:
			'please rest and drink water 💛|let me know if you need anything',
		funny: 'have you tried not being sick|soup delivery incoming 🍲',
		chill: 'damn, rest up',
		cold: 'get better',
		needy: "noo i'll take care of you 🥺",
		polite: "I'm sorry you're unwell, I hope you feel better soon.",
		cat: '*lays on you like a warm blanket*',
	},
	share: {
		friendly: 'omg wait this is so cool|LMAO i love this|ooh let me see',
		funny: 'this is going in my saved folder',
		chill: 'nice|lol nice',
		cold: 'ok',
		bored: 'cool',
		hyped: 'YOOO this is sick',
		cat: '*paws at screen*',
	},
	agree: {
		friendly: 'right?!|exactly!!|yesss same',
		funny: "great minds think alike (we're geniuses)",
		chill: 'fr|real|yeah',
		cold: 'ok',
		polite: 'Agreed.',
		cat: 'mrrp (agreed)',
	},
}

const split = (s?: string) => (s ? s.split('|').filter(Boolean) : [])

/** Reply ideas for [mood] in [tone]: that mood's own first, then the tone's general ones. */
export function ideas(mood: MoodId, tone: ToneId, name?: string): string[] {
	const own = split(BY_MOOD[mood]?.[tone])
	const general = split(GENERAL[tone][moodById(mood).valence])
	const first = (name ?? '').trim().split(/\s+/)[0] ?? ''
	const out: string[] = []
	for (const line of [...own, ...general]) {
		const text = first
			? line.replace(/\{name\}/g, first)
			: line.replace(/ ?\{name\}/g, '')
		if (!out.includes(text)) out.push(text)
	}
	return out
}

export const TOTAL_LINES =
	Object.values(GENERAL).reduce(
		(n, v) => n + Object.values(v).reduce((m, s) => m + split(s).length, 0),
		0,
	) +
	Object.values(BY_MOOD).reduce(
		(n, v) =>
			n + Object.values(v ?? {}).reduce((m, s) => m + split(s).length, 0),
		0,
	)
