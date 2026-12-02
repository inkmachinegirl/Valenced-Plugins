/**
 * The page in the WebView that turns a video into a GIF: plays it, grabs frames onto a canvas and
 * encodes them. No libraries: the palette (median cut), dithering and LZW compression are below.
 *
 * - Each frame gets its own palette of up to 255 colours, made from the pixels that changed.
 * - Pixels that didn't change since the last frame are left transparent and the frame is cropped
 *   to the changed area, so still backgrounds cost almost nothing.
 * - Frames are grabbed while the video plays (requestVideoFrameCallback), pausing it whenever the
 *   encoder falls behind; without that API (or if playback stalls) it seeks frame by frame.
 * - Size fitting: the GIF's size is projected while it's made; if it's going to be too big it
 *   starts again at the step on LADDER the size says should fit (size grows roughly with
 *   fps x width^2), instead of finishing first.
 *
 * In:  __xg.put(id, base64)       parts of the video (any length, multiple of 4 chars)
 *      __xg.run(id, options)      { start, end, maxSeconds, limit, step, quality, mime }
 *      __xg.cancel(id)
 * Out: { type: 'ready' }
 *      { id, type: 'progress', stage, pct, fps, width }
 *      { id, type: 'done', bytes, width, height, fps, seconds, cut, lowered, chunks }
 *      { id, type: 'chunk', index, data }   the GIF, base64, in order, after 'done'
 *      { id, type: 'error', message }
 */

/** (fps, width), best first. Shared with the plugin for its quality setting. */
export const LADDER: Array<[number, number]> = [
	[30, 560],
	[24, 560],
	[20, 560],
	[20, 480],
	[15, 480],
	[15, 400],
	[12, 360],
	[10, 320],
	[10, 280],
	[8, 240],
	[6, 200],
	[5, 160],
]
export const START_STEP: Record<string, number> = { best: 0, balanced: 4, small: 7 }

/** Bytes per 'chunk' message: a multiple of 3, so the base64 parts join into one. */
export const CHUNK_BYTES = 3 * 131072

