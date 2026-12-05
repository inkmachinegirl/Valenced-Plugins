/**
 * The page in the WebView that remakes a GIF at sticker size. The GIF encoder (LZW, median-cut
 * palette, nearest colour) is Tweet to GIF's, copied unchanged; what's new here is reading GIF and
 * WebP frames (ImageDecoder), transparency, and fitting into a square.
 *
 * Sources:
 * - a video (Tenor and Giphy send their GIFs as MP4): played in a <video> and grabbed frame by
 *   frame by seeking, at `fps`;
 * - a GIF or animated WebP (favorites, images from chats): decoded frame by frame with WebCodecs'
 *   ImageDecoder, keeping each frame's own timing.
 *
 * Each frame is drawn onto a canvas that fits inside `size` x `size` (never enlarged), which is
 * also what the WebView shows while it works. One palette for the whole GIF, from up to 8 frames.
 * Opaque GIFs only store what changed between frames; GIFs with transparent pixels store whole
 * frames, each cleared before the next, so see-through parts stay see-through.
 *
 * In:  __sg.put(id, base64)       parts of the file (any length, multiple of 4 chars)
 *      __sg.run(id, options)      { mime, size, fps, maxSeconds, limit }
 *      __sg.cancel(id)
 * Out: { type: 'ready' }
 *      { id, type: 'progress', pct }
 *      { id, type: 'done', bytes, width, height, frames, chunks }
 *      { id, type: 'chunk', index, data }   the GIF, base64, in order, after 'done'
 *      { id, type: 'error', message }
 */

import { SHARED } from './encoder'

/** Bytes per 'chunk' message: a multiple of 3, so the base64 parts join into one. */
export const CHUNK_BYTES = 3 * 131072

