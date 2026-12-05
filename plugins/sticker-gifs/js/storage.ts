import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'

/**
 * Where the small GIFs are kept, so they can be sent as links.
 *
 * Why a link: Discord's phone app draws uploads in its image grid, which fills the message's width
 * whatever size the image is (see Smaller Media), so an uploaded 160 px GIF still shows big. A
 * link to an image is drawn as a preview from the image's own width and height, and only ever
 * shrunk to fit, so a link to a 160 px GIF shows at 160 px, on every app. A message that is only
 * an image link shows the image, not the link.
 *
 * So each GIF is uploaded to a private group chat with nobody else in it ("Sticker GIFs", made the
 * first time), the way Discord uploads (modules: lib/uploader/CloudUpload.tsx in Discord 356):
 *
 * 1. POST /channels/{chat}/attachments { files: [{ id, filename, file_size }] } gives an
 *    `upload_url` and `upload_filename`;
 * 2. the file is PUT to `upload_url` with its Content-Type;
 * 3. POST /channels/{chat}/messages { attachments: [{ id, filename, uploaded_filename }] } posts it,
 *    and the message's attachment `url` is the link that's sent.
 *
 * Requests 1 and 3 go through Discord's own request helper, which signs them as you; the plugin
 * never reads your token. Discord refreshes its own file links when they're shown, so the link
 * keeps working; deleting the message in the Sticker GIFs chat breaks it.
 */

interface Http {
	get(req: {
		url: string
	}): Promise<{ ok?: boolean; status?: number; body?: any }>
	post(req: {
		url: string
		body?: unknown
	}): Promise<{ ok?: boolean; status?: number; body?: any }>
	patch(req: {
		url: string
		body?: unknown
	}): Promise<{ ok?: boolean; status?: number; body?: any }>
}

function http(): Http {
	const [found] = lookupModule(
		(withProps as any)('getAPIBaseURL', 'get', 'post', 'patch'),
	) as unknown as [Http | undefined]
	if (!found) throw new Error("Discord's request helper wasn't found")
	return found
}

const errorOf = (e: any) =>
	e?.body?.message ??
	(e?.status ? `HTTP ${e.status}` : (e?.message ?? String(e)))

/** A request's body, or an error if Discord said no. */
async function call<T>(what: string, req: Promise<any>): Promise<T> {
	let res: any
	try {
		res = await req
	} catch (e) {
		throw new Error(`${what} (${errorOf(e)})`)
	}
	if (
		res?.ok === false ||
		(typeof res?.status === 'number' && res.status >= 400)
	)
		throw new Error(`${what} (${errorOf(res)})`)
	return res?.body as T
}

export const STORAGE_NAME = 'Sticker GIFs'

/** The private chat the GIFs go to: [saved] if it's still there, else a new one (then [save]d). */
export async function storageChat(
	saved: string | undefined,
	save: (id: string) => unknown,
): Promise<string> {
	if (saved) {
		if ((Stores as any).ChannelStore?.getChannel?.(saved)) return saved
		try {
			await call('', http().get({ url: `/channels/${saved}` }))
			return saved
		} catch {}
	}
	const chat = await call<any>(
		`Couldn't make the private ${STORAGE_NAME} chat`,
		http().post({ url: '/users/@me/channels', body: { recipients: [] } }),
	)
	const id = chat?.id ? String(chat.id) : ''
	if (!id) throw new Error(`Couldn't make the private ${STORAGE_NAME} chat`)
	try {
		await call(
			'',
			http().patch({ url: `/channels/${id}`, body: { name: STORAGE_NAME } }),
		)
	} catch {}
	await save(id)
	return id
}

/** Uploads the GIF at [path] to [chatId]; returns its link. */
export async function upload(
	chatId: string,
	file: { path: string; name: string; size: number },
): Promise<string> {
	const h = http()
	const slot = await call<any>(
		"Discord didn't give an upload address",
		h.post({
			url: `/channels/${chatId}/attachments`,
			body: { files: [{ id: '0', filename: file.name, file_size: file.size }] },
		}),
	)
	const target = slot?.attachments?.[0]
	if (!target?.upload_url || !target?.upload_filename)
		throw new Error("Discord didn't give an upload address")
	// React Native's fetch reads a local file into a blob, which it can send as the body.
	const blob = await (await fetch(`file://${file.path}`)).blob()
	const put = await fetch(target.upload_url, {
		method: 'PUT',
		headers: { 'Content-Type': 'image/gif' },
		body: blob,
	})
	if (!put.ok) throw new Error(`The upload failed (HTTP ${put.status})`)
	const message = await call<any>(
		`Couldn't post the GIF in the ${STORAGE_NAME} chat`,
		h.post({
			url: `/channels/${chatId}/messages`,
			body: {
				content: '',
				attachments: [
					{
						id: '0',
						filename: file.name,
						uploaded_filename: target.upload_filename,
					},
				],
			},
		}),
	)
	const url = message?.attachments?.[0]?.url
	if (typeof url !== 'string' || !url)
		throw new Error(`The GIF didn't get a link in the ${STORAGE_NAME} chat`)
	return url
}
