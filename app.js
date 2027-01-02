// Satou's plugins: reads the published index.json, so new plugins show up by themselves.
// Absolute: this page is served as GitHub's 404 page (see scripts/deploy-site.sh), so from any path.
const INDEX = '/Valenced-Plugins/index.json'
const RELEASES = 'https://api.github.com/repos/inkmachinegirl/Valenced-Plugins/releases?per_page=100'
const FRESH_DAYS = 10

/** Which shelf a plugin sits on (the end of its id). Unknown ones go to "extras". */
const SHELVES = {
	chat: ['default-typing', 'meow-picker', 'tap-to-react', 'keep-commands-open', 'hide-empty-days', 'smaller-media', 'embed-playback', 'tweet-to-gif', 'last-active', 'emoji-sorter', 'forum-grid', 'reply-ideas', 'sticker-gifs', 'sekai-stickers', 'chat-shortcuts', 'chat-status', 'fake-nitro'],
	people: ['better-blocked', 'hide-blocked-members', 'block-proxied', 'block-by-id', 'keyword-block', 'ignore-apps', 'ignore-by-role', 'ignored-list', 'hide-blocked-typing', 'search-ignored', 'friends-export', 'friends-status-logger', 'sort-friends', 'never-talked', 'spectators'],
	dms: ['better-dms', 'close-dms', 'dm-details-plus', 'hide-dms', 'text-me-first', 'reply-in-dm'],
	servers: ['auto-collapse', 'bulk-mute', 'folder-mute', 'quick-folders', 'hide-server-banners', 'hide-server-guide', 'hide-get-started', 'unfollow-category', 'download-emojis'],
	'you & status': ['activity-per-server', 'compact-status', 'profile-widgets', 'remove-activity'],
	'calls & streams': ['hide-stream-previews', 'stream-tools', 'no-blackout', 'watch-together-adblock', 'youbar-voice-controls'],
	extras: ['plugin-exporter', 'plugin-sort', 'quick-reload', 'launchpad-reduced-motion', 'freeze-watchdog', 'shop-browser', 'ao3-reader'],
}
const SHELF_ORDER = ['all', 'fresh', ...Object.keys(SHELVES), 'themes']

/** Discord icon names from the index, as something a browser can draw. */
const GLYPHS = {
	GameControllerIcon: '🎮', ChatIcon: '💬', ChatXIcon: '🤐', FolderIcon: '📁', DenyIcon: '🚫', BellIcon: '🔔',
	BellSlashIcon: '🔕', CheckmarkLargeIcon: '✅', ReactionIcon: '😊', StickerIcon: '🧸', DownloadIcon: '📥',
	PlayIcon: '▶️', ForumIcon: '🗂️', FriendsIcon: '🫂', ClockIcon: '🕰️', EyeSlashIcon: '🙈', EyeIcon: '👀',
	CalendarIcon: '📅', ImageIcon: '🖼️', VideoIcon: '📺', UserMinusIcon: '🙅', RocketIcon: '🚀',
	MobilePhoneIcon: '📱', FiltersHorizontalIcon: '🎚️', RefreshIcon: '🔄', TrashIcon: '🧹', ShopIcon: '🛍️',
	ScreenIcon: '🖥️', HeartIcon: '💜', ChannelListIcon: '📜', ActivitiesIcon: '🍿', LockIcon: '🔒',
	PinIcon: '📌', CircleIcon: '🟢', NitroWheelIcon: '💎', ArrowAngleLeftUpIcon: '↩️', GifIcon: '🎞️', SettingsIcon: '⚙️',
}
const THEME_GLYPHS = { ame: '🎀', aubrey: '🌸', mari: '🧺' }

const $ = s => document.querySelector(s)
const short = id => id.replace(/^dev\.ketsuyumi\./, '')
const isTheme = id => short(id).startsWith('theme.')
const shelfOf = id => {
	if (isTheme(id)) return 'themes'
	const s = short(id)
	return Object.keys(SHELVES).find(k => SHELVES[k].includes(s)) ?? 'extras'
}
const glyphOf = p => (isTheme(p.id) ? THEME_GLYPHS[short(p.id).slice(6)] ?? '🎨' : GLYPHS[p.icon] ?? '✦')
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const cmpVer = (a, b) => {
	const x = a.split('.').map(Number), y = b.split('.').map(Number)
	for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0)
	return 0
}
const ago = date => {
	const days = Math.floor((Date.now() - date) / 864e5)
	if (days < 1) return 'today'
	if (days < 2) return 'yesterday'
	if (days < 14) return `${days} days ago`
	return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined })
}

