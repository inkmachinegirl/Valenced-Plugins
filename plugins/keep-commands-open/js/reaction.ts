import { Dispatcher } from '@valenced/discord/common/flux'
import { findModule } from './find'
import { softInstead as instead } from './patch'

/**
 * Keeps the reaction picker open after you pick a reaction, so you can add several in a row.
 *
 * How it closes (Discord 356, modules/emoji_picker/native/components/EmojiPickerActionSheet.tsx):
 * the sheet's pick handler calls its `onPressEmoji` prop (which adds the reaction), then right
 * away, in the same call, `ActionSheetActionCreators.hideActionSheet("EmojiPickerActionSheet")`,
 * which dispatches HIDE_ACTION_SHEET with that key.
 *
 * So while the sheet is open for a reaction (`pickerIntention` EmojiIntention.REACTION = 0), its
 * `onPressEmoji` is wrapped: during that call, and until the end of the same tick, the one
 * HIDE_ACTION_SHEET for the picker is skipped. The reaction is Discord's own call, unchanged.
 * Swiping the sheet down or tapping outside closes it as usual (those come later, not in the pick).
 */

const SHEET =
	'modules/emoji_picker/native/components/EmojiPickerActionSheet.tsx'
const KEY = 'EmojiPickerActionSheet'
/** EmojiIntention.REACTION (modules/emojis/EmojiConstants.tsx). */
const REACTION = 0

/** A reaction was just picked: the picker's own close right after it is skipped. */
let picking = false
let active = false
let enabled: () => boolean = () => true

export const reactionDiag = {
	sheet: 'Not loaded yet (open the reaction picker once)',
	last: 'No reaction picked yet',
}

const wrapped = new WeakMap<Function, Function>()
function keepOpen(onPressEmoji: Function): Function {
	let w = wrapped.get(onPressEmoji)
	if (!w) {
		w = function (this: unknown, ...args: unknown[]) {
			if (active && enabled()) {
				picking = true
				setTimeout(() => {
					picking = false
				}, 0)
			} else
				reactionDiag.last = 'Reaction picked: picker closed (off in settings)'
			return Reflect.apply(onPressEmoji, this, args)
		}
		wrapped.set(onPressEmoji, w)
	}
	return w
}

export function startReactions(
	cleanup: (...fns: Array<() => unknown>) => unknown,
	read: () => boolean,
) {
	enabled = read
	active = true
	picking = false
	cleanup(
		findModule(SHEET, [], (mod: any) => {
			if (typeof mod?.default !== 'function') {
				reactionDiag.sheet = 'The picker has an unknown shape'
				return
			}
			reactionDiag.sheet = 'Found'
			cleanup(
				instead(
					mod,
					'default',
					function (this: unknown, args: any[], orig: any) {
						const props = args[0]
						try {
							if (
								props?.pickerIntention === REACTION &&
								typeof props.onPressEmoji === 'function'
							)
								return Reflect.apply(orig, this, [
									{ ...props, onPressEmoji: keepOpen(props.onPressEmoji) },
									...args.slice(1),
								])
						} catch {}
						return Reflect.apply(orig, this, args)
					},
				),
			)
		}),
	)
	cleanup(
		instead(
			Dispatcher as any,
			'dispatch',
			function (this: unknown, args: any[], orig: any) {
				const action = args[0]
				if (
					picking &&
					action?.type === 'HIDE_ACTION_SHEET' &&
					action.key === KEY
				) {
					picking = false
					reactionDiag.last = 'Reaction added: kept the picker open'
					return undefined
				}
				return Reflect.apply(orig, this, args)
			},
		),
	)
	cleanup(() => {
		active = false
		picking = false
	})
}
