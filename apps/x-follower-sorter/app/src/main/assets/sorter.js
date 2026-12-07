/*
 * Follower Sorter: runs inside x.com (the app's WebView, logged in as you) and lists your
 * followers so you can sort them and block the ones you pick.
 *
 * Reading the list, fastest first:
 *  1. /i/api/1.1/followers/list.json, 200 a page (X allows ~15 pages per 15 minutes; when it
 *     says to wait, the load pauses until the time X gives and carries on by itself).
 *  2. If X refuses that: the GraphQL Followers request x.com's own page makes, replayed with
 *     the next cursor (100 a page). Its URL is caught when the page asks for it.
 *  3. If that's refused too: the app opens your followers page and keeps scrolling it, taking
 *     each page x.com loads itself.
 * Any Followers response x.com loads while you browse is taken in too.
 *
 * X never says when someone followed you, only the order (newest follower first) and when
 * their account was made. So the list sorts by follow order and by account age. "First seen"
 * is the date this app first saw them, which becomes a real follow date for anyone who
 * follows after the first load.
 *
 * Blocking: /i/api/1.1/blocks/create.json, one at a time, paced; "remove only" unblocks right
 * after, which takes them out of your followers without leaving them blocked.
 *
 * Native side (XFS): cookie(name), save(key, text), load(key), overlay(open), awake(on),
 * open(url), log(text).
 */
