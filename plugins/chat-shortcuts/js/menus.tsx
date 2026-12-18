import {
	ActionSheetActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import { findModule } from './find'
import { softInstead as instead } from './patch'
import { add, has, remove, shortcutOfChannel } from './shortcuts'
import type { Shortcut } from './shortcuts'

/**
 * "Add to shortcuts" / "Remove from shortcuts" where you hold a chat or a server:
 * - a DM, group DM, channel or thread: a row group at the top of its long-press sheet
 *   (ChannelLongPressActionSheet, patched as Discord loads it through openLazy, like Better DMs);
 * - a server: an item in its long-press menu (ContextMenuState.showContextMenu, like Quick Folders).
 */

const SHEET = 'modules/channel/native/ChannelLongPressActionSheet.tsx'
const CONTEXT_MENU =
	'design/components/ContextMenu/native/ContextMenuState.native.tsx'
const KEY = 'chat-shortcuts-row'

const toast = (text: string) => {
	try {
		;(ToastActionCreators as any).open('chat-shortcuts', { text })
	} catch {}
}

function toggle(sc: Shortcut) {
	if (has(sc)) {
		remove(sc)
		toast('Removed from shortcuts')
	} else {
		add(sc)
		toast('Added to shortcuts')
	}
}

const icon = (adding: boolean): any =>
	lookupGeneratedIconComponent(
		(adding ? 'PinIcon' : 'PinUprightSlashIcon') as any,
	) ??
	lookupGeneratedIconComponent('PinIcon' as any) ??
	lookupGeneratedIconComponent('StarIcon' as any)

const nameOf = (t: any): string =>
	t?.name ||
	t?.displayName ||
	t?.type?.name ||
	t?.type?.displayName ||
	t?.render?.name ||
	''
const flat = (c: any): any[] => (Array.isArray(c) ? c.flatMap(flat) : [c])
function isGroup(n: any) {
	if (!n || typeof n !== 'object' || Array.isArray(n)) return false
	const G = (Design as any).ActionSheetRow?.Group
	return (G && n.type === G) || /ActionSheetRowGroup$/.test(nameOf(n.type))
}

function addRow(node: any, sc: Shortcut, close: () => void, depth = 0): any {
	if (!node || typeof node !== 'object' || depth > 10) return node
	if (Array.isArray(node)) {
		let changed = false
		const out = node.map(n => {
			const r = addRow(n, sc, close, depth + 1)
			if (r !== n) changed = true
			return r
		})
		return changed ? out : node
	}
	const props = node.props
	if (!props) return node
	if (
		(props.showGradient !== undefined && 'header' in props) ||
		flat(props.children).some(isGroup)
	) {
		const { ActionSheetRow } = Design as any
		if (!ActionSheetRow?.Group) return node
		const kids = Array.isArray(props.children)
			? props.children
			: [props.children]
		if (kids.some((k: any) => k?.key === KEY)) return node
		const adding = !has(sc)
		const Icon = icon(adding)
		const group = (
			<ActionSheetRow.Group key={KEY} hasIcons={!!Icon}>
				<ActionSheetRow
					label={adding ? 'Add to shortcuts' : 'Remove from shortcuts'}
					icon={Icon ? <ActionSheetRow.Icon IconComponent={Icon} /> : undefined}
					onPress={() => {
						close()
						toggle(sc)
					}}
				/>
			</ActionSheetRow.Group>
		)
		return { ...node, props: { ...props, children: [group, ...kids] } }
	}
	if (props.children == null || typeof props.children !== 'object') return node
	const kids = addRow(props.children, sc, close, depth + 1)
	return kids === props.children
		? node
		: { ...node, props: { ...props, children: kids } }
}

function installChannelSheet(): () => void {
	const undo: Array<() => void> = []
	const patched = new WeakSet<object>()
	const wrapped = new WeakMap<object, any>()
	let current: { sc: Shortcut; close: () => void } | undefined

	const decorate = (out: any, props: any) => {
		const channel =
			props?.channel ??
			(props?.channelId
				? (Stores as any).ChannelStore?.getChannel?.(props.channelId)
				: undefined)
		const sc = shortcutOfChannel(channel)
		if (!sc) return out
		const close = () => {
			try {
				if (typeof props?.onClose === 'function') props.onClose()
				else (ActionSheetActionCreators as any).hideActionSheet?.()
			} catch {}
		}
		const direct = addRow(out, sc, close)
		if (direct !== out) return direct
		// The top component only returns an inner one: wrap that.
		const type = out?.type
		const render =
			type?.$$typeof === Symbol.for('react.memo') ? type.type : type
		if (typeof render !== 'function') return out
		current = { sc, close }
		let inner = wrapped.get(type)
		if (!inner) {
			inner = function ChatShortcutsSheet(p: any) {
				const o = render(p)
				try {
					return current ? addRow(o, current.sc, current.close) : o
				} catch {
					return o
				}
			}
			wrapped.set(type, inner)
		}
		return { ...out, type: inner }
	}

	const patchMod = (mod: any) => {
		if (!mod || typeof mod.default !== 'function' || patched.has(mod))
			return mod
		try {
			undo.push(
				instead(
					mod,
					'default',
					function (this: unknown, args: any[], orig: (...a: any[]) => any) {
						const out = orig.apply(this, args)
						try {
							return decorate(out, args[0])
						} catch {
							return out
						}
					},
				),
			)
			patched.add(mod)
		} catch {}
		return mod
	}

	try {
		undo.push(
			instead(
				ActionSheetActionCreators as any,
				'openLazy',
				function (this: unknown, args: any[], orig: (...a: any[]) => any) {
					try {
						const [sheet, key] = args
						if (
							typeof key === 'string' &&
							/ChannelLongPress|PrivateChannel|DMLongPress|DmLongPress/i.test(
								key,
							) &&
							typeof sheet?.then === 'function'
						)
							args[0] = sheet.then((m: any) => patchMod(m))
					} catch {}
					return orig.apply(this, args)
				},
			),
		)
	} catch {}
	undo.push(findModule(SHEET, [], (mod: any) => void patchMod(mod)))
	return () => {
		for (const u of undo.splice(0))
			try {
				u()
			} catch {}
	}
}

const isGuild = (id: string) => {
	try {
		return !!(Stores as any).GuildStore?.getGuild?.(id)
	} catch {
		return false
	}
}

function installServerMenu(cleanup: (...fns: Array<() => unknown>) => unknown) {
	cleanup(
		findModule(CONTEXT_MENU, ['showContextMenu'], (mod: any) => {
			if (typeof mod?.showContextMenu !== 'function') return
			cleanup(
				instead(
					mod,
					'showContextMenu',
					function (this: unknown, args: any[], orig: (...a: any[]) => any) {
						try {
							const menu = args[0]
							const id = menu?.key
							if (
								Array.isArray(menu?.items) &&
								typeof id === 'string' &&
								/^\d{5,}$/.test(id) &&
								isGuild(id) &&
								!menu.items.some((i: any) => i?.chatShortcuts)
							) {
								const sc: Shortcut = { kind: 'guild', id }
								const adding = !has(sc)
								menu.items.push({
									chatShortcuts: true,
									IconComponent: icon(adding),
									label: adding ? 'Add to shortcuts' : 'Remove from shortcuts',
									action: () => toggle(sc),
								})
							}
						} catch {}
						return orig.apply(this, args)
					},
				),
			)
		}),
	)
}

export function installMenus(
	cleanup: (...fns: Array<() => unknown>) => unknown,
) {
	cleanup(installChannelSheet())
	installServerMenu(cleanup)
}
