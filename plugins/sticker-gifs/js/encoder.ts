/**
 * Tweet to GIF's GIF encoder parts, copied unchanged from its page.ts (Satou's, same repo): byte
 * buffer, LZW compression, median-cut palette and nearest-colour lookup. Page code, inserted into
 * the WebView's script by page.ts.
 */
export const SHARED = String.raw`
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
`