const SCRIPT = String.raw`
(function(){
'use strict';
var CHUNK = __CHUNK__;
function post(o){ try { window.ReactNativeWebView.postMessage(JSON.stringify(o)) } catch (e) {} }

__SHARED__
// ---------------- encoder ----------------
function Encoder(W, H, pal, alpha){
  this.W = W; this.H = H; this.out = new Bytes(1 << 18);
  this.src = null; this.shown = null; this.prev = null; this.delayAt = -1;
  this.alpha = alpha; this.t1 = 12; this.t2 = 40; this.dither = 8;
  this.mask = new Uint8Array(W * H);
  this.pal = pal; this.nc = pal.length / 3;
  LOOK.fill(-1);
  var o = this.out;
  o.str('GIF89a'); o.u16(W); o.u16(H); o.byte(0xF7); o.byte(0); o.byte(0);
  var table = new Uint8Array(768); table.set(pal); o.put(table);
  o.byte(0x21); o.byte(0xFF); o.byte(11); o.str('NETSCAPE2.0'); o.byte(3); o.byte(1); o.u16(0); o.byte(0);
}
Encoder.prototype.colour = function(px, i, x, y){
  var pal = this.pal, nc = this.nc, c = nearest(pal, nc, px[i], px[i + 1], px[i + 2]);
  if (this.dither && LOOKD[LAST_KEY] > 160) {
    var off = ((BAYER[((y & 3) << 2) | (x & 3)] / 15) - 0.5) * this.dither * 2;
    c = nearest(pal, nc, px[i] + off, px[i + 1] + off, px[i + 2] + off);
  }
  return c;
};
Encoder.prototype.longer = function(delay){
  var a = this.out.a, at = this.delayAt, d = a[at] | (a[at + 1] << 8);
  d = Math.min(65535, d + delay); a[at] = d & 255; a[at + 1] = d >> 8;
};
Encoder.prototype.image = function(x0, y0, w, h, idx, dispose, delay){
  var o = this.out;
  o.byte(0x21); o.byte(0xF9); o.byte(4); o.byte((dispose << 2) | 1);
  this.delayAt = o.n; o.u16(delay); o.byte(255); o.byte(0);
  o.byte(0x2C); o.u16(x0); o.u16(y0); o.u16(w); o.u16(h); o.byte(0);
  lzw(o, idx, w * h, 8);
};
/** A frame with see-through pixels: the whole frame, cleared before the next one. */
Encoder.prototype.whole = function(px, delay){
  var W = this.W, H = this.H, idx = new Uint8Array(W * H), p = 0;
  for (var y = 0; y < H; y++) for (var x = 0; x < W; x++, p++) {
    var i = p * 4;
    idx[p] = px[i + 3] < 128 ? 255 : this.colour(px, i, x, y);
  }
  var prev = this.prev, same = !!prev;
  if (same) for (var k = 0; k < idx.length; k++) if (idx[k] !== prev[k]) { same = false; break }
  if (same && this.delayAt >= 0) return this.longer(delay);
  this.prev = idx;
  this.image(0, 0, W, H, idx, 2, delay);
};
/** An opaque frame: only the area that changed, the rest left as it was. */
Encoder.prototype.frame = function(px, delay){
  if (this.alpha) return this.whole(px, delay);
  var W = this.W, H = this.H, src = this.src, shown = this.shown, mask = this.mask, t1 = this.t1, t2 = this.t2;
  var x0 = W, y0 = H, x1 = -1, y1 = -1, p, i, x, y;
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    p = y * W + x; i = p * 4;
    var ch = 1;
    if (src) {
      var j = p * 3;
      var d1 = Math.abs(px[i] - src[j]) + Math.abs(px[i + 1] - src[j + 1]) + Math.abs(px[i + 2] - src[j + 2]);
      var d2 = Math.abs(px[i] - shown[j]) + Math.abs(px[i + 1] - shown[j + 1]) + Math.abs(px[i + 2] - shown[j + 2]);
      if (d1 <= t1 && d2 <= t2) ch = 0;
    }
    mask[p] = ch;
    if (ch) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  }
  if (!src) { this.src = new Uint8Array(W * H * 3); this.shown = new Uint8Array(W * H * 3); src = this.src; shown = this.shown }
  for (p = 0; p < W * H; p++) { src[p * 3] = px[p * 4]; src[p * 3 + 1] = px[p * 4 + 1]; src[p * 3 + 2] = px[p * 4 + 2] }
  if (x1 < 0) {
    if (this.delayAt >= 0) return this.longer(delay);
    x0 = 0; y0 = 0; x1 = 0; y1 = 0; mask[0] = 1;
  }
  var bw = x1 - x0 + 1, bh = y1 - y0 + 1, idx = new Uint8Array(bw * bh), q = 0, pal = this.pal;
  for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++, q++) {
    p = y * W + x;
    if (!mask[p]) { idx[q] = 255; continue }
    var c = this.colour(px, p * 4, x, y);
    idx[q] = c;
    var j2 = p * 3; shown[j2] = pal[c * 3]; shown[j2 + 1] = pal[c * 3 + 1]; shown[j2 + 2] = pal[c * 3 + 2];
  }
  this.image(x0, y0, bw, bh, idx, 1, delay);
};
Encoder.prototype.finish = function(){ this.out.byte(0x3B); return this.out.a.subarray(0, this.out.n) };

// ---------------- sources ----------------
var parts = {}, stop = {};
function wait(el, ev, ms){
  return new Promise(function(ok, no){
    var t = setTimeout(function(){ el.removeEventListener(ev, h); no(new Error('timeout:' + ev)) }, ms);
    function h(){ clearTimeout(t); el.removeEventListener(ev, h); ok() }
    el.addEventListener(ev, h);
  });
}
function seek(v, t){ if (Math.abs(v.currentTime - t) < 0.0005) return Promise.resolve(); var p = wait(v, 'seeked', 8000); v.currentTime = t; return p }
function bytesOf(id){
  var bin = atob((parts[id] || []).join('')); delete parts[id];
  var u8 = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

/** A source: { w, h, count, get(k) -> Promise<{ draw(ctx, W, H), delay }>, close() } */
function fromVideo(u8, o){
  var v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  var url = URL.createObjectURL(new Blob([u8], { type: o.mime }));
  v.src = url;
  document.body.appendChild(v);
  return wait(v, 'loadeddata', 20000).then(function(){
    var dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 3;
    var fps = o.fps, count = Math.max(1, Math.min(Math.ceil(dur * fps - 0.01), Math.round(o.maxSeconds * fps)));
    var cs = function(k){ return Math.round(k * 100 / fps) };
    return {
      w: v.videoWidth, h: v.videoHeight, count: count,
      get: function(k){
        return seek(v, Math.min(k / fps, Math.max(0, dur - 0.001))).then(function(){
          return { draw: function(ctx, W, H){ ctx.drawImage(v, 0, 0, W, H) }, delay: Math.max(2, cs(k + 1) - cs(k)) };
        });
      },
      close: function(){ v.pause(); v.remove(); URL.revokeObjectURL(url) },
    };
  }, function(){ v.remove(); throw new Error("The GIF's video couldn't be played here") });
}

function fromImage(u8, o){
  if (typeof ImageDecoder !== 'function')
    throw new Error("This phone's WebView can't read GIF files. Update Android System WebView from the Play Store.");
  var dec = new ImageDecoder({ data: u8, type: o.mime });
  // The frame count is only there once the track list is ready (completed alone isn't enough).
  return dec.tracks.ready.then(function(){ return dec.completed }).then(function(){
    var track = dec.tracks.selectedTrack, all = Math.max(1, (track && track.frameCount) || 1);
    return dec.decode({ frameIndex: 0 }).then(function(first){
      var w = first.image.displayWidth, h = first.image.displayHeight;
      first.image.close();
      // Frames until maxSeconds; each frame keeps its own delay (duration is in microseconds).
      return {
        w: w, h: h, count: all,
        get: function(k){
          return dec.decode({ frameIndex: k }).then(function(r){
            var img = r.image, us = img.duration;
            var delay = us ? Math.max(2, Math.round(us / 10000)) : 10;
            return { draw: function(ctx, W, H){ ctx.drawImage(img, 0, 0, W, H); img.close() }, delay: delay };
          });
        },
        close: function(){ try { dec.close() } catch (e) {} },
      };
    });
  });
}

// ---------------- jobs ----------------
function run(id, o){
  var u8 = bytesOf(id);
  var open = /^video\//.test(o.mime) ? fromVideo(u8, o) : Promise.resolve().then(function(){ return fromImage(u8, o) });
  return open.then(function(src){ return make(id, src, o) });
}

function make(id, src, o){
  var scale = Math.min(1, o.size / Math.max(src.w, src.h));
  var W = Math.max(2, Math.round(src.w * scale)), H = Math.max(2, Math.round(src.h * scale));
  var c = document.getElementById('c'); c.width = W; c.height = H;
  var ctx = c.getContext('2d', { willReadFrequently: true });
  function grab(k){
    return src.get(k).then(function(f){
      ctx.clearRect(0, 0, W, H);
      f.draw(ctx, W, H);
      return { px: ctx.getImageData(0, 0, W, H).data, delay: f.delay };
    });
  }
  // Palette (and whether anything is see-through) from up to 8 frames spread over the GIF.
  HIST.fill(0); SR.fill(0); SG.fill(0); SB.fill(0);
  var picks = [], n = Math.min(8, src.count), alpha = false;
  for (var s = 0; s < n; s++) picks.push(Math.floor((s + 0.5) * src.count / n));
  function sample(i){
    if (i >= picks.length) return Promise.resolve();
    return grab(picks[i]).then(function(f){
      var px = f.px;
      for (var p = 0; p < px.length; p += 4) {
        if (px[p + 3] < 128) { alpha = true; continue }
        var key = ((px[p] >> 3) << 10) | ((px[p + 1] >> 3) << 5) | (px[p + 2] >> 3);
        HIST[key]++; SR[key] += px[p]; SG[key] += px[p + 1]; SB[key] += px[p + 2];
      }
      if (stop[id]) throw new Error('cancelled');
      return sample(i + 1);
    });
  }
  return sample(0).then(function(){
    var pal = medianCut(255);
    if (!pal.length) pal = new Uint8Array([0, 0, 0]);
    var enc = new Encoder(W, H, pal, alpha), k = 0, cs = 0, lastPost = 0, limit = o.maxSeconds * 100;
    function next(){
      if (k >= src.count || cs >= limit) return Promise.resolve();
      return grab(k).then(function(f){
        enc.frame(f.px, f.delay);
        k++; cs += f.delay;
        if (stop[id]) throw new Error('cancelled');
        if (enc.out.n > o.limit) throw new Error('This GIF is too big to upload here, even at sticker size');
        var now = Date.now();
        if (now - lastPost > 200) { lastPost = now; post({ id: id, type: 'progress', pct: Math.round(k * 100 / src.count) }) }
        return next();
      });
    }
    return next().then(function(){
      var gif = enc.finish();
      return { gif: gif, width: W, height: H, frames: k };
    });
  }).then(function(res){ src.close(); return res }, function(e){ src.close(); throw e });
}

function send(id, res){
  var gif = res.gif, chunks = Math.ceil(gif.length / CHUNK);
  post({ id: id, type: 'done', bytes: gif.length, width: res.width, height: res.height, frames: res.frames, chunks: chunks });
  for (var n = 0; n < chunks; n++) {
    var part = gif.subarray(n * CHUNK, Math.min(gif.length, (n + 1) * CHUNK)), s = '';
    for (var i = 0; i < part.length; i += 0x8000) s += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    post({ id: id, type: 'chunk', index: n, data: btoa(s) });
  }
}

window.__sg = {
  put: function(id, b64){ (parts[id] = parts[id] || []).push(b64) },
  cancel: function(id){ stop[id] = true; delete parts[id] },
  run: function(id, o){
    run(id, o).then(function(res){ send(id, res) }).catch(function(e){
      post({ id: id, type: 'error', message: String(e && e.message || e) });
    }).then(function(){ delete stop[id] });
  },
};
post({ type: 'ready' });
})();
`

export const PAGE_HTML =
	'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
	'<style>html,body{margin:0;background:transparent;height:100%;overflow:hidden;display:flex;align-items:center;justify-content:center}' +
	'video{position:absolute;width:1px;height:1px;opacity:0}canvas{max-width:100%;max-height:100%}</style>' +
	'</head><body><canvas id="c" width="1" height="1"></canvas><script>' +
	SCRIPT.replace('__CHUNK__', String(CHUNK_BYTES)).replace(
		'__SHARED__',
		() => SHARED,
	) +
	'</script></body></html>'