let plugins = []
/** plugin id -> newest release date (from GitHub, when it answers) */
const released = new Map()
let shelf = 'all'
let query = ''
let openId = decodeURIComponent(location.hash.match(/^#p\/(.+)/)?.[1] ?? '')

function toast(text) {
	const t = $('#toast')
	t.textContent = text
	t.classList.add('show')
	clearTimeout(toast.timer)
	toast.timer = setTimeout(() => t.classList.remove('show'), 1600)
}

async function copy(text, button) {
	try {
		await navigator.clipboard.writeText(text)
	} catch {
		const area = Object.assign(document.createElement('textarea'), { value: text })
		document.body.append(area)
		area.select()
		document.execCommand('copy')
		area.remove()
	}
	toast('copied ✿')
	if (button) {
		const was = button.textContent
		button.textContent = 'copied!'
		button.classList.add('done')
		setTimeout(() => ((button.textContent = was), button.classList.remove('done')), 1400)
	}
}

const isFresh = p => {
	const d = released.get(p.id)
	return d && Date.now() - d < FRESH_DAYS * 864e5
}

function visible() {
	const q = query.trim().toLowerCase()
	return plugins.filter(p => {
		if (shelf === 'fresh' ? !isFresh(p) : shelf !== 'all' && p.shelf !== shelf) return false
		return !q || `${p.name} ${p.description} ${p.id}`.toLowerCase().includes(q)
	})
}

function drawTapes() {
	const counts = { all: plugins.length, fresh: plugins.filter(isFresh).length }
	for (const p of plugins) counts[p.shelf] = (counts[p.shelf] ?? 0) + 1
	$('#tapes').innerHTML = SHELF_ORDER.filter(s => counts[s])
		.map(s => `<button class="tape" role="tab" data-shelf="${s}" aria-selected="${s === shelf}">${s === 'fresh' ? 'fresh ✦' : s}<sup>${counts[s]}</sup></button>`)
		.join('')
}

function drawList() {
	const list = visible()
	if (!list.length) {
		$('#list').innerHTML = `<li class="empty">nothing here… (｡•́︿•̀｡)<br>try another word</li>`
		return
	}
	$('#list').innerHTML = list
		.map(p => {
			const date = released.get(p.id)
			const facts = [
				p.shelf,
				`v${p.latest}`,
				date ? `updated ${ago(date)}` : '',
				`${(p.size / 1024).toFixed(p.size < 10240 ? 1 : 0)} KB`,
				p.older.length ? `before: ${p.older.join(', ')}` : '',
			].filter(Boolean)
			return `<li class="item${p.id === openId ? ' open' : ''}" data-id="${esc(p.id)}">
	<button type="button" aria-expanded="${p.id === openId}">
		<span class="glyph" aria-hidden="true">${glyphOf(p)}</span>
		<span class="title"><b>${esc(p.name)}${isFresh(p) ? '<i class="fresh">new</i>' : ''}</b><span>${esc(p.description)}</span></span>
		<span class="ver">${esc(p.latest)}</span>
	</button>
	<div class="more">
		<p>${esc(p.description)}</p>
		<ul class="facts">${facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
		<div class="actions">
			<a class="main" href="${esc(p.url)}" download>get the zip</a>
			<button type="button" data-copy="${esc(p.id)}">copy id</button>
			<button type="button" data-copy="${esc(`${location.origin}/Valenced-Plugins/#p/${p.id}`)}">share</button>
		</div>
	</div>
</li>`
		})
		.join('')
}

function drawLog(releases) {
	const rows = releases.slice(0, 12)
	if (!rows.length) return
	$('#timeline').innerHTML = rows
		.map(r => `<li><time datetime="${r.date.toISOString()}">${ago(r.date)}</time><a href="#p/${esc(r.id)}">${esc(r.name)}</a><code>${esc(r.version)}</code></li>`)
		.join('')
	$('#log').hidden = false
	$('#dock-log').hidden = false
}

async function loadReleases() {
	try {
		const res = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json' } })
		if (!res.ok) return
		const log = []
		for (const r of await res.json()) {
			const [name, version] = String(r.tag_name).split('@')
			const p = plugins.find(x => x.id === name || short(x.id) === name)
			if (!p || !version || !r.published_at) continue
			const date = new Date(r.published_at)
			if (!released.has(p.id) || released.get(p.id) < date) released.set(p.id, date)
			log.push({ id: p.id, name: p.name, version, date })
		}
		log.sort((a, b) => b.date - a.date)
		drawLog(log)
		drawTapes()
		drawList()
	} catch {
		// GitHub didn't answer (or rate limited): the page works without dates.
	}
}

async function load() {
	try {
		const res = await fetch(INDEX, { cache: 'no-cache' })
		const index = await res.json()
		plugins = Object.entries(index.plugins ?? {})
			.map(([id, p]) => {
				const versions = Object.keys(p.versions ?? {}).sort(cmpVer)
				const latest = p.channels?.latest ?? versions.at(-1)
				const v = p.versions?.[latest] ?? {}
				return {
					id, name: p.name, description: p.description, icon: p.icon, latest, url: v.url, size: v.size ?? 0,
					older: versions.filter(x => x !== latest).reverse().slice(0, 2), shelf: shelfOf(id),
				}
			})
			.sort((a, b) => a.name.localeCompare(b.name))
		const themes = plugins.filter(p => p.shelf === 'themes').length
		$('#counts').innerHTML = `<em>${plugins.length - themes}</em> plugins · <em>${themes}</em> themes · always free`
		drawTapes()
		drawList()
		if (openId) document.querySelector(`.item[data-id="${CSS.escape(openId)}"]`)?.scrollIntoView({ block: 'center' })
		loadReleases()
	} catch {
		$('#list').innerHTML = `<li class="empty">the shelf didn't open (｡•́︿•̀｡)<br>check your connection and reload</li>`
	}
}

// ---- events ----
$('#copy-repo').addEventListener('click', e => copy($('#repo-url').textContent.trim(), e.currentTarget))
$('#q').addEventListener('input', e => {
	query = e.target.value
	drawList()
})
$('#tapes').addEventListener('click', e => {
	const b = e.target.closest('.tape')
	if (!b) return
	shelf = shelf === b.dataset.shelf ? 'all' : b.dataset.shelf
	drawTapes()
	drawList()
})
$('#list').addEventListener('click', e => {
	const c = e.target.closest('[data-copy]')
	if (c) return copy(c.dataset.copy)
	const head = e.target.closest('.item > button')
	if (!head) return
	const item = head.parentElement
	openId = item.classList.contains('open') ? '' : item.dataset.id
	for (const el of document.querySelectorAll('.item.open')) {
		el.classList.remove('open')
		el.firstElementChild.setAttribute('aria-expanded', 'false')
	}
	if (openId) {
		item.classList.add('open')
		head.setAttribute('aria-expanded', 'true')
	}
	history.replaceState(null, '', openId ? `#p/${openId}` : location.pathname)
})
// "lately" links open the plugin in the list
addEventListener('hashchange', () => {
	const id = decodeURIComponent(location.hash.match(/^#p\/(.+)/)?.[1] ?? '')
	if (!id) return
	openId = id
	shelf = 'all'
	query = ''
	$('#q').value = ''
	drawTapes()
	drawList()
	document.querySelector(`.item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
})

// the dock lights up the section you're reading
const spy = new IntersectionObserver(
	entries => {
		for (const en of entries)
			if (en.isIntersecting)
				for (const a of document.querySelectorAll('.dock a')) a.classList.toggle('on', a.dataset.sec === en.target.id)
	},
	{ rootMargin: '-45% 0px -50% 0px' },
)
for (const id of ['top', 'plugins', 'how', 'log']) spy.observe(document.getElementById(id))

load()