const SCRIPT = String.raw`
(function(){
'use strict';
var LADDER = __LADDER__, CHUNK = __CHUNK__;
function post(o){ try { window.ReactNativeWebView.postMessage(JSON.stringify(o)) } catch (e) {} }

// ---------------- bytes ----------------
function Bytes(n){ this.a = new Uint8Array(n || 65536); this.n = 0 }
Bytes.prototype.need = function(k){
  if (this.n + k <= this.a.length) return;
  var s = this.a.length * 2; while (s < this.n + k) s *= 2;
  var b = new Uint8Array(s); b.set(this.a.subarray(0, this.n)); this.a = b;
};
Bytes.prototype.byte = function(v){ this.need(1); this.a[this.n++] = v };
Bytes.prototype.u16 = function(v){ this.need(2); this.a[this.n++] = v & 255; this.a[this.n++] = (v >> 8) & 255 };
Bytes.prototype.put = function(arr){ this.need(arr.length); this.a.set(arr, this.n); this.n += arr.length };
Bytes.prototype.str = function(s){ for (var i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)) };

// ---------------- LZW (GIF variant, 12-bit max) ----------------
var HT = new Int32Array(1 << 20), HS = new Int32Array(1 << 20), gen = 0;
function lzw(out, px, n, minSize){
  var clear = 1 << minSize, eoi = clear + 1, init = minSize + 1;
  var size = init, maxcode = (1 << size) - 1, free = clear + 2, clearFlag = false;
  var acc = 0, bits = 0, block = new Uint8Array(255), bl = 0;
  function flushBlock(){ if (bl) { out.byte(bl); out.put(block.subarray(0, bl)); bl = 0 } }
  function emit(code){
    acc |= code << bits; bits += size;
    while (bits >= 8) { block[bl++] = acc & 255; if (bl === 255) flushBlock(); acc >>>= 8; bits -= 8 }
    if (free > maxcode || clearFlag) {
      if (clearFlag) { size = init; maxcode = (1 << size) - 1; clearFlag = false }
      else { size++; maxcode = size === 12 ? 4096 : (1 << size) - 1 }
    }
  }
  out.byte(minSize);
  gen++;
  emit(clear);
  var ent = px[0];
  for (var i = 1; i < n; i++) {
    var c = px[i], key = (c << 12) | ent;
    if (HS[key] === gen) { ent = HT[key]; continue }
    emit(ent); ent = c;
    if (free < 4096) { HT[key] = free++; HS[key] = gen }
    else { gen++; free = clear + 2; clearFlag = true; emit(clear) }
  }
  emit(ent); emit(eoi);
  if (bits > 0) { block[bl++] = acc & 255; if (bl === 255) flushBlock() }
  flushBlock();
  out.byte(0);
}

// ---------------- palette: median cut on a 5-bit histogram ----------------
var HIST = new Uint32Array(32768), SR = new Uint32Array(32768), SG = new Uint32Array(32768), SB = new Uint32Array(32768);
function medianCut(max){
  // Boxes as [r0,r1,g0,g1,b0,b1,count]
  function shrink(b){
    var r0 = 31, r1 = 0, g0 = 31, g1 = 0, b0 = 31, b1 = 0, n = 0;
    for (var r = b[0]; r <= b[1]; r++) for (var g = b[2]; g <= b[3]; g++) {
      var base = (r << 10) | (g << 5);
      for (var bb = b[4]; bb <= b[5]; bb++) {
        var h = HIST[base | bb]; if (!h) continue;
        n += h;
        if (r < r0) r0 = r; if (r > r1) r1 = r; if (g < g0) g0 = g; if (g > g1) g1 = g; if (bb < b0) b0 = bb; if (bb > b1) b1 = bb;
      }
    }
    return n ? [r0, r1, g0, g1, b0, b1, n] : null;
  }
  var first = shrink([0, 31, 0, 31, 0, 31]);
  if (!first) return new Uint8Array(0);
  var boxes = [first];
  while (boxes.length < max) {
    var bi = -1, best = 0;
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i], len = Math.max(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
      if (len === 0) continue;
      var score = b[6] * len;
      if (score > best) { best = score; bi = i }
    }
    if (bi < 0) break;
    var B = boxes[bi], lr = B[1] - B[0], lg = B[3] - B[2], lb = B[5] - B[4];
    var axis = lr >= lg && lr >= lb ? 0 : lg >= lb ? 2 : 4;
    var lo = B[axis], hi = B[axis + 1], half = B[6] / 2, run = 0, cut = lo;
    for (var v = lo; v < hi; v++) {
      var s = 0;
      for (var r = (axis === 0 ? v : B[0]); r <= (axis === 0 ? v : B[1]); r++)
        for (var g = (axis === 2 ? v : B[2]); g <= (axis === 2 ? v : B[3]); g++)
          for (var bb = (axis === 4 ? v : B[4]); bb <= (axis === 4 ? v : B[5]); bb++) s += HIST[(r << 10) | (g << 5) | bb];
      run += s; cut = v;
      if (run >= half) break;
    }
    var A = B.slice(), C = B.slice();
    A[axis + 1] = cut; C[axis] = cut + 1;
    A = shrink(A); C = shrink(C);
    boxes.splice(bi, 1);
    if (A) boxes.push(A); if (C) boxes.push(C);
  }
  var pal = new Uint8Array(boxes.length * 3);
  for (var k = 0; k < boxes.length; k++) {
    var b2 = boxes[k], n = 0, tr = 0, tg = 0, tb = 0;
    for (var r2 = b2[0]; r2 <= b2[1]; r2++) for (var g2 = b2[2]; g2 <= b2[3]; g2++) for (var c2 = b2[4]; c2 <= b2[5]; c2++) {
      var id = (r2 << 10) | (g2 << 5) | c2, h2 = HIST[id]; if (!h2) continue;
      n += h2; tr += SR[id]; tg += SG[id]; tb += SB[id];
    }
    pal[k * 3] = Math.round(tr / n); pal[k * 3 + 1] = Math.round(tg / n); pal[k * 3 + 2] = Math.round(tb / n);
  }
  return pal;
}

// ---------------- frames ----------------
var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
var LOOK = new Int16Array(32768), LOOKD = new Float32Array(32768), LAST_KEY = 0;
/** The palette entry nearest a colour, cached per 5-bit colour (LOOKD keeps the distance). */
function nearest(pal, nc, r, g, b){
  r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
  var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3), c = LOOK[key];
  LAST_KEY = key;
  if (c >= 0) return c;
  var cr = ((key >> 10) << 3) + 4, cg = (((key >> 5) & 31) << 3) + 4, cb = ((key & 31) << 3) + 4, bd = 1e9;
  for (var m = 0; m < nc; m++) {
    var dr = cr - pal[m * 3], dg = cg - pal[m * 3 + 1], db = cb - pal[m * 3 + 2];
    var dd = dr * dr * 2 + dg * dg * 4 + db * db * 3;
    if (dd < bd) { bd = dd; c = m }
  }
  LOOK[key] = c; LOOKD[key] = bd;
  return c;
}
function Encoder(W, H, q, pal){
  this.W = W; this.H = H; this.out = new Bytes(1 << 20);
  this.src = null; this.shown = null; this.delayAt = -1;
  // Noise allowed before a pixel counts as changed, and how far the shown colour may drift.
  this.t1 = q === 'best' ? 9 : q === 'small' ? 24 : 15;
  this.t2 = q === 'best' ? 36 : q === 'small' ? 72 : 48;
  this.dither = q === 'small' ? 6 : 10;
  this.mask = new Uint8Array(W * H);
  this.pal = pal; this.nc = pal.length / 3;
  LOOK.fill(-1);
  var o = this.out;
  o.str('GIF89a'); o.u16(W); o.u16(H); o.byte(0xF7); o.byte(0); o.byte(0);
  var table = new Uint8Array(768); table.set(pal); o.put(table);
  o.byte(0x21); o.byte(0xFF); o.byte(11); o.str('NETSCAPE2.0'); o.byte(3); o.byte(1); o.u16(0); o.byte(0);
}
Encoder.prototype.frame = function(px, delay){
  var W = this.W, H = this.H, src = this.src, shown = this.shown, mask = this.mask, t1 = this.t1, t2 = this.t2;
  var x0 = W, y0 = H, x1 = -1, y1 = -1, p, i, x, y;
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    p = y * W + x; i = p * 4;
    var r = px[i], g = px[i + 1], b = px[i + 2], ch = 1;
    if (src) {
      var j = p * 3;
      var d1 = Math.abs(r - src[j]) + Math.abs(g - src[j + 1]) + Math.abs(b - src[j + 2]);
      var d2 = Math.abs(r - shown[j]) + Math.abs(g - shown[j + 1]) + Math.abs(b - shown[j + 2]);
      if (d1 <= t1 && d2 <= t2) ch = 0;
    }
    mask[p] = ch;
    if (ch) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  }
  if (!src) { this.src = new Uint8Array(W * H * 3); this.shown = new Uint8Array(W * H * 3); src = this.src; shown = this.shown }
  // Remember the source (for the noise test) whether or not it changed.
  for (p = 0; p < W * H; p++) { src[p * 3] = px[p * 4]; src[p * 3 + 1] = px[p * 4 + 1]; src[p * 3 + 2] = px[p * 4 + 2] }
  if (x1 < 0) {  // nothing changed: the previous frame stays up longer
    if (this.delayAt >= 0) {
      var a = this.out.a, at = this.delayAt, d = a[at] | (a[at + 1] << 8);
      d = Math.min(65535, d + delay); a[at] = d & 255; a[at + 1] = d >> 8;
      return;
    }
    x0 = 0; y0 = 0; x1 = 0; y1 = 0; mask[0] = 1;
  }
  var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  var area = bw * bh, pal = this.pal, nc = this.nc;
  var idx = new Uint8Array(area), q = 0, dith = this.dither;
  for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++, q++) {
    p = y * W + x;
    if (!mask[p]) { idx[q] = 255; continue }
    i = p * 4;
    // A colour close to one in the palette is used as it is (flat areas stay clean); others are
    // dithered.
    var c = nearest(pal, nc, px[i], px[i + 1], px[i + 2]);
    if (dith && LOOKD[LAST_KEY] > 160) {
      var off = ((BAYER[((y & 3) << 2) | (x & 3)] / 15) - 0.5) * dith * 2;
      c = nearest(pal, nc, px[i] + off, px[i + 1] + off, px[i + 2] + off);
    }
    idx[q] = c;
    var j2 = p * 3; shown[j2] = pal[c * 3]; shown[j2 + 1] = pal[c * 3 + 1]; shown[j2 + 2] = pal[c * 3 + 2];
  }
  var o = this.out;
  o.byte(0x21); o.byte(0xF9); o.byte(4); o.byte((1 << 2) | 1);
  this.delayAt = o.n; o.u16(delay); o.byte(255); o.byte(0);
  o.byte(0x2C); o.u16(x0); o.u16(y0); o.u16(bw); o.u16(bh); o.byte(0);
  lzw(o, idx, area, 8);
};
Encoder.prototype.finish = function(){ this.out.byte(0x3B); return this.out.a.subarray(0, this.out.n) };

// ---------------- jobs ----------------
var parts = {}, stop = {};
function nextStep(i, size, limit){
  var f = LADDER[i][0], w = LADDER[i][1], budget = f * w * w * (limit / size) * 0.85;
  for (var j = i + 1; j < LADDER.length; j++) if (LADDER[j][0] * LADDER[j][1] * LADDER[j][1] <= budget) return j;
  return LADDER.length - 1;
}
function wait(el, ev, ms){
  return new Promise(function(ok, no){
    var t = setTimeout(function(){ el.removeEventListener(ev, h); no(new Error('timeout:' + ev)) }, ms);
    function h(){ clearTimeout(t); el.removeEventListener(ev, h); ok() }
    el.addEventListener(ev, h);
  });
}
function seek(v, t){ if (Math.abs(v.currentTime - t) < 0.0005) return Promise.resolve(); var p = wait(v, 'seeked', 8000); v.currentTime = t; return p }
function Restart(projected){ this.restart = true; this.projected = projected }

function video(id, mime){
  var v = document.getElementById('v');
  if (v) v.remove();
  var bin = atob(parts[id].join('')); delete parts[id];
  var u8 = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  v = document.createElement('video');
  v.id = 'v'; v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  v.src = URL.createObjectURL(new Blob([u8], { type: mime || 'video/mp4' }));
  document.body.appendChild(v);
  return wait(v, 'loadeddata', 20000).then(function(){ return v }, function(){ throw new Error("The video couldn't be played here") });
}

/** One palette for the whole GIF, from frames spread over the clip. */
function sample(v, o){
  var vw = v.videoWidth, vh = v.videoHeight, W = Math.min(240, vw), H = Math.max(1, Math.round(W * vh / vw));
  var c = document.getElementById('c'); c.width = W; c.height = H;
  var ctx = c.getContext('2d', { willReadFrequently: true });
  HIST.fill(0); SR.fill(0); SG.fill(0); SB.fill(0);
  var n = Math.min(8, Math.max(2, Math.ceil(o.seconds))), i = 0;
  function next(){
    if (i >= n) return Promise.resolve(medianCut(255));
    var t = o.start + (i + 0.5) * o.seconds / n; i++;
    post({ id: o.id, type: 'progress', stage: 'colours', pct: Math.round(i * 100 / n) });
    return seek(v, t).then(function(){
      ctx.drawImage(v, 0, 0, W, H);
      var px = ctx.getImageData(0, 0, W, H).data;
      for (var p = 0; p < px.length; p += 4) {
        var id = ((px[p] >> 3) << 10) | ((px[p + 1] >> 3) << 5) | (px[p + 2] >> 3);
        HIST[id]++; SR[id] += px[p]; SG[id] += px[p + 1]; SB[id] += px[p + 2];
      }
      return next();
    });
  }
  return next().then(function(pal){ return pal.length ? pal : new Uint8Array([0, 0, 0]) });
}

function encodeAt(id, v, o, step){
  var fps = LADDER[step][0], vw = v.videoWidth, vh = v.videoHeight;
  var W = Math.min(LADDER[step][1], vw - (vw % 2)); var H = Math.max(2, Math.round(W * vh / vw / 2) * 2);
  var c = document.getElementById('c'); c.width = W; c.height = H;
  var ctx = c.getContext('2d', { willReadFrequently: true });
  var enc = new Encoder(W, H, o.quality, o.pal);
  var total = Math.max(1, Math.round(o.seconds * fps));
  var cs = function(k){ return Math.round(k * 100 / fps) };
  var t = function(k){ return o.start + k / fps };
  var done = 0, lastPost = 0;

  var spent = 0, taken = 0;
  function take(k0, k1){
    var t0 = Date.now();
    ctx.drawImage(v, 0, 0, W, H);
    enc.frame(ctx.getImageData(0, 0, W, H).data, Math.max(2, cs(k1 + 1) - cs(k0)));
    done = k1 + 1;
    var now = Date.now();
    if (now - lastPost > 250) { lastPost = now; post({ id: id, type: 'progress', stage: 'gif', pct: Math.round(done * 100 / total), fps: fps, width: W }) }
    var secs = done / fps;
    if (step < LADDER.length - 1 && secs >= Math.max(1.5, o.seconds * 0.2) && done < total) {
      var projected = enc.out.n * total / done;
      if (projected > o.limit * 1.15) throw new Restart(projected);
    }
    if (stop[id]) throw new Error('cancelled');
    spent += Date.now() - t0; taken++;
  }
  // Playback speed the encoder keeps up with: slower on slow phones, never faster than real time (frames would be skipped).
  function pace(){
    if (taken < 3) return;
    var per = spent / taken, want = (1000 / fps) / (per * 1.4);
    want = want < 0.1 ? 0.1 : want > 1 ? 1 : want;
    if (Math.abs(want - v.playbackRate) / v.playbackRate > 0.15) v.playbackRate = want;
  }

  function bySeeking(from){
    var k = from;
    function loop(){
      if (k >= total) return Promise.resolve();
      return seek(v, t(k)).then(function(){ take(k, k); k++; return loop() });
    }
    return loop();
  }

  function byPlaying(){
    if (typeof v.requestVideoFrameCallback !== 'function') return bySeeking(0);
    return seek(v, o.start).then(function(){
      take(0, 0);
      if (total === 1) return;
      return new Promise(function(ok, no){
        var k = 1, finished = false, last = Date.now();
        function end(e){ if (finished) return; finished = true; v.pause(); clearInterval(watch); e ? no(e) : ok() }
        var watch = setInterval(function(){
          if (finished) return;
          if (Date.now() - last > 4000) {  // stalled: go on frame by frame
            finished = true; clearInterval(watch); v.pause();
            bySeeking(k).then(ok, no);
          }
        }, 500);
        function onFrame(now, meta){
          if (finished) return;
          last = Date.now();
          var mt = meta && typeof meta.mediaTime === 'number' ? meta.mediaTime : v.currentTime;
          try {
            if (k < total && t(k) <= mt + 0.001) {
              var k1 = k; while (k1 + 1 < total && t(k1 + 1) <= mt + 0.001) k1++;
              take(k, k1); k = k1 + 1; pace();
            }
          } catch (e) { return end(e) }
          if (k >= total || mt >= o.start + o.seconds) return end();
          v.requestVideoFrameCallback(onFrame);
        }
        v.addEventListener('ended', function once(){ v.removeEventListener('ended', once); if (!finished) { if (k < total) { try { take(k, total - 1) } catch (e) { return end(e) } } end() } });
        v.requestVideoFrameCallback(onFrame);
        v.playbackRate = 0.5;
        var p = v.play(); if (p && p.catch) p.catch(function(){ finished = true; clearInterval(watch); bySeeking(k).then(ok, no) });
      });
    });
  }

  return byPlaying().then(function(){
    var gif = enc.finish();
    return { gif: gif, width: W, height: H, fps: fps };
  });
}

function send(id, res, extra){
  var gif = res.gif, chunks = Math.ceil(gif.length / CHUNK);
  var msg = { id: id, type: 'done', bytes: gif.length, width: res.width, height: res.height, fps: res.fps, chunks: chunks };
  for (var key in extra) msg[key] = extra[key];
  post(msg);
  for (var n = 0; n < chunks; n++) {
    var part = gif.subarray(n * CHUNK, Math.min(gif.length, (n + 1) * CHUNK)), s = '';
    for (var i = 0; i < part.length; i += 0x8000) s += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    post({ id: id, type: 'chunk', index: n, data: btoa(s) });
  }
}

window.__xg = {
  put: function(id, b64){ (parts[id] = parts[id] || []).push(b64) },
  cancel: function(id){ stop[id] = true; delete parts[id]; var v = document.getElementById('v'); if (v) v.pause() },
  run: function(id, o){
    var first = o.step;
    video(id, o.mime).then(function(v){
      var dur = isFinite(v.duration) ? v.duration : 0;
      var start = Math.max(0, o.start || 0);
      if (dur && start >= dur) throw new Error('The video is only ' + dur.toFixed(1) + 's long');
      var want = o.end != null ? o.end - start : (dur ? dur - start : o.maxSeconds);
      if (want <= 0) throw new Error('The end has to be after the start');
      var job = { id: id, start: start, seconds: Math.min(want, o.maxSeconds), limit: o.limit, quality: o.quality };
      var cut = want > o.maxSeconds + 0.05, step = o.step, tries = 0;
      function attempt(){
        if (tries++ >= 6) throw new Error('Couldn\'t make it small enough');
        post({ id: id, type: 'progress', stage: 'gif', pct: 0, fps: LADDER[step][0], width: LADDER[step][1] });
        return encodeAt(id, v, job, step).then(function(res){
          if (res.gif.length <= o.limit) return send(id, res, { seconds: job.seconds, cut: cut, lowered: step - first });
          if (step >= LADDER.length - 1) throw new Error('Even at the lowest quality the GIF is too big. Try a shorter part with start and end.');
          step = nextStep(step, res.gif.length, o.limit); return attempt();
        }, function(e){
          if (e && e.restart) { step = nextStep(step, e.projected, o.limit); return attempt() }
          throw e;
        });
      }
      return sample(v, job).then(function(pal){ job.pal = pal; return attempt() });
    }).catch(function(e){
      post({ id: id, type: 'error', message: String(e && e.message || e) });
    }).then(function(){ delete stop[id] });
  }
};
post({ type: 'ready' });
})();
`

export const PAGE_HTML =
	'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
	'<style>html,body{margin:0;background:#000;height:100%;overflow:hidden}video{width:100vw;height:100vh;object-fit:contain;display:block}canvas{display:none}</style>' +
	'</head><body><canvas id="c"></canvas><script>' +
	SCRIPT.replace('__LADDER__', JSON.stringify(LADDER)).replace('__CHUNK__', String(CHUNK_BYTES)) +
	'</script></body></html>'
