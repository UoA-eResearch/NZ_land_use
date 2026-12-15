// LiDAR catchment tracing: reads the LINZ national 1 m LiDAR DEM (and the 8 m contour DEM where there is no
// LiDAR) straight from the public nz-elevation bucket, routes flow with a priority-flood D8 and traces the
// catchment upstream of an outlet. Used by catchment.js to sharpen the 100 m outline.
(function () {
  'use strict';
  var LERC_URL = 'https://cdn.jsdelivr.net/npm/lerc@4.2.0/LercDecode.js';
  var GX = 988000, GY = 6234000, SW = 24000, SH = 36000;           // Topo50 sheet grid in NZTM2000
  var ROWS = 'AS AT AU AV AW AX AY AZ BA BB BC BD BE BF BG BH BJ BK BL BM BN BP BQ BR BS BT BU BV BW BX BY BZ CA CB CC CD CE CF CG CH CJ CK'.split(' ');
  var RES = [2, 4, 8, 16], MAXCELLS = 3e6;
  var BPP = { 2: 0.8, 4: 0.8, 8: 0.9, 16: 1.0 };                  // rough compressed bytes per pixel, for the size estimate
  var E0 = 1000000, N1 = 6250000, FR = 100;                          // the 100 m flow grid (catchment.js)
  var DX = [0, 0, 1, 1, 1, 0, -1, -1, -1], DY = [0, -1, -1, 0, 1, 1, 1, 0, -1], OPP = [0, 5, 6, 7, 8, 1, 2, 3, 4];
  var index = null, lercP = null, files = new Map(), stats = { bytes: 0 };
  var tick = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

  function loadIndex() {
    if (!index) index = fetch('data/lidar_sheets.json').then(function (r) { if (!r.ok) throw new Error('sheet index ' + r.status); return r.json(); })
      .then(function (d) { d.has1 = new Set(d.dem1); d.has8 = new Set(d.dem8); return d; })
      .catch(function (e) { index = null; throw e; });
    return index;
  }
  function loadLerc() {
    if (!lercP) lercP = new Promise(function (res, rej) {
      if (window.Lerc) return res();
      var s = document.createElement('script'); s.src = LERC_URL; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () { res(); }; s.onerror = function () { rej(new Error('the LERC decoder could not be loaded')); };
      document.head.appendChild(s);
    }).then(function () { return window.Lerc.load({ locateFile: function (f) { return LERC_URL.replace(/[^/]*$/, '') + f; } }); })
      .catch(function (e) { lercP = null; throw e; });
    return lercP;
  }

  // ---------- cloud-optimised GeoTIFF with LERC tiles ----------
  async function rng(url, off, len, exact) {
    for (var attempt = 0; ; attempt++) {
      var r = await fetch(url, { headers: { Range: 'bytes=' + off + '-' + (off + len - 1) }, cache: attempt ? 'no-store' : 'default' });
      if (!(r.status === 206 || r.status === 200)) throw new Error('elevation tile request failed (' + r.status + ')');
      var b = new Uint8Array(await r.arrayBuffer()); stats.bytes += b.length;
      if (r.status === 200) b = b.subarray(off, off + len);
      if (b.length === len || (!exact && attempt)) return b;             // a short read: retry once past the browser cache
      if (attempt >= 2) throw new Error('elevation tile was cut short');
    }
  }
  function dv(u8) { return new DataView(u8.buffer, u8.byteOffset, u8.byteLength); }
  function tiffOpen(url) {
    if (!files.has(url)) files.set(url, (async function () {
      var chunks = [{ off: 0, b: await rng(url, 0, 65536, false) }];
      async function bytesAt(off, len) {
        for (var i = 0; i < chunks.length; i++) { var c = chunks[i]; if (off >= c.off && off + len <= c.off + c.b.length) return c.b.subarray(off - c.off, off - c.off + len); }
        var b = await rng(url, off, Math.max(len, 16384), false); chunks.push({ off: off, b: b }); return b.subarray(0, len);
      }
      var head = chunks[0].b, le = head[0] === 0x49, d0 = dv(head);
      if (d0.getUint16(2, le) !== 42) throw new Error('unsupported TIFF');
      var SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 11: 4, 12: 8 };
      async function vals(type, count, e) {
        var n = (SZ[type] || 1) * count, src = n <= 4 ? e.subarray(8, 12) : await bytesAt(dv(e).getUint32(8, le), n), d = dv(src), a = new Array(count);
        for (var i = 0; i < count; i++) a[i] = type === 3 ? d.getUint16(2 * i, le) : type === 4 ? d.getUint32(4 * i, le) : type === 12 ? d.getFloat64(8 * i, le) : type === 11 ? d.getFloat32(4 * i, le) : d.getUint8(i);
        return a;
      }
      var ifds = [], off = d0.getUint32(4, le), guard = 0;
      while (off && guard++ < 32) {
        var cnt = dv(await bytesAt(off, 2)).getUint16(0, le), ent = await bytesAt(off + 2, 12 * cnt + 4), I = {};
        for (var i = 0; i < cnt; i++) {
          var e = ent.subarray(12 * i, 12 * i + 12), de = dv(e), tag = de.getUint16(0, le), type = de.getUint16(2, le), count = de.getUint32(4, le);
          if (tag === 324 || tag === 325 || tag === 33550 || tag === 33922 || tag === 50674) I[tag] = await vals(type, count, e);
          else if (tag === 42113) I[tag] = String.fromCharCode.apply(null, await vals(type, count, e)).replace(/\0[\s\S]*$/, '');
          else if (tag === 256 || tag === 257 || tag === 258 || tag === 259 || tag === 322 || tag === 323 || tag === 339) I[tag] = (await vals(type, 1, e))[0];
        }
        ifds.push({ w: I[256], h: I[257], tw: I[322], th: I[323], comp: I[259] || 1, bps: I[258], off: I[324], len: I[325], scale: I[33550], tie: I[33922], nodata: I[42113] !== undefined ? parseFloat(I[42113]) : null, lerc: I[50674] });
        off = dv(ent).getUint32(12 * cnt, le);
      }
      var f = ifds[0];
      if (!f.scale || !f.tie || !f.tw) throw new Error('elevation file is not a tiled GeoTIFF');
      return { url: url, ifds: ifds, res: f.scale[0], x0: f.tie[3] - f.tie[0] * f.scale[0], y0: f.tie[4] + f.tie[1] * f.scale[1], nodata: f.nodata };
    })().catch(function (e) { files.delete(url); throw e; }));
    return files.get(url);
  }
  async function tile(T, I, j) {
    if (!I.len[j]) return null;                                      // empty tile: no data
    if (I.comp !== 34887) throw new Error('unexpected compression ' + I.comp);
    if (I.lerc && I.lerc[1]) throw new Error('unsupported LERC packing');
    var raw = await rng(T.url, I.off[j], I.len[j], true);
    var d = window.Lerc.decode(raw.byteOffset || raw.byteLength !== raw.buffer.byteLength ? raw.slice() : raw);
    return { px: d.pixels[0], mask: d.mask, w: d.width };
  }

  // ---------- window ----------
  function sheetsFor(win) {
    var out = [];
    for (var col = Math.floor((win.x0 - GX) / SW); col <= Math.floor((win.x1 - 1e-6 - GX) / SW); col++)
      for (var row = Math.floor((GY - win.y1) / SH); row <= Math.floor((GY - win.y0 - 1e-6) / SH); row++)
        if (row >= 0 && row < ROWS.length && col >= 0 && col < 100) out.push(ROWS[row] + (col < 10 ? '0' : '') + col);
    return out;
  }
  // grid for an area of interest {x0, x1, y0, y1} (NZTM, y1 = north) plus a margin, at the finest resolution that fits
  function plan(b, minRes) {
    var pad = Math.max(300, Math.min(1500, 0.15 * Math.max(b.x1 - b.x0, b.y1 - b.y0)));   // trace() widens the window if the catchment runs off it
    for (var k = 0; k < RES.length; k++) {
      var r = RES[k]; if (r < (minRes || 0)) continue;
      var x0 = GX + Math.floor((b.x0 - pad - GX) / r) * r, x1 = GX + Math.ceil((b.x1 + pad - GX) / r) * r;
      var y1 = GY - Math.floor((GY - b.y1 - pad) / r) * r, y0 = GY - Math.ceil((GY - b.y0 + pad) / r) * r;
      var W = Math.round((x1 - x0) / r), H = Math.round((y1 - y0) / r);
      if (W * H > MAXCELLS) continue;
      var T = 512 * r, sx = GX + Math.floor((x0 - GX) / SW) * SW, sy = GY - Math.floor((GY - y1) / SH) * SH;   // whole 512 px tiles are read
      var tiles = (Math.floor((x1 - 1 - sx) / T) - Math.floor((x0 - sx) / T) + 1) * (Math.floor((sy - y0 - 1) / T) - Math.floor((sy - y1) / T) + 1);
      return { r: r, x0: x0, x1: x1, y0: y0, y1: y1, W: W, H: H, cells: W * H, mb: 0.1 + tiles * 262144 * BPP[r] / 1e6 };
    }
    return null;
  }
  // fill z (window cells, NaN = no data) from one mosaic; with mark, only fill cells still NaN and flag them in mark
  async function readMosaic(kind, win, z, mark, progress) {
    var onlyMissing = !!mark;
    var idx = await loadIndex(), has = kind === 1 ? idx.has1 : idx.has8;
    var dir = idx.base + (kind === 1 ? 'new-zealand/dem_1m/2193/' : 'new-zealand-contour/dem_8m/2193/');
    var names = sheetsFor(win).filter(function (s) { return has.has(s); }), jobs = [], W = win.W, H = win.H, r = win.r;
    var Ts = await Promise.all(names.map(function (s) { return tiffOpen(dir + s + '.tiff'); }));
    Ts.forEach(function (T) {
      var L = 0;
      for (var k = 1; k < T.ifds.length; k++) if (T.res * T.ifds[0].w / T.ifds[k].w <= r + 1e-6) L = k;
      var I = T.ifds[L], lr = T.res * T.ifds[0].w / I.w;
      var i0 = Math.max(0, Math.ceil((T.x0 - win.x0) / r - 0.5)), i1 = Math.min(W - 1, Math.ceil((T.x0 + I.w * lr - win.x0) / r - 0.5) - 1);
      var j0 = Math.max(0, Math.ceil((win.y1 - T.y0) / r - 0.5)), j1 = Math.min(H - 1, Math.ceil((win.y1 - (T.y0 - I.h * lr)) / r - 0.5) - 1);
      if (i0 > i1 || j0 > j1) return;
      var px = new Int32Array(i1 - i0 + 1), py = new Int32Array(j1 - j0 + 1), i, j;
      for (i = i0; i <= i1; i++) px[i - i0] = Math.min(I.w - 1, Math.floor((win.x0 + (i + 0.5) * r - T.x0) / lr));
      for (j = j0; j <= j1; j++) py[j - j0] = Math.min(I.h - 1, Math.floor((T.y0 - win.y1 + (j + 0.5) * r) / lr));
      var across = Math.ceil(I.w / I.tw), cols = {}, rows = {};
      for (i = i0; i <= i1; i++) { var tx = Math.floor(px[i - i0] / I.tw); (cols[tx] = cols[tx] || [i, i])[1] = i; }
      for (j = j0; j <= j1; j++) { var ty = Math.floor(py[j - j0] / I.th); (rows[ty] = rows[ty] || [j, j])[1] = j; }
      Object.keys(rows).forEach(function (ty) {
        Object.keys(cols).forEach(function (tx) {
          var ci = cols[tx], rj = rows[ty];
          if (onlyMissing) {                                          // skip tiles where nothing is missing
            var need = false;
            for (var a = rj[0]; a <= rj[1] && !need; a++) for (var b = ci[0]; b <= ci[1]; b++) if (z[a * W + b] !== z[a * W + b]) { need = true; break; }
            if (!need) return;
          }
          jobs.push({ T: T, I: I, j: +ty * across + +tx, tx: +tx, ty: +ty, ci: ci, rj: rj, px: px, py: py, i0: i0, j0: j0 });
        });
      });
    });
    var done = 0, q = jobs.slice(), found = 0;
    async function worker() {
      while (q.length) {
        var J = q.shift(), t = await tile(J.T, J.I, J.j);
        if (t) {
          var nd = J.T.nodata, ox = J.tx * J.I.tw, oy = J.ty * J.I.th;
          for (var a = J.rj[0]; a <= J.rj[1]; a++) {
            var row = (J.py[a - J.j0] - oy) * t.w, base = a * W;
            for (var b = J.ci[0]; b <= J.ci[1]; b++) {
              var k = row + J.px[b - J.i0] - ox, v = t.px[k];
              if (t.mask && !t.mask[k]) continue;
              if (v === nd || !(v > -500 && v < 9000)) continue;
              if (onlyMissing) { if (z[base + b] === z[base + b]) continue; mark[base + b] = 1; }
              z[base + b] = v; found++;
            }
          }
        }
        done++; progress(done, jobs.length);
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    return { tiles: jobs.length, cells: found, sheets: names };
  }

  // ---------- flow routing: priority-flood (Barnes et al. 2014) with a FIFO for filled depressions ----------
  // code: 0 = not reached, 1..8 = D8 direction to the downstream cell, 9 = outlet (window edge or coast), 10 = sea or no data
  async function route(z, code, W, H, progress) {
    var n = W * H, order = new Int32Array(n), OFF = DX.map(function (dx, k) { return DY[k] * W + dx; });
    var hk = new Float32Array(1 << 16), hv = new Int32Array(1 << 16), hn = 0;
    function push(v, key) {
      if (hn === hk.length) { var nk = new Float32Array(hn * 2); nk.set(hk); hk = nk; var nv = new Int32Array(hn * 2); nv.set(hv); hv = nv; }
      var i = hn++;
      while (i > 0) { var p = (i - 1) >> 1; if (hk[p] <= key) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
      hk[i] = key; hv[i] = v;
    }
    function pop() {
      var top = hv[0], key = hk[--hn], v = hv[hn], i = 0;
      while (true) { var l = 2 * i + 1; if (l >= hn) break; var m = l + 1 < hn && hk[l + 1] < hk[l] ? l + 1 : l; if (hk[m] >= key) break; hk[i] = hk[m]; hv[i] = hv[m]; i = m; }
      hk[i] = key; hv[i] = v; return top;
    }
    // seeds: land cells on the window edge or next to the sea
    for (var c = 0; c < n; c++) {
      if (code[c]) continue;
      var x = c % W, y = (c - x) / W, seed = x === 0 || y === 0 || x === W - 1 || y === H - 1;
      for (var k = 1; k <= 8 && !seed; k++) if (code[c + OFF[k]] === 10) seed = true;
      if (seed) { code[c] = 9; push(c, z[c]); }
    }
    var ph = 0, pt = 0, it = 0;                                       // order[ph..pt) is the FIFO of filled cells
    while (true) {
      if (ph < pt) c = order[ph++];
      else if (hn) { c = pop(); order[pt++] = c; ph = pt; }
      else break;
      var zc = z[c], xc = c % W, yc = (c - xc) / W;
      for (k = 1; k <= 8; k++) {
        var nx = xc + DX[k], ny = yc + DY[k];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        var nb = c + OFF[k];
        if (code[nb]) continue;
        code[nb] = OPP[k];
        if (z[nb] <= zc) { z[nb] = zc; order[pt++] = nb; } else push(nb, z[nb]);
      }
      if (++it % 262144 === 0) { progress(it / n); await tick(); }
    }
    var acc = new Uint32Array(n);                                     // contributing cells, in reverse flood order
    for (var i = pt - 1; i >= 0; i--) { c = order[i]; acc[c] += 1; var d = code[c]; if (d <= 8) acc[c + OFF[d]] += acc[c]; }
    return { acc: acc, order: order, OFF: OFF };
  }
  // the outlet: within ~150 m of the 100 m outlet, the cell whose upstream area best matches the 100 m catchment
  function pickOutlet(win, code, acc, ox, oy, area) {
    var r = win.r, rad = Math.max(150, 3 * r), target = area * 1e6 / (r * r), best = null;
    var ci = Math.floor((ox - win.x0) / r), cj = Math.floor((win.y1 - oy) / r), R = Math.ceil(rad / r);
    for (var j = Math.max(0, cj - R); j <= Math.min(win.H - 1, cj + R); j++) for (var i = Math.max(0, ci - R); i <= Math.min(win.W - 1, ci + R); i++) {
      var d = Math.hypot((i + 0.5) * r + win.x0 - ox, win.y1 - (j + 0.5) * r - oy); if (d > rad) continue;
      var c = j * win.W + i; if (!code[c] || code[c] > 9 || acc[c] < 4) continue;
      var s = Math.abs(Math.log2(acc[c] / target)) + 0.5 * d / rad;
      if (!best || s < best.s) best = { c: c, s: s, d: d };
    }
    return best;
  }
  function upstream(code, q, W, H, OFF, o) {                         // q: work array (reused flood order)
    var n = W * H, mask = new Uint8Array(n), qn = 1, edge = { l: 0, r: 0, t: 0, b: 0 };
    mask[o] = 1; q[0] = o;
    for (var qi = 0; qi < qn; qi++) {
      var c = q[qi], x = c % W, y = (c - x) / W;
      if (x <= 1) edge.l = 1; if (x >= W - 2) edge.r = 1; if (y <= 1) edge.t = 1; if (y >= H - 2) edge.b = 1;   // edge cells are outlets, so next to them means cut off
      for (var k = 1; k <= 8; k++) {
        var nx = x + DX[k], ny = y + DY[k];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        var nb = c + OFF[k];
        if (!mask[nb] && code[nb] === OPP[k]) { mask[nb] = 1; q[qn++] = nb; }
      }
    }
    return { mask: mask, cells: q.slice(0, qn), edge: edge };
  }

  // ---------- outline: cell-edge rings, smoothed through edge midpoints and simplified ----------
  function outline(mask, cells, win) {
    var W = win.W, r = win.r, minx = W, maxx = 0, miny = win.H, maxy = 0, i, x, y;
    for (i = 0; i < cells.length; i++) { x = cells[i] % W; y = (cells[i] - x) / W; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
    var w = maxx - minx + 3, h = maxy - miny + 3, g = new Uint8Array(w * h);   // one empty cell of padding all round
    for (i = 0; i < cells.length; i++) { x = cells[i] % W; y = (cells[i] - x) / W; g[(y - miny + 1) * w + (x - minx + 1)] = 1; }
    // join cells that touch only at a corner so that each vertex has at most one outgoing boundary edge
    for (var pass = 0, changed = true; changed && pass < 50; pass++) {
      changed = false;
      for (y = 0; y < h - 1; y++) for (x = 0; x < w - 1; x++) {
        var p = y * w + x, a = g[p], b = g[p + 1], c = g[p + w], d = g[p + w + 1];
        if (a && d && !b && !c) { g[p + 1] = 1; changed = true; } else if (b && c && !a && !d) { g[p] = 1; changed = true; }
      }
    }
    var V = w + 1, next = new Int32Array(V * (h + 1)).fill(-1);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      if (!g[y * w + x]) continue;
      if (!g[(y - 1) * w + x]) next[y * V + x + 1] = y * V + x;
      if (!g[y * w + x - 1]) next[y * V + x] = (y + 1) * V + x;
      if (!g[(y + 1) * w + x]) next[(y + 1) * V + x] = (y + 1) * V + x + 1;
      if (!g[y * w + x + 1]) next[(y + 1) * V + x + 1] = y * V + x + 1;
    }
    var rings = [];
    for (var s = 0; s < next.length; s++) {
      if (next[s] < 0) continue;
      var pts = [], v = s, guard = 0, A = 0;
      while (next[v] >= 0 && guard++ < 1e7) {
        var u = next[v]; next[v] = -1;
        var vx = v % V, vy = (v - vx) / V, ux = u % V, uy = (u - ux) / V;
        pts.push((vx + ux) / 2, (vy + uy) / 2);                      // midpoint of each unit edge
        A += vx * uy - ux * vy; v = u;
      }
      if (pts.length >= 8) rings.push({ pts: simplify(pts, 0.4), area: A / 2 });
    }
    if (!rings.length) return [];
    var big = rings.reduce(function (m, q) { return Math.abs(q.area) > Math.abs(m.area) ? q : m; }), sign = big.area > 0 ? 1 : -1;
    var toXY = function (q) { var o = []; for (var k = 0; k < q.length; k += 2) o.push([win.x0 + (q[k] + minx - 1) * r, win.y1 - (q[k + 1] + miny - 1) * r]); o.push(o[0].slice()); return o; };
    var polys = rings.filter(function (q) { return q.area * sign > 0; }).map(function (q) { return [toXY(q.pts)]; });
    rings.forEach(function (q) { if (q.area * sign < 0 && Math.abs(q.area) * r * r >= 10000) polys[0].push(toXY(q.pts)); });   // keep holes of 1 ha or more
    return polys;
  }
  function simplify(p, tol) {                                         // Douglas-Peucker on a closed ring of [x0,y0,x1,y1,...]
    var n = p.length / 2; if (n < 8) return p;
    var far = 0, fd = -1, k;
    for (k = 1; k < n; k++) { var dd = (p[2 * k] - p[0]) * (p[2 * k] - p[0]) + (p[2 * k + 1] - p[1]) * (p[2 * k + 1] - p[1]); if (dd > fd) { fd = dd; far = k; } }
    var keep = new Uint8Array(n + 1); keep[0] = keep[far] = keep[n] = 1;
    var X = function (k) { return p[2 * (k % n)]; }, Y = function (k) { return p[2 * (k % n) + 1]; };
    var st = [[0, far], [far, n]], t2 = tol * tol;
    while (st.length) {
      var seg = st.pop(), a = seg[0], b = seg[1]; if (b - a < 2) continue;
      var ax = X(a), ay = Y(a), bx = X(b), by = Y(b), dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, mi = -1, md = t2;
      for (k = a + 1; k < b; k++) {
        var px = X(k) - ax, py = Y(k) - ay, d2;
        if (L2 === 0) d2 = px * px + py * py; else { var cr = px * dy - py * dx; d2 = cr * cr / L2; }
        if (d2 > md) { md = d2; mi = k; }
      }
      if (mi >= 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    var out = []; for (k = 0; k < n; k++) if (keep[k]) out.push(p[2 * k], p[2 * k + 1]);
    return out;
  }

  // ---------- trace ----------
  // o: { bounds: {x0,x1,y0,y1}, outlet: {x, y, area}, prepare(c0, r0, c1, r1) -> Promise (load the 100 m flow tiles),
  //      land(c, r) -> 1 if the 100 m cell is land, progress(text), alive() -> false to stop }
  async function trace(o) {
    var t0 = performance.now(), b = Object.assign({}, o.bounds), minRes = 0, say = o.progress || function () {}, alive = o.alive || function () { return true; };
    stats.bytes = 0;
    say('Loading the LiDAR decoder…');
    await Promise.all([loadIndex(), loadLerc()]);
    for (var attempt = 0; ; attempt++) {
      var win = plan(b, minRes);
      if (!win) throw new Error('the catchment is too large for LiDAR tracing in the browser');
      var W = win.W, H = win.H, n = W * H, r = win.r;
      var z = new Float32Array(n).fill(NaN);
      var mb = function () { return (stats.bytes / 1e6).toFixed(stats.bytes < 1e7 ? 1 : 0) + ' MB'; };
      var l1 = await readMosaic(1, win, z, null, function (d, t) { say('Reading LiDAR elevation at ' + r + ' m: tile ' + d + ' of ' + t + ' (' + mb() + ')…'); });
      if (!alive()) return null;
      var l8 = { cells: 0, sheets: [] }, from8 = null;
      if (l1.cells < n) { from8 = new Uint8Array(n); l8 = await readMosaic(8, win, z, from8, function (d, t) { say('Filling gaps in the LiDAR from the 8 m contour DEM: tile ' + d + ' of ' + t + '…'); }); }
      if (!alive()) return null;
      // sea: no elevation, or low ground in a 100 m cell that is not land (sea and estuaries)
      var c0 = Math.floor((win.x0 - E0) / FR), r0 = Math.floor((N1 - win.y1) / FR), c1 = Math.floor((win.x1 - 1 - E0) / FR), r1 = Math.floor((N1 - win.y0 - 1) / FR);
      await o.prepare(c0, r0, c1, r1);
      var gw = c1 - c0 + 1, land = new Uint8Array(gw * (r1 - r0 + 1));
      for (var gr = r0; gr <= r1; gr++) for (var gc = c0; gc <= c1; gc++) land[(gr - r0) * gw + gc - c0] = o.land(gc, gr) ? 1 : 0;
      var code = new Uint8Array(n), sea = 0;
      for (var j = 0; j < H; j++) {
        var lr = (Math.floor((N1 - (win.y1 - (j + 0.5) * r)) / FR) - r0) * gw;
        for (var i = 0; i < W; i++) {
          var c = j * W + i, v = z[c];
          if (v !== v || (v < 2 && !land[lr + Math.floor((win.x0 + (i + 0.5) * r - E0) / FR) - c0])) { code[c] = 10; sea++; }
        }
      }
      say('Routing flow across ' + (n / 1e6).toFixed(1) + ' million cells at ' + r + ' m…');
      await tick();
      var F = await route(z, code, W, H, function (p) { say('Routing flow across ' + (n / 1e6).toFixed(1) + ' million cells at ' + r + ' m… ' + Math.round(p * 100) + '%'); });
      z = null;
      if (!alive()) return null;
      var out = pickOutlet(win, code, F.acc, o.outlet.x, o.outlet.y, o.outlet.area);
      if (!out) throw new Error('no LiDAR stream was found near the outlet');
      var U = upstream(code, F.order, W, H, F.OFF, out.c), e = U.edge;
      if ((e.l || e.r || e.t || e.b) && attempt < 2) {                // the catchment runs off the window: widen it and try again
        var dw = (win.x1 - win.x0) * 0.6, dh = (win.y1 - win.y0) * 0.6;
        b = { x0: win.x0 - (e.l ? dw : 0), x1: win.x1 + (e.r ? dw : 0), y0: win.y0 - (e.b ? dh : 0), y1: win.y1 + (e.t ? dh : 0) };
        minRes = r;
        say('The catchment runs past the area read; widening it…');
        continue;
      }
      say('Tracing the outline…');
      await tick();
      var polys = outline(U.mask, U.cells, win), oi = out.c % W, oj = (out.c - oi) / W, n8 = 0;
      if (from8) for (i = 0; i < U.cells.length; i++) n8 += from8[U.cells[i]];
      return {
        win: win, r: r, mask: U.mask, cells: U.cells, acc: F.acc, area: U.cells.length * r * r / 1e6, polys: polys, edge: e.l || e.r || e.t || e.b,
        outlet: { x: win.x0 + (oi + 0.5) * r, y: win.y1 - (oj + 0.5) * r, moved: out.d },
        share8: n8 / U.cells.length, sheets: l1.sheets, sheets8: n8 ? l8.sheets : [], bytes: stats.bytes, seconds: (performance.now() - t0) / 1000
      };
    }
  }

  // how many of the window's Topo50 sheets have LiDAR (0: only the 8 m contour DEM)
  function coverage(win) { return loadIndex().then(function (d) { var s = sheetsFor(win); return { sheets: s.length, lidar: s.filter(function (n) { return d.has1.has(n); }).length }; }); }
  window.NZLidar = { plan: plan, trace: trace, coverage: coverage, sheetsFor: sheetsFor };
})();