(function () {
	if (window.__xfs) return
	var BEARER =
		'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'
	var N = typeof XFS !== 'undefined' ? XFS : null
	var DAY = 864e5
	var MONTH = 30.44 * DAY

	// ---------- small helpers ----------
	var logLines = []
	function log(m) {
		var line = new Date().toTimeString().slice(0, 8) + ' ' + m
		logLines.push(line)
		if (logLines.length > 200) logLines.shift()
		try { N && N.log(line) } catch (e) {}
		if (ui.logBox && ui.logOpen) ui.logBox.textContent = logLines.join('\n')
	}
	function cookie(name) {
		var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'))
		if (m) return decodeURIComponent(m[1])
		try { return (N && N.cookie(name)) || '' } catch (e) { return '' }
	}
	function selfId() {
		var t = cookie('twid') // "u=123", maybe quoted or still encoded
		try { t = decodeURIComponent(t) } catch (e) {}
		var m = t.match(/u=(\d+)/)
		return m ? m[1] : ''
	}
	function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms) }) }
	function fmt(n) { return n == null ? '' : Number(n).toLocaleString('en-US') }
	function parseDate(s) {
		if (!s) return 0
		var t = Date.parse(s)
		if (!isNaN(t)) return t
		// "Wed Oct 10 20:19:24 +0000 2018"
		var m = String(s).match(/^\w+ (\w+) (\d+) (\d+):(\d+):(\d+) [+-]\d+ (\d+)$/)
		if (!m) return 0
		var mo = 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3
		return Date.UTC(+m[6], mo, +m[2], +m[3], +m[4], +m[5])
	}
	function age(ms) {
		if (!ms) return '?'
		var d = (Date.now() - ms) / DAY
		if (d < 1) return 'today'
		if (d < 14) return Math.floor(d) + 'd'
		if (d < 60) return Math.floor(d / 7) + 'wk'
		var mo = Math.floor(d / 30.44)
		if (mo < 12) return mo + 'mo'
		var y = Math.floor(mo / 12)
		mo = mo % 12
		return y + 'y' + (mo ? ' ' + mo + 'mo' : '')
	}
	function monthYear(ms) {
		if (!ms) return ''
		var d = new Date(ms)
		return d.toLocaleString('en-US', { month: 'short' }) + ' ' + d.getFullYear()
	}
	function shortDate(ms) {
		if (!ms) return ''
		var d = new Date(ms)
		return d.toLocaleString('en-US', { month: 'short', day: 'numeric' }) + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '')
	}
	function headers(extra) {
		var h = {
			authorization: 'Bearer ' + (captured.bearer || BEARER),
			'x-csrf-token': cookie('ct0'),
			'x-twitter-auth-type': 'OAuth2Session',
			'x-twitter-active-user': 'yes',
			'x-twitter-client-language': 'en',
		}
		for (var k in extra || {}) h[k] = extra[k]
		return h
	}

	// ---------- state ----------
	var S = {
		owner: '',
		users: {}, // id -> user
		order: [], // ids, newest follower first
		complete: false,
		cursor: null, // where a stopped full load carries on
		partial: null, // what that stopped load had (newest first)
		total: null, // X's follower count for you, if known
		savedAt: 0,
	}
	var firstSeen = {} // id -> ms, kept across reloads
	var blocked = {} // id -> ms, blocked through the app
	var lastBatch = [] // ids of the last block run, for undo

	function key(k) { return k + '-' + S.owner }
	function save() {
		if (!N || !S.owner) return
		S.savedAt = Date.now()
		try {
			N.save(key('followers'), JSON.stringify(S))
			N.save(key('seen'), JSON.stringify(firstSeen))
			N.save(key('blocked'), JSON.stringify({ blocked: blocked, last: lastBatch }))
		} catch (e) { log('save failed: ' + e) }
	}
	var saveTimer = null
	function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 1500) }
	function restore() {
		var id = selfId()
		if (!id || id === S.owner) return
		S.owner = id
		S.users = {}; S.order = []; S.complete = false; S.cursor = null; S.total = null
		firstSeen = {}; blocked = {}; lastBatch = []
		if (!N) return
		try {
			var t = N.load(key('followers'))
			if (t) {
				var s = JSON.parse(t)
				if (s && s.owner === id) S = s
			}
			t = N.load(key('seen'))
			if (t) firstSeen = JSON.parse(t) || {}
			t = N.load(key('blocked'))
			if (t) { var b = JSON.parse(t) || {}; blocked = b.blocked || {}; lastBatch = b.last || [] }
			if (S.order.length) log('loaded ' + S.order.length + ' saved followers')
		} catch (e) { log('restore failed: ' + e) }
	}

	/** Takes a user from either API shape; returns its id or ''. */
	function take(u) {
		if (!u) return ''
		var legacy = u.legacy || u
		var core = u.core || {}
		var id = u.rest_id || u.id_str || legacy.id_str || (u.id != null && /^\d+$/.test(String(u.id)) ? String(u.id) : '')
		var handle = core.screen_name || legacy.screen_name
		if (!id || !handle) return ''
		var avatar = (u.avatar && u.avatar.image_url) || legacy.profile_image_url_https || ''
		var created = parseDate(core.created_at || legacy.created_at)
		var now = Date.now()
		if (!firstSeen[id]) firstSeen[id] = now
		S.users[id] = {
			id: id,
			name: core.name || legacy.name || handle,
			handle: handle,
			created: created,
			avatar: avatar,
			egg: !!legacy.default_profile_image || /default_profile_images/.test(avatar),
			followers: legacy.followers_count,
			following: legacy.friends_count,
			posts: legacy.statuses_count,
			verified: !!(legacy.verified || u.is_blue_verified),
			locked: !!(legacy.protected || (u.privacy && u.privacy.protected)),
			youFollow: !!(legacy.following || (u.relationship_perspectives && u.relationship_perspectives.following)),
			bio: legacy.description || (u.profile_bio && u.profile_bio.description) || '',
		}
		return id
	}

	// ---------- reading followers ----------
	var load = null // the running load: {mode, fresh, ids, seen, stop, ...}
	// x.com's own Followers request (to replay) and the pages it got since the list's first page.
	var captured = { followersUrl: '', headers: null, bearer: '', pages: [], at: 0 }

	function setStatus(text) { ui.status = text; render() }

	async function waitReset(res, what) {
		var reset = +(res.headers.get('x-rate-limit-reset') || 0) * 1000
		var ms = reset > Date.now() ? reset - Date.now() + 3000 : 60000
		ms = Math.min(ms, 16 * 60000)
		var until = Date.now() + ms
		log(what + ': X says wait (429), carrying on at ' + new Date(until).toTimeString().slice(0, 5))
		while (Date.now() < until) {
			if (load && load.stop) return false
			setStatus('X limit reached. Carrying on at ' + new Date(until).toTimeString().slice(0, 5) + ' by itself (' + Math.ceil((until - Date.now()) / 60000) + ' min). Keep the app open.')
			await sleep(Math.min(5000, until - Date.now()))
		}
		return true
	}

	/** Adds a page of users to the running load; returns how many were new to it. */
	function addPage(users) {
		var fresh = 0
		for (var i = 0; i < users.length; i++) {
			var id = take(users[i])
			if (!id || load.seen[id] || blocked[id]) continue
			// Newest followers come first: an update stops at the first one already in the list.
			if (load.update && load.known[id]) { load.hitKnown = true; break }
			load.seen[id] = 1
			load.ids.push(id)
			fresh++
		}
		publish()
		return fresh
	}

	/** Shows the running load's list: what it found, then (while it runs) the old list's rest. */
	function publish() {
		if (!load) return
		if (load.update) {
			var rest = S.order.filter(function (id) { return !load.seen[id] })
			ui.list = load.ids.concat(rest)
		} else {
			ui.list = load.ids.slice()
		}
		ui.dirty = true
		render()
	}

	async function viaRest() {
		var cursor = load.cursor || '-1'
		while (!load.stop) {
			var url = '/i/api/1.1/followers/list.json?user_id=' + S.owner + '&count=200&skip_status=1&include_user_entities=false&cursor=' + cursor
			var res
			try { res = await fetch(url, { credentials: 'include', headers: headers() }) } catch (e) { log('list request failed: ' + e); await sleep(4000); continue }
			if (res.status === 429) { if (!(await waitReset(res, 'list'))) return 'stopped'; continue }
			if (res.status !== 200) {
				var body = ''
				try { body = (await res.text()).slice(0, 160) } catch (e) {}
				log('list.json answered ' + res.status + ' ' + body)
				return load.ids.length ? 'stuck' : 'refused'
			}
			var j
			try { j = await res.json() } catch (e) { log('list page unreadable: ' + e); await sleep(4000); continue }
			var n = addPage(j.users || [])
			cursor = j.next_cursor_str || String(j.next_cursor || 0)
			load.cursor = cursor
			S.cursor = cursor
			log('page: +' + n + ' (' + load.ids.length + ' so far)')
			setStatus('Loading… ' + fmt(load.ids.length) + (S.total ? ' of ~' + fmt(S.total) : ''))
			if (load.update && load.hitKnown) return 'done'
			if (!cursor || cursor === '0') return 'done'
		}
		return 'stopped'
	}

	// --- GraphQL: x.com's own Followers request, replayed with the next cursor ---
	function graphUsers(json) {
		var users = [], bottom = ''
		var walk = function (o, d) {
			if (!o || typeof o !== 'object' || d > 30) return
			if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) walk(o[i], d + 1); return }
			if (o.cursorType === 'Bottom' && o.value) bottom = o.value
			if (o.user_results && o.user_results.result) { users.push(o.user_results.result); return }
			for (var k in o) walk(o[k], d + 1)
		}
		walk(json, 0)
		return { users: users, bottom: bottom }
	}
	function withCursor(url, cursor, count) {
		var u = new URL(url, location.href)
		var v = {}
		try { v = JSON.parse(u.searchParams.get('variables') || '{}') } catch (e) {}
		v.userId = S.owner
		v.count = count
		if (cursor) v.cursor = cursor; else delete v.cursor
		u.searchParams.set('variables', JSON.stringify(v))
		return u.toString()
	}
	async function viaGraph() {
		if (!captured.followersUrl) {
			log('no Followers request seen yet; opening your followers page')
			await openFollowersPage()
			for (var w = 0; w < 30 && !captured.followersUrl && !load.stop; w++) await sleep(500)
			if (!captured.followersUrl) return 'refused'
		}
		var cursor = load.gcursor || ''
		while (!load.stop) {
			var url = withCursor(captured.followersUrl, cursor, 100)
			var h = {}
			var src = captured.headers || {}
			for (var k in src) h[k] = src[k]
			var base = headers()
			for (var k2 in base) if (!h[k2]) h[k2] = base[k2]
			h['x-csrf-token'] = cookie('ct0')
			var res
			try { res = await fetch(url, { credentials: 'include', headers: h, __xfs: true }) } catch (e) { log('graph request failed: ' + e); await sleep(4000); continue }
			if (res.status === 429) { if (!(await waitReset(res, 'graph'))) return 'stopped'; continue }
			if (res.status !== 200) {
				var body = ''
				try { body = (await res.text()).slice(0, 160) } catch (e) {}
				log('Followers (graph) answered ' + res.status + ' ' + body)
				return 'refused'
			}
			var got
			try { got = graphUsers(await res.json()) } catch (e) { log('graph page unreadable: ' + e); await sleep(4000); continue }
			var n = addPage(got.users)
			log('graph page: +' + n + ' (' + load.ids.length + ' so far)')
			setStatus('Loading… ' + fmt(load.ids.length) + (S.total ? ' of ~' + fmt(S.total) : ''))
			if (load.update && load.hitKnown) return 'done'
			if (!got.bottom || !got.users.length || (n === 0 && got.bottom === cursor)) return 'done'
			cursor = got.bottom
			load.gcursor = cursor
			await sleep(400)
		}
		return 'stopped'
	}

	// --- last resort: scroll x.com's own followers page ---
	function myHandle() {
		var a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')
		var m = a && (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)/)
		return m ? m[1] : ''
	}
	async function openFollowersPage() {
		var h = myHandle()
		var path = h ? '/' + h + '/followers' : '/i/user/' + S.owner
		if (location.pathname === path) return
		// Same-page navigation keeps this script (a full load would start it again).
		history.pushState({}, '', path)
		dispatchEvent(new PopStateEvent('popstate', { state: {} }))
		await sleep(2500)
		if (location.pathname !== path || !document.querySelector('[data-testid="cellInnerDiv"]')) {
			log('opening ' + path)
			sessionStorage.setItem('xfs-resume', load.update ? 'update' : load.ids.length ? 'resume' : 'full')
			if (!load.update && load.ids.length) { S.partial = load.ids; save() }
			location.href = path
		}
	}
	async function viaScroll() {
		load.scrolling = true
		await openFollowersPage()
		// x.com keeps lists in memory: if what it has was loaded before this load started,
		// reload the page so it asks again (once), and carry on there.
		if ((!captured.pages.length || captured.at < load.started) && !sessionStorage.getItem('xfs-reloaded')) {
			log('reloading the followers page for a fresh list')
			sessionStorage.setItem('xfs-reloaded', '1')
			sessionStorage.setItem('xfs-resume', load.update ? 'update' : load.ids.length ? 'resume' : 'full')
			if (!load.update && load.ids.length) { S.partial = load.ids; save() }
			location.reload()
			await sleep(30000)
			return 'stopped'
		}
		sessionStorage.removeItem('xfs-reloaded')
		// The pages x.com loaded before scrolling started.
		captured.pages.forEach(function (users) { addPage(users) })
		var idle = 0, last = load.ids.length
		while (!load.stop && idle < 25) {
			window.scrollTo(0, document.body.scrollHeight)
			await sleep(1000)
			if (load.update && load.hitKnown) break
			if (load.ids.length > last) { idle = 0; last = load.ids.length } else idle++
			setStatus('Scrolling your followers page… ' + fmt(load.ids.length) + ' so far')
		}
		load.scrolling = false
		window.scrollTo(0, 0)
		return load.stop ? 'stopped' : 'done'
	}

	async function startLoad(kind) {
		if (load) return
		restore()
		if (!S.owner) { toast('Log in to X first'); return }
		var picked = !!resumed && kind === resumed // the load carried over a page reload
		resumed = null
		var update = kind === 'update' && S.order.length && S.complete
		var resume = kind === 'resume' && !S.complete && (S.cursor || S.partial)
		load = {
			update: !!update,
			ids: resume ? (S.partial || S.order).slice() : [],
			seen: {},
			known: {},
			cursor: resume ? S.cursor : null,
			stop: false,
			// A load picked up after a page reload counts from that page's start.
			started: picked ? 0 : Date.now(),
		}
		load.ids.forEach(function (id) { load.seen[id] = 1 })
		if (update) S.order.forEach(function (id) { load.known[id] = 1 })
		try { N && N.awake(true) } catch (e) {}
		ui.page = 'list'
		setStatus(update ? 'Checking for new followers…' : 'Loading followers…')
		fetchTotal()
		// Start with the way that worked last time; fall through to the slower ones.
		var ways = ['rest', 'graph', 'scroll']
		var from = Math.max(0, ways.indexOf(S.mode || 'rest'))
		if (load.cursor && from > 0) load.cursor = null
		var result = 'refused'
		for (var w = from; w < ways.length && result === 'refused' && !load.stop; w++) {
			load.mode = ways[w]
			result = await (ways[w] === 'rest' ? viaRest() : ways[w] === 'graph' ? viaGraph() : viaScroll())
		}
		if (result === 'done') S.mode = load.mode
		finish(result)
	}
	function finish(result) {
		var l = load
		load = null
		try { N && N.awake(false) } catch (e) {}
		if (l.update) {
			var added = l.ids.length
			if (result === 'done' && l.ids.length) {
				var rest = S.order.filter(function (id) { return !l.seen[id] })
				S.order = l.ids.concat(rest)
			}
			setStatus(result === 'done' ? (added ? added + ' new follower' + (added === 1 ? '' : 's') : 'No new followers') : 'Stopped')
		} else if (result === 'done') {
			S.order = l.ids
			S.complete = true
			S.cursor = null
			S.partial = null
		} else if (l.ids.length) {
			// Not finished: keep what it found and, after it, the rest of the old list, so
			// nothing goes missing; Continue carries on from the cursor.
			S.partial = l.ids
			S.order = l.ids.concat(S.order.filter(function (id) { return !l.seen[id] }))
			S.complete = false
		}
		if (!l.update) {
			setStatus(
				result === 'done'
					? 'Loaded ' + fmt(S.order.length) + ' followers'
					: result === 'stopped'
						? 'Stopped at ' + fmt(l.ids.length) + '. Tap Continue to carry on.'
						: 'X stopped the list at ' + fmt(l.ids.length) + '. Tap Continue to try again, or see the log.',
			)
		}
		log('load ' + result + ' (' + (l.mode || 'rest') + '): ' + S.order.length + ' followers')
		// Drop users no longer listed (unfollowed you), keep their first-seen date.
		var keep = {}
		S.order.forEach(function (id) { if (S.users[id]) keep[id] = S.users[id] })
		if (S.complete) S.users = keep
		ui.list = null
		ui.dirty = true
		save()
		render()
	}
	async function fetchTotal() {
		try {
			var r = await fetch('/i/api/1.1/users/show.json?user_id=' + S.owner, { credentials: 'include', headers: headers() })
			if (r.status === 200) { var j = await r.json(); S.total = j.followers_count; render() }
		} catch (e) {}
	}

	// Catch x.com's own Followers requests: the URL (for replaying) and the answer (taken in).
	function isFollowers(url) { return /\/graphql\/[^/]+\/(Followers|BlueVerifiedFollowers)\b/.test(url || '') }
	function caught(url, text, ours) {
		if (!isFollowers(url) || /BlueVerified/.test(url)) return
		var j
		try { j = JSON.parse(text) } catch (e) { return }
		var got = graphUsers(j)
		if (!got.users.length) return
		restore()
		if (!ours) {
			var first = true
			try { first = !JSON.parse(new URL(url, location.href).searchParams.get('variables') || '{}').cursor } catch (e) {}
			if (first) { captured.pages = []; captured.at = Date.now() }
			captured.pages.push(got.users)
		}
		if (load && load.scrolling) { var n = addPage(got.users); log('page from x.com: +' + n) }
		else {
			// Browsing: just refresh what's known about them.
			got.users.forEach(function (u) { take(u) })
			saveSoon()
		}
	}
	var origFetch = window.fetch
	window.fetch = function (input, init) {
		var url = typeof input === 'string' ? input : (input && input.url) || ''
		var ours = !!(init && init.__xfs)
		if (isFollowers(url) && !/BlueVerified/.test(url) && !ours) {
			captured.followersUrl = url
			var h = (init && init.headers) || (input && input.headers)
			if (h) {
				var o = {}
				try { if (h.forEach) h.forEach(function (v, k) { o[k.toLowerCase()] = v }); else for (var k in h) o[k.toLowerCase()] = h[k] } catch (e) {}
				captured.headers = o
				if (o.authorization) captured.bearer = o.authorization.replace(/^Bearer\s+/i, '')
			}
		}
		return origFetch.apply(this, arguments).then(function (r) {
			if (isFollowers(url)) try { r.clone().text().then(function (t) { caught(url, t, ours) }) } catch (e) {}
			return r
		})
	}
	var xo = XMLHttpRequest.prototype.open, xh = XMLHttpRequest.prototype.setRequestHeader, xs = XMLHttpRequest.prototype.send
	XMLHttpRequest.prototype.open = function (m, url) { this.__xfsUrl = String(url || ''); this.__xfsH = {}; return xo.apply(this, arguments) }
	XMLHttpRequest.prototype.setRequestHeader = function (k, v) { try { this.__xfsH[String(k).toLowerCase()] = v } catch (e) {} return xh.apply(this, arguments) }
	XMLHttpRequest.prototype.send = function () {
		var x = this
		if (isFollowers(x.__xfsUrl) && !/BlueVerified/.test(x.__xfsUrl)) {
			captured.followersUrl = new URL(x.__xfsUrl, location.href).toString()
			captured.headers = x.__xfsH
			if (x.__xfsH.authorization) captured.bearer = x.__xfsH.authorization.replace(/^Bearer\s+/i, '')
			x.addEventListener('load', function () { try { caught(x.__xfsUrl, x.responseText) } catch (e) {} })
		}
		return xs.apply(this, arguments)
	}

	// ---------- blocking ----------
	var blocking = null
	async function blockOne(id, undo) {
		for (var tries = 0; tries < 6; tries++) {
			var res
			try {
				res = await fetch('/i/api/1.1/blocks/' + (undo ? 'destroy' : 'create') + '.json', {
					method: 'POST',
					credentials: 'include',
					headers: headers({ 'content-type': 'application/x-www-form-urlencoded' }),
					body: 'user_id=' + encodeURIComponent(id) + '&skip_status=1',
				})
			} catch (e) { log('block request failed: ' + e); await sleep(3000); continue }
			if (res.status === 200) return true
			if (res.status === 429) {
				var reset = +(res.headers.get('x-rate-limit-reset') || 0) * 1000
				var ms = Math.min(reset > Date.now() ? reset - Date.now() + 2000 : 30000 * (tries + 1), 16 * 60000)
				log('block: X says wait, ' + Math.ceil(ms / 1000) + 's')
				var until = Date.now() + ms
				while (Date.now() < until) {
					if (blocking && blocking.stop) return false
					blocking.note = 'X limit: waiting ' + Math.ceil((until - Date.now()) / 1000) + 's'
					render()
					await sleep(1000)
				}
				blocking.note = ''
				continue
			}
			var body = ''
			try { body = (await res.text()).slice(0, 160) } catch (e) {}
			log((undo ? 'unblock' : 'block') + ' @' + ((S.users[id] || {}).handle || id) + ': ' + res.status + ' ' + body)
			return false
		}
		return false
	}
	async function runBlocks(ids, mode) {
		if (blocking || !ids.length) return
		restore()
		blocking = { total: ids.length, done: 0, failed: 0, stop: false, mode: mode, note: '' }
		try { N && N.awake(true) } catch (e) {}
		var batch = []
		render()
		for (var i = 0; i < ids.length && !blocking.stop; i++) {
			var id = ids[i]
			var ok
			if (mode === 'unblock') ok = await blockOne(id, true)
			else {
				ok = await blockOne(id, false)
				if (ok && mode === 'remove') { await sleep(500); ok = await blockOne(id, true) }
			}
			if (ok) {
				blocking.done++
				delete ui.selected[id]
				if (mode === 'block') { blocked[id] = Date.now(); batch.push(id) }
				else if (mode === 'unblock') delete blocked[id]
				if (mode !== 'unblock') {
					// They're no longer your follower.
					S.order = S.order.filter(function (x) { return x !== id })
					if (S.total) S.total--
					if (mode === 'remove') batch.push(id)
				}
			} else blocking.failed++
			ui.dirty = true
			render()
			await sleep(mode === 'remove' ? 900 : 700)
		}
		var b = blocking
		blocking = null
		try { N && N.awake(false) } catch (e) {}
		if (mode === 'block') lastBatch = batch
		if (mode === 'unblock') lastBatch = []
		save()
		var verb = mode === 'unblock' ? 'Unblocked' : mode === 'remove' ? 'Removed' : 'Blocked'
		setStatus(verb + ' ' + b.done + (b.failed ? ', ' + b.failed + ' failed (see log)' : '') + (b.stop ? ' (stopped)' : ''))
	}

	// ---------- the screen ----------
	var ui = {
		root: null, shadow: null, open: false, page: 'list',
		sort: 'recent', search: '', ageFilter: 'any', egg: false, noPosts: false,
		selected: {}, lastTapped: null, status: '', list: null, dirty: true,
		view: [], logOpen: false, logBox: null, confirm: null,
	}
	var ROW = 68
	var CSS =
		':host{all:initial}' +
		'.wrap{position:fixed;inset:0;z-index:2147483646;background:#000;color:#e7e9ea;font:14px/1.3 -apple-system,Roboto,"Segoe UI",sans-serif;display:flex;flex-direction:column}' +
		'.top{padding:10px 12px 6px;border-bottom:1px solid #2f3336}' +
		'.title{display:flex;align-items:center;gap:8px}.title b{font-size:17px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
		'button{font:inherit;color:#e7e9ea;background:#16181c;border:1px solid #333639;border-radius:999px;padding:6px 12px;font-weight:600}' +
		'button.pri{background:#eff3f4;color:#0f1419;border-color:#eff3f4}button.red{background:#f4212e;border-color:#f4212e;color:#fff}' +
		'button.on{background:#1d9bf0;border-color:#1d9bf0;color:#fff}button:disabled{opacity:.4}' +
		'.row1{display:flex;gap:6px;overflow-x:auto;padding:8px 0 2px;scrollbar-width:none}.row1::-webkit-scrollbar{display:none}.row1 button{white-space:nowrap;flex:none;font-size:13px;padding:5px 11px}' +
		'input,select{font:inherit;color:#e7e9ea;background:#16181c;border:1px solid #333639;border-radius:8px;padding:7px 9px}' +
		'.search{display:flex;gap:6px;padding-top:6px}.search input{flex:1;min-width:0}' +
		'.status{color:#71767b;font-size:12.5px;padding:6px 0 0}' +
		'.list{flex:1;overflow-y:auto;position:relative;-webkit-overflow-scrolling:touch}' +
		'.r{position:absolute;left:0;right:0;height:' + ROW + 'px;display:flex;align-items:center;gap:10px;padding:0 12px;box-sizing:border-box;border-bottom:1px solid #16181c}' +
		'.r.sel{background:#0b2235}' +
		'.ck{width:20px;height:20px;border-radius:5px;border:2px solid #536471;flex:none;display:flex;align-items:center;justify-content:center;font-size:14px;color:#fff}' +
		'.sel .ck{background:#1d9bf0;border-color:#1d9bf0}' +
		'.av{width:44px;height:44px;border-radius:50%;background:#333639;flex:none;object-fit:cover;color:transparent;overflow:hidden}' +
		'.tx{flex:1;min-width:0}.nm{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hd{color:#71767b;font-weight:400}' +
		'.mt{color:#71767b;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
		'.ag{text-align:right;flex:none;font-size:12.5px;color:#71767b}.ag b{display:block;color:#e7e9ea;font-size:14px}.new b{color:#f91880}' +
		'.go{color:#1d9bf0;font-size:12px;padding:4px 0 0}' +
		'.bar{border-top:1px solid #2f3336;padding:8px 12px calc(8px + env(safe-area-inset-bottom));display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
		'.bar .n{flex:1;min-width:120px;color:#71767b;font-size:13px}' +
		'.empty{padding:40px 24px;text-align:center;color:#71767b;line-height:1.5}' +
		'.log{white-space:pre-wrap;font:11px/1.35 monospace;color:#8b98a5;padding:10px 12px;max-height:40vh;overflow:auto;border-top:1px solid #2f3336;user-select:text;-webkit-user-select:text}' +
		'.modal{position:fixed;inset:0;z-index:2147483647;background:rgba(91,112,131,.4);display:flex;align-items:center;justify-content:center;padding:24px}' +
		'.card{background:#000;border-radius:16px;padding:20px;max-width:340px;width:100%}.card p{color:#71767b;margin:8px 0 16px;line-height:1.45}.card .bt{display:flex;flex-direction:column;gap:8px}.card button{padding:10px}' +
		'.prog{height:3px;background:#1d9bf0;transition:width .3s}'

	function h(tag, attrs, kids) {
		var el = document.createElement(tag)
		for (var k in attrs || {}) {
			if (k === 'on') for (var ev in attrs.on) el.addEventListener(ev, attrs.on[ev])
			else if (k === 'text') el.textContent = attrs[k]
			else if (k === 'cls') el.className = attrs[k]
			else el.setAttribute(k, attrs[k])
		}
		;(kids || []).forEach(function (c) { if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c) })
		return el
	}

	function visibleIds() {
		var list = ui.list || S.order
		var pos = {}
		for (var i = 0; i < list.length; i++) pos[list[i]] = i
		var q = ui.search.trim().toLowerCase()
		var now = Date.now()
		var af = ui.ageFilter
		var limit = af === 'any' ? 0 : +af.slice(1) * MONTH
		var out = list.filter(function (id) {
			var u = S.users[id]
			if (!u) return false
			if (q && (u.name + ' @' + u.handle + ' ' + u.bio).toLowerCase().indexOf(q) < 0) return false
			if (limit) {
				var a = now - (u.created || 0)
				if (af[0] === 'n' ? a > limit : a < limit) return false
			}
			if (ui.egg && !u.egg) return false
			if (ui.noPosts && u.posts > 0) return false
			return true
		})
		var by = {
			recent: function (a, b) { return pos[a] - pos[b] },
			earliest: function (a, b) { return pos[b] - pos[a] },
			newacct: function (a, b) { return (S.users[b].created || 0) - (S.users[a].created || 0) },
			oldacct: function (a, b) { return (S.users[a].created || 0) - (S.users[b].created || 0) },
		}[ui.sort]
		out.sort(by)
		ui.pos = pos
		return out
	}

	function mount() {
		if (ui.root && document.documentElement.contains(ui.root)) return
		ui.root = h('div', { id: 'xfs-root' })
		ui.shadow = ui.root.attachShadow({ mode: 'open' })
		document.documentElement.appendChild(ui.root)
		ui.built = false
	}

	function build() {
		var sh = ui.shadow
		sh.innerHTML = ''
		sh.appendChild(h('style', { text: CSS }))
		var chip = function (label, on, fn) { return h('button', { cls: on ? 'on' : '', text: label, on: { click: fn } }) }
		var set = function (k, v) { return function () { ui[k] = v; ui.dirty = true; build() } }
		var total = S.order.length

		var loadBtns = []
		if (load) loadBtns.push(h('button', { text: 'Stop', on: { click: function () { load.stop = true; setStatus('Stopping…') } } }))
		else if (!total) loadBtns.push(h('button', { cls: 'pri', text: 'Load followers', on: { click: function () { startLoad('full') } } }))
		else {
			if (!S.complete && (S.cursor || S.partial)) loadBtns.push(h('button', { cls: 'pri', text: 'Continue', on: { click: function () { startLoad('resume') } } }))
			if (S.complete) loadBtns.push(h('button', { text: 'New followers', on: { click: function () { startLoad('update') } } }))
			loadBtns.push(h('button', { text: 'Reload all', on: { click: function () { ask('Reload all followers?', 'Loads the whole list again (takes a while with many followers: X allows about 3,000 every 15 minutes). People who unfollowed you drop off.', [['Reload all', 'pri', function () { startLoad('full') }]]) } } }))
		}

		var ages = [['any', 'Any age'], ['n1', 'Made < 1 mo ago'], ['n2', '< 2 mo'], ['n6', '< 6 mo'], ['n12', '< 1 yr'], ['o2', 'Made > 2 mo ago'], ['o12', '> 1 yr'], ['o60', '> 5 yr']]
		var ageSel = h('select', { on: { change: function (e) { ui.ageFilter = e.target.value; ui.dirty = true; build() } } },
			ages.map(function (a) { var o = h('option', { value: a[0], text: a[1] }); if (a[0] === ui.ageFilter) o.selected = true; return o }))
		var search = h('input', { placeholder: 'Search name, @, bio', value: ui.search, on: { input: function (e) { ui.search = e.target.value; ui.dirty = true; renderList(); renderBar() } } })

		var top = h('div', { cls: 'top' }, [
			h('div', { cls: 'title' }, [ui.titleEl = h('b'), h('button', { text: '✕', on: { click: close } })]),
			h('div', { cls: 'row1' }, loadBtns.concat([
				h('button', { text: ui.logOpen ? 'Hide log' : 'Log', on: { click: function () { ui.logOpen = !ui.logOpen; build() } } }),
			])),
			h('div', { cls: 'row1' }, [
				chip('Newest followers', ui.sort === 'recent', set('sort', 'recent')),
				chip('Earliest followers', ui.sort === 'earliest', set('sort', 'earliest')),
				chip('Newest accounts', ui.sort === 'newacct', set('sort', 'newacct')),
				chip('Oldest accounts', ui.sort === 'oldacct', set('sort', 'oldacct')),
			]),
			h('div', { cls: 'search' }, [search, ageSel]),
			h('div', { cls: 'row1' }, [
				chip('No profile pic', ui.egg, function () { ui.egg = !ui.egg; ui.dirty = true; build() }),
				chip('No posts', ui.noPosts, function () { ui.noPosts = !ui.noPosts; ui.dirty = true; build() }),
				h('button', { text: 'Select all shown', on: { click: function () { visibleIds().forEach(function (id) { ui.selected[id] = 1 }); renderList(); renderBar() } } }),
				h('button', { text: 'Clear', on: { click: function () { ui.selected = {}; renderList(); renderBar() } } }),
				lastBatch.length ? h('button', { text: 'Undo last block (' + lastBatch.length + ')', on: { click: function () { ask('Unblock ' + lastBatch.length + '?', 'Unblocks the people from your last block. They won\'t be your followers again unless they follow you again.', [['Unblock', 'pri', function () { runBlocks(lastBatch.slice(), 'unblock') }]]) } } }) : null,
			]),
			ui.statusEl = h('div', { cls: 'status' }),
		])
		ui.progEl = h('div', { cls: 'prog', style: 'width:0' })
		ui.listEl = h('div', { cls: 'list', on: { scroll: function () { if (!ui.raf) ui.raf = requestAnimationFrame(function () { ui.raf = 0; drawRows() }) } } })
		ui.spacer = h('div', { style: 'position:relative' })
		ui.listEl.appendChild(ui.spacer)
		ui.barEl = h('div', { cls: 'bar' })
		ui.logBox = ui.logOpen ? h('div', { cls: 'log', text: logLines.join('\n') || 'Nothing yet.' }) : null
		var wrap = h('div', { cls: 'wrap' }, [top, ui.progEl, ui.listEl, ui.logBox, ui.barEl])
		sh.appendChild(wrap)
		ui.wrap = wrap
		if (ui.confirm) sh.appendChild(ui.confirm)
		ui.built = true
		ui.dirty = true
		ui.builtFor = stamp()
		renderList()
		renderBar()
		renderStatus()
	}
	// Rebuild the top when what it shows changes; otherwise just redraw the list.
	function stamp() { return [!!load, !!S.order.length, S.complete, !!(S.cursor || S.partial), lastBatch.length].join() }

	function renderStatus() {
		if (!ui.statusEl) return
		var t = ui.status
		if (!t) {
			if (!S.owner) t = 'Log in to X first, then open this again.'
			else if (!S.order.length) t = 'Tap Load followers. Big lists take a while: X allows about 3,000 every 15 minutes, and the load waits and carries on by itself.'
			else t = 'Saved list from ' + shortDate(S.savedAt) + (S.complete ? '' : ' (not finished)') + '. X doesn\'t say when someone followed you: "Newest followers" is the order X gives.'
		}
		ui.statusEl.textContent = t
		var total = load ? load.ids.length : S.order.length
		ui.titleEl.textContent = 'Followers' + (total ? ' · ' + fmt(total) : '') + (S.total && S.total !== total ? ' / ' + fmt(S.total) : '')
		var pct = load && S.total ? Math.min(100, (load.ids.length / S.total) * 100) : blocking ? (100 * (blocking.done + blocking.failed)) / blocking.total : 0
		ui.progEl.style.width = pct + '%'
	}

	function renderList() {
		ui.view = visibleIds()
		ui.spacer.style.height = ui.view.length * ROW + 'px'
		ui.dirty = false
		ui.drawn = {}
		ui.spacer.innerHTML = ''
		if (!ui.view.length) {
			var msg = (ui.list || S.order).length ? 'Nobody matches.' : load ? 'Loading…' : S.owner ? 'No followers loaded yet.' : 'Log in to X first.'
			ui.spacer.appendChild(h('div', { cls: 'empty', text: msg }))
		}
		drawRows()
	}

	function drawRows() {
		var el = ui.listEl
		var first = Math.max(0, Math.floor(el.scrollTop / ROW) - 8)
		var last = Math.min(ui.view.length, Math.ceil((el.scrollTop + (el.clientHeight || 800)) / ROW) + 8)
		var keep = {}
		for (var i = first; i < last; i++) keep[i] = 1
		for (var k in ui.drawn) if (!keep[k]) { ui.drawn[k].remove(); delete ui.drawn[k] }
		for (var j = first; j < last; j++) if (!ui.drawn[j]) { ui.drawn[j] = rowEl(ui.view[j], j); ui.spacer.appendChild(ui.drawn[j]) }
	}

	function rowEl(id, i) {
		var u = S.users[id]
		var sel = !!ui.selected[id]
		var recent = u.created && Date.now() - u.created < 2 * MONTH
		var pos = ui.pos[id]
		var seen = firstSeen[id]
		var meta = [
			'#' + fmt(pos + 1) + ' follower',
			fmt(u.followers) + ' followers',
			fmt(u.posts) + ' posts',
		]
		if (u.youFollow) meta.push('you follow')
		if (u.locked) meta.push('🔒')
		var avatar = u.avatar ? h('img', { cls: 'av', src: u.avatar, loading: 'lazy', alt: '' }) : h('div', { cls: 'av' })
		if (u.avatar) avatar.addEventListener('error', function () { if (avatar.parentNode) avatar.replaceWith(h('div', { cls: 'av' })) })
		var r = h('div', { cls: 'r' + (sel ? ' sel' : ''), style: 'top:' + i * ROW + 'px' }, [
			h('div', { cls: 'ck', text: sel ? '✓' : '' }),
			avatar,
			h('div', { cls: 'tx' }, [
				h('div', { cls: 'nm' }, [u.name + ' ', h('span', { cls: 'hd', text: '@' + u.handle })]),
				h('div', { cls: 'mt', text: meta.join(' · ') }),
			]),
			h('div', { cls: 'ag' + (recent ? ' new' : ''), title: 'Account made ' + monthYear(u.created) }, [
				h('b', { text: age(u.created) }),
				monthYear(u.created),
				seen && S.savedAt && seen > firstLoadTime() ? h('div', { text: 'seen ' + shortDate(seen) }) : null,
			]),
		])
		var timer = null, long = false
		r.addEventListener('touchstart', function () { long = false; timer = setTimeout(function () { long = true; rangeSelect(id) }, 550) }, { passive: true })
		r.addEventListener('touchmove', function () { clearTimeout(timer) }, { passive: true })
		r.addEventListener('touchend', function () { clearTimeout(timer) })
		r.addEventListener('contextmenu', function (e) { e.preventDefault() })
		r.addEventListener('click', function (e) {
			if (long) { long = false; return }
			if (e.target.classList.contains('av')) { openProfile(u); return }
			toggle(id)
		})
		return r
	}
	// The first load's time: "seen" dates before it only mean "already a follower then".
	function firstLoadTime() {
		if (ui.firstLoad) return ui.firstLoad
		var min = Infinity
		for (var k in firstSeen) if (firstSeen[k] < min) min = firstSeen[k]
		ui.firstLoad = min + 6 * 3600e3
		return ui.firstLoad
	}

	function toggle(id) {
		if (ui.selected[id]) delete ui.selected[id]; else ui.selected[id] = 1
		ui.lastTapped = id
		redrawRow(id)
		renderBar()
	}
	// Long-press: select everything from the last tapped row to this one.
	function rangeSelect(id) {
		var a = ui.view.indexOf(ui.lastTapped), b = ui.view.indexOf(id)
		if (a < 0) { toggle(id); return }
		var lo = Math.min(a, b), hi = Math.max(a, b)
		for (var i = lo; i <= hi; i++) ui.selected[ui.view[i]] = 1
		ui.lastTapped = id
		try { navigator.vibrate && navigator.vibrate(20) } catch (e) {}
		renderList()
		renderBar()
	}
	function redrawRow(id) {
		var i = ui.view.indexOf(id)
		if (i >= 0 && ui.drawn[i]) { var n = rowEl(id, i); ui.drawn[i].replaceWith(n); ui.drawn[i] = n }
	}
	function openProfile(u) {
		ask(u.name + ' (@' + u.handle + ')', (u.bio || 'No bio.') + '\n\nAccount made ' + monthYear(u.created) + ' (' + age(u.created) + ' ago). ' + fmt(u.followers) + ' followers, following ' + fmt(u.following) + ', ' + fmt(u.posts) + ' posts.', [
			['Open profile', '', function () { close(); location.href = '/' + u.handle }],
			[ui.selected[u.id] ? 'Unselect' : 'Select', 'pri', function () { toggle(u.id) }],
		])
	}

	function renderBar() {
		var bar = ui.barEl
		bar.innerHTML = ''
		var n = Object.keys(ui.selected).length
		if (blocking) {
			var verb = blocking.mode === 'unblock' ? 'Unblocking' : blocking.mode === 'remove' ? 'Removing' : 'Blocking'
			bar.appendChild(h('div', { cls: 'n', text: verb + ' ' + (blocking.done + blocking.failed) + ' / ' + blocking.total + (blocking.failed ? ' (' + blocking.failed + ' failed)' : '') + (blocking.note ? ' · ' + blocking.note : '') }))
			bar.appendChild(h('button', { text: 'Stop', on: { click: function () { blocking.stop = true } } }))
			return
		}
		bar.appendChild(h('div', { cls: 'n', text: n ? n + ' selected' : fmt(ui.view.length) + ' shown · tap to select, hold for a range' }))
		if (!n) return
		var ids = function () { var all = Object.keys(ui.selected); var order = ui.view.filter(function (id) { return ui.selected[id] }); return order.concat(all.filter(function (id) { return order.indexOf(id) < 0 })) }
		bar.appendChild(h('button', { text: 'Remove', on: { click: function () {
			ask('Remove ' + n + ' follower' + (n === 1 ? '' : 's') + '?', 'Blocks and right away unblocks them: they stop following you but aren\'t left blocked (they can follow you again).', [['Remove ' + n, 'red', function () { runBlocks(ids(), 'remove') }]])
		} } }))
		bar.appendChild(h('button', { cls: 'red', text: 'Block ' + n, on: { click: function () {
			ask('Block ' + n + ' account' + (n === 1 ? '' : 's') + '?', 'They\'re blocked one by one, about one a second (X may make it wait now and then). You can undo the last block run afterwards.', [['Block ' + n, 'red', function () { runBlocks(ids(), 'block') }]])
		} } }))
	}

	function ask(title, text, buttons) {
		var card = h('div', { cls: 'card' }, [
			h('b', { text: title, style: 'font-size:18px' }),
			h('p', { text: text, style: 'white-space:pre-wrap' }),
			h('div', { cls: 'bt' }, buttons.map(function (b) { return h('button', { cls: b[1], text: b[0], on: { click: function () { dismiss(); b[2]() } } }) }).concat([h('button', { text: 'Cancel', on: { click: dismiss } })])),
		])
		var m = h('div', { cls: 'modal', on: { click: function (e) { if (e.target === m) dismiss() } } }, [card])
		function dismiss() { ui.confirm = null; m.remove() }
		ui.confirm = m
		ui.shadow.appendChild(m)
	}

	function render() {
		if (!ui.open) return
		mount()
		if (!ui.built || ui.builtFor !== stamp()) { build(); return }
		if (ui.dirty) renderList()
		renderBar()
		renderStatus()
	}

	function open() {
		restore()
		ui.open = true
		ui.status = ''
		mount()
		ui.root.style.display = ''
		build()
		try { N && N.overlay(true) } catch (e) {}
		if (!S.order.length && S.owner && !load) startLoad('full')
	}
	function close() {
		ui.open = false
		if (ui.root) ui.root.style.display = 'none'
		try { N && N.overlay(false) } catch (e) {}
	}
	function toast(t) { ui.status = t; render() }

	window.__xfs = {
		open: open,
		close: close,
		// Back button: closes a dialog, then the list; false if nothing was open.
		back: function () {
			if (ui.confirm) { ui.confirm.remove(); ui.confirm = null; return true }
			if (ui.open) { close(); return true }
			return false
		},
		loggedIn: function () { return !!selfId() },
		isOpen: function () { return ui.open },
		_state: function () { return S },
	}
	// After a full page load the scroll fallback carries on.
	var resume = sessionStorage.getItem('xfs-resume')
	var resumed = resume
	if (resume) {
		sessionStorage.removeItem('xfs-resume')
		setTimeout(function () { startLoad(resume); open() }, 1500)
	}
	log('ready on ' + location.pathname + (selfId() ? ' (logged in)' : ''))
})()
