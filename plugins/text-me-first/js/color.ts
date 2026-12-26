import { Tokens } from '@valenced/discord/common/tokens'
import { Stores } from '@valenced/discord/flux'

/** A solid card colour from the theme (the bar sits over the messages). */
export function surfaceColor(): string {
	const theme = (Stores as any).ThemeStore?.theme
	try {
		const T = (Tokens as any).default
		const value = T.internal.resolveSemanticColor(
			theme,
			T.colors.BACKGROUND_SURFACE_HIGH ?? T.colors.BACKGROUND_SECONDARY,
		)
		if (typeof value === 'string' && value) return value
	} catch {}
	return theme === 'light' ? '#ebedef' : '#2b2d31'
}
