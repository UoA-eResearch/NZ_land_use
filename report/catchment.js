/* Catchment analysis for the land-use history report.
   Upstream catchment of a point from 100 m flow directions (data/flow.py), land-cover change inside it
   from LCDB v6.0 (1996, 2012, 2018, 2023), river water-quality monitoring sites and trends (MfE/Stats NZ),
   and an optional Sentinel-2 NDVI series read directly from the Earth Search archive. Exports GeoJSON/CSV. */
(function () {
  'use strict';
  var R = window.NZReport, $ = function (id) { return document.getElementById(id); };
  if (!R) return;
  var E0 = 1000000, N1 = 6250000, FR = 100, TS = 256, FT = FR * TS;
  var DX = [0, 0, 1, 1, 1, 0, -1, -1, -1], DY = [0, -1, -1, 0, 1, 1, 1, 0, -1];
  var STREAM_A = 68;                         // accumulation code for >= 0.5 km2 upstream
  var EP = { 1996: 0, 2012: 3, 2018: 4, 2023: 5 }, EPY = [1996, 2012, 2018, 2023];
  var GROUPS = [
    ['native', 'Native forest', '#2f5d3a', [69]],
    ['regen', 'Native scrub and regenerating bush', '#7c9a4e', [50, 52, 54, 55, 58, 70]],
    ['exotic', 'Plantation forest', '#1f4a5e', [71]],
    ['harv', 'Harvested forest', '#8aa0ac', [64]],
    ['exshrub', 'Exotic scrub and hardwoods', '#b5a832', [51, 56, 68]],
    ['pasture', 'Pasture', '#b3cf78', [40, 41]],
    ['crop', 'Cropping and horticulture', '#d8952f', [30, 33]],
    ['natgrass', 'Tussock, alpine and bare ground', '#d6bf78', [43, 44, 15, 14, 16, 10, 12]],
    ['wet', 'Wetland', '#3f9c9a', [45, 46, 47]],
    ['urban', 'Urban and infrastructure', '#c23b2a', [1, 2, 5, 6]],
    ['water', 'Lakes and rivers', '#7fa6c2', [20, 21, 22]],
    ['none', 'Not mapped', '#cccccc', [0]]
  ];
  var G = GROUPS.length, GI = {}, CODE2G = new Uint8Array(256).fill(G - 1);
  GROUPS.forEach(function (g, i) { GI[g[0]] = i; g[3].forEach(function (c) { CODE2G[c] = i; }); });
  var WOODY = ['native', 'regen', 'exotic', 'exshrub'].map(function (k) { return GI[k]; });
  var MEAS_ORDER = ['NNN', 'TN', 'NH4N', 'DRP', 'TP', 'ECOLI', 'CLAR', 'TURB', 'MCI'];
  var MEAS_SHORT = { NNN: 'Nitrate-nitrite N', TN: 'Total N', NH4N: 'Ammoniacal N', DRP: 'Dissolved reactive P', TP: 'Total P', ECOLI: 'E. coli', CLAR: 'Clarity', TURB: 'Turbidity', MCI: 'MCI (invertebrates)' };
  var SCORE_TXT = { 2: 'Very likely improving', 1: 'Likely improving', 0: 'Indeterminate', '-1': 'Likely worsening', '-2': 'Very likely worsening' };
  var SCORE_COL = { 2: '#1a7f4b', 1: '#62b07f', 0: '#9aa3a0', '-1': '#e3885f', '-2': '#b8321f' };
  var esc = R.esc;

  // ---------- data ----------
  var flowCache = new Map();
  function flowTile(tx, ty) {
    var k = tx + '_' + ty;
    if (!flowCache.has(k)) flowCache.set(k, fetch('data/flow/' + k + '.bin').then(function (r) {
      if (!r.ok) return null;
      return r.arrayBuffer().then(R.inflate).then(function (u8) { return { d: u8.subarray(0, 65536), a: u8.subarray(65536, 131072) }; });
    }).catch(function () { return null; }));
    return flowCache.get(k);
  }
  var flowSync = {};                          // loaded tiles by key, for synchronous access
  function ensureFlow(keys) { return Promise.all(keys.map(function (k) { var p = k.split('_'); return flowTile(+p[0], +p[1]).then(function (t) { flowSync[k] = t || 0; }); })); }
  function fcell(c, r) {                      // [direction, accumulation] or null if the tile is not loaded
    var tx = Math.floor(c / TS), ty = Math.floor(r / TS), t = flowSync[tx + '_' + ty];
    if (t === undefined) return null;
    if (!t) return [0, 0];
    var i = (r - ty * TS) * TS + (c - tx * TS); return [t.d[i], t.a[i]];
  }
  function areaOf(a) { return a ? 0.01 * Math.pow(2, a / 12) : 0; }
  function loadWQ() {
    return R.once('wq', function () {
      return R.getJSON('data/wq.json').then(function (W) {
        W.xy = W.sites.map(function (s) { return R.toNZTM(s[2], s[1]); });
        W.cell = {};                          // 100 m cell key -> site indices
        W.xy.forEach(function (p, i) { var k = Math.floor((p[0] - E0) / FR) + ',' + Math.floor((N1 - p[1]) / FR); (W.cell[k] = W.cell[k] || []).push(i); });
        W.by = {};                            // per site: {t10: {code: rec}, t20, state, roll}
        ['t10', 't20', 't30'].forEach(function (p) { Object.keys(W[p]).forEach(function (m) { W[p][m].forEach(function (r) { var o = W.by[r[0]] = W.by[r[0]] || {}; (o[p] = o[p] || {})[m] = r; }); }); });
        Object.keys(W.state).forEach(function (m) { W.state[m].forEach(function (r) { var o = W.by[r[0]] = W.by[r[0]] || {}; (o.state = o.state || {})[m] = r; }); });
        return W;
      });
    });
  }

  function loadNR() {                         // NIWA National River Water Quality Network: annual medians and trends (data/report_nrwqn.py)
    return R.once('nrwqn', function () {
      return Promise.all([R.getJSON('data/nrwqn.json'), R.getJSON('data/nrwqn_catch.json').catch(function () { return null; })]).then(function (r) {
        var N = r[0], C = r[1];
        N.area = {}; N.outlet = {};            // outlet: the stream cell each site was snapped to (data/report_wq_catch.py)
        if (C) { var ia = C.cols.indexOf('area_km2'), io = C.cols.indexOf('outlet_lat'); C.rows.forEach(function (row) { N.area[row[0]] = row[ia]; N.outlet[row[0]] = [row[io], row[io + 1]]; }); }
        N.ll = N.sites.map(function (s, i) { return N.outlet[i] || [s[3], s[4]]; });
        N.xy = N.ll.map(function (p) { return R.toNZTM(p[1], p[0]); });
        N.cell = {};
        N.xy.forEach(function (p, i) { var k = Math.floor((p[0] - E0) / FR) + ',' + Math.floor((N1 - p[1]) / FR); (N.cell[k] = N.cell[k] || []).push(i); });
        return N;
      });
    });
  }

  // ---------- delineation ----------
  // strongest flow within rad cells of a point (accumulation code minus a small distance penalty)
  async function snap(x, y, rad) {
    var c0 = Math.floor((x - E0) / FR), r0 = Math.floor((N1 - y) / FR), keys = {};
    for (var dc = -1; dc <= 1; dc++) for (var dr = -1; dr <= 1; dr++) keys[Math.floor((c0 + dc * rad) / TS) + '_' + Math.floor((r0 + dr * rad) / TS)] = 1;
    await ensureFlow(Object.keys(keys));
    var best = null;
    for (var i = -rad; i <= rad; i++) for (var j = -rad; j <= rad; j++) {
      if (rad > 2 && Math.hypot(i, j) > rad + 0.01) continue;   // 200 m search is a square, as in data/report_wq_catch.py
      var f = fcell(c0 + i, r0 + j); if (!f || !f[0]) continue;
      var sc = f[1] - Math.hypot(i, j) * 0.5;
      if (!best || sc > best.s) best = { c: c0 + i, r: r0 + j, a: f[1], s: sc };
    }
    return best;
  }
  async function delineate(x, y, progress, force) {
    var best = force || await snap(x, y, 2);   // snap to the strongest flow within 200 m unless a cell is given
    if (!best) return null;
    await ensureFlow([Math.floor(best.c / TS) + '_' + Math.floor(best.r / TS)]);
    if (force) { var ff = fcell(best.c, best.r); best.a = ff ? ff[1] : 0; }
    var expect = Math.pow(2, best.a / 12), masks = {}, cols = [], rows = [];
    function mk(c, r) { var k = Math.floor(c / TS) + '_' + Math.floor(r / TS); return masks[k] || (masks[k] = new Uint8Array(65536)); }
    function inM(c, r) { var m = masks[Math.floor(c / TS) + '_' + Math.floor(r / TS)]; return m ? m[(r - Math.floor(r / TS) * TS) * TS + (c - Math.floor(c / TS) * TS)] : 0; }
    function setM(c, r) { mk(c, r)[(r - Math.floor(r / TS) * TS) * TS + (c - Math.floor(c / TS) * TS)] = 1; cols.push(c); rows.push(r); }
    setM(best.c, best.r);
    var qi = 0, pending = [], need = {}, last = 0;
    while (true) {
      while (qi < cols.length) {
        var c = cols[qi], r = rows[qi], blocked = false; qi++;
        for (var k = 1; k <= 8; k++) {
          var nc = c + DX[k], nr = r + DY[k];
          if (inM(nc, nr)) continue;
          var f2 = fcell(nc, nr);
          if (f2 === null) { blocked = true; need[Math.floor(nc / TS) + '_' + Math.floor(nr / TS)] = 1; continue; }
          if (f2[0] && nc + DX[f2[0]] === c && nr + DY[f2[0]] === r) setM(nc, nr);
        }
        if (blocked) pending.push(c, r);
        if (cols.length - last > 50000) { last = cols.length; progress && progress(Math.min(0.99, cols.length / expect)); await new Promise(function (res) { setTimeout(res, 0); }); }
      }
      var ks = Object.keys(need); if (!ks.length) break;
      await ensureFlow(ks); need = {};
      // revisit cells whose neighbours were in tiles that were not loaded yet
      var redo = pending; pending = [];
      for (var p = 0; p < redo.length; p += 2) { cols.push(redo[p]); rows.push(redo[p + 1]); }
    }
    // remove the duplicate revisit entries
    var seen = {}, C = [], Rr = [];
    for (var q = 0; q < cols.length; q++) { var key = cols[q] * 100000 + rows[q]; if (seen[key]) continue; seen[key] = 1; C.push(cols[q]); Rr.push(rows[q]); }
    var X = E0 + (best.c + 0.5) * FR, Y = N1 - (best.r + 0.5) * FR;
    return { c: Int32Array.from(C), r: Int32Array.from(Rr), n: C.length, inM: inM, snap: { c: best.c, r: best.r, x: X, y: Y, moved: Math.hypot(X - x, Y - y), area: areaOf(best.a) } };
  }

  // catchment outline from cell edges (grid units), as rings of [col,row] corners
  function boundary(cat) {
    var next = new Map(), inM = cat.inM;
    function add(a, b, c, d) { var k = a + ',' + b; var l = next.get(k); if (!l) next.set(k, l = []); l.push([c, d]); }
    for (var i = 0; i < cat.n; i++) {
      var c = cat.c[i], r = cat.r[i];
      if (!inM(c, r - 1)) add(c + 1, r, c, r);
      if (!inM(c - 1, r)) add(c, r, c, r + 1);
      if (!inM(c, r + 1)) add(c, r + 1, c + 1, r + 1);
      if (!inM(c + 1, r)) add(c + 1, r + 1, c + 1, r);
    }
    var rings = [];
    next.forEach(function (l, k) {
      while (l.length) {
        var st = k.split(',').map(Number), ring = [st], cur = l.pop(), guard = 0;
        while (guard++ < 5e6) {
          ring.push(cur);
          if (cur[0] === st[0] && cur[1] === st[1]) break;
          var nl = next.get(cur[0] + ',' + cur[1]);
          if (!nl || !nl.length) break;
          cur = nl.pop();
        }
        // drop collinear points
        var out = [];
        for (var j = 0; j < ring.length; j++) {
          var p = ring[j], a = out[out.length - 1], b = out[out.length - 2];
          if (b && ((b[0] === a[0] && a[0] === p[0]) || (b[1] === a[1] && a[1] === p[1]))) out[out.length - 1] = p; else out.push(p);
        }
        if (out.length > 3) rings.push(out);
      }
    });
    return rings.map(function (ring) {
      var A = 0; for (var i = 1; i < ring.length; i++) A += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
      return { pts: ring, area: A };
    });
  }
  function ringLL(ring) { return ring.pts.map(function (p) { var ll = R.toLL(E0 + p[0] * FR, N1 - p[1] * FR); return [ll[1], ll[0]]; }); }
  function inRing(x, y, pts) { var c = false; for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) { var a = pts[i], b = pts[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
  function polygons(rings) {                  // group holes into the outer rings that contain them
    if (!rings.length) return [];
    var sign = rings.reduce(function (s, r) { return Math.abs(r.area) > Math.abs(s.area) ? r : s; }).area > 0 ? 1 : -1;
    var outers = rings.filter(function (r) { return r.area * sign > 0; }).map(function (r) { return [r]; });
    rings.filter(function (r) { return r.area * sign < 0; }).forEach(function (h) {
      var p = h.pts[0], o = outers.filter(function (o) { return inRing(p[0] + 0.5, p[1] + 0.5, o[0].pts); })[0] || outers[0];
      o.push(h);
    });
    return outers;
  }

  // ---------- land cover inside the catchment ----------
  async function landCover(cat, progress) {
    var hist = await R.loadHist(), need = {};
    for (var i = 0; i < cat.n; i++) need[Math.floor(cat.c[i] / 64) + '_' + Math.floor(cat.r[i] / 64)] = 1;
    var keys = Object.keys(need), tiles = {}, done = 0;
    var queue = keys.slice();
    async function worker() { while (queue.length) { var k = queue.shift(), p = k.split('_'); tiles[k] = await R.lcdbTile(+p[0], +p[1]); done++; if (done % 20 === 0) progress && progress(done / keys.length); } }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    var area = EPY.map(function () { return new Float64Array(G); }), cls = EPY.map(function () { return {}; });
    var rip = EPY.map(function () { return new Float64Array(G); }), tr = new Float64Array(G * G), tr18 = new Float64Array(G * G);
    var S = 0.0025;                           // km2 per sample (4 samples per 100 m cell)
    for (i = 0; i < cat.n; i++) {
      var c = cat.c[i], r = cat.r[i], T = tiles[Math.floor(c / 64) + '_' + Math.floor(r / 64)];
      var f = fcell(c, r), stream = f && f[1] >= STREAM_A;
      for (var s = 0; s < 4; s++) {
        var h = 0;
        if (T) { var px = (c - Math.floor(c / 64) * 64) * 4 + (s & 1 ? 3 : 1), py = (r - Math.floor(r / 64) * 64) * 4 + (s & 2 ? 3 : 1); h = T.pal[T.idx[py * 256 + px]]; }
        var Hh = h ? hist[h - 1] : null;
        var g = EPY.map(function (y, e) { var code = Hh ? Hh[EP[y]] : 0; cls[e][code] = (cls[e][code] || 0) + S; return CODE2G[code]; });
        for (var e = 0; e < 4; e++) { area[e][g[e]] += S; if (stream) rip[e][g[e]] += S; }
        tr[g[1] * G + g[3]] += S; tr18[g[1] * G + g[2]] += S;
      }
    }
    return { area: area, cls: cls, rip: rip, tr: tr, tr18: tr18, total: cat.n * 0.01, ripNote: '100 m cells with at least 0.5 km² upstream' };
  }
  // the same summary for a LiDAR catchment (lidar.js): every 25 m LCDB pixel whose centre falls in the traced cells
  async function landCoverL(T, progress) {
    var hist = await R.loadHist(), win = T.win, r = win.r, W = win.W, H = win.H, P = 25, S = 0.000625, i, x, y;
    var minx = W, maxx = 0, miny = H, maxy = 0;
    for (i = 0; i < T.cells.length; i++) { x = T.cells[i] % W; y = (T.cells[i] - x) / W; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
    var gx0 = Math.floor((win.x0 + minx * r - E0) / P), gx1 = Math.floor((win.x0 + (maxx + 1) * r - E0) / P);
    var gy0 = Math.floor((N1 - (win.y1 - miny * r)) / P), gy1 = Math.floor((N1 - (win.y1 - (maxy + 1) * r)) / P), gw = gx1 - gx0 + 1, gh = gy1 - gy0 + 1;
    var need = {}, tiles = {}, done = 0;
    for (y = Math.floor(gy0 / 256); y <= Math.floor(gy1 / 256); y++) for (x = Math.floor(gx0 / 256); x <= Math.floor(gx1 / 256); x++) need[x + '_' + y] = 1;
    var keys = Object.keys(need), queue = keys.slice();
    async function worker() { while (queue.length) { var k = queue.shift(), p = k.split('_'); tiles[k] = await R.lcdbTile(+p[0], +p[1]); done++; progress && progress(done / keys.length); } }
    await Promise.all([worker(), worker(), worker(), worker()]);
    // riparian zone: LCDB pixels within about 50 m of a LiDAR stream draining at least 0.5 km2
    var rip = new Uint8Array(gw * gh), thr = 0.5e6 / (r * r);
    for (i = 0; i < T.cells.length; i++) {
      var c = T.cells[i]; if (T.acc[c] < thr) continue;
      x = c % W; y = (c - x) / W;
      var gx = Math.floor((win.x0 + (x + 0.5) * r - E0) / P) - gx0, gy = Math.floor((N1 - (win.y1 - (y + 0.5) * r)) / P) - gy0;
      for (var a = -2; a <= 2; a++) for (var b = -2; b <= 2; b++) if (a * a + b * b <= 4 && gx + a >= 0 && gy + b >= 0 && gx + a < gw && gy + b < gh) rip[(gy + b) * gw + gx + a] = 1;
    }
    var area = EPY.map(function () { return new Float64Array(G); }), cls = EPY.map(function () { return {}; });
    var ripA = EPY.map(function () { return new Float64Array(G); }), tr = new Float64Array(G * G), tr18 = new Float64Array(G * G), total = 0;
    for (var py = gy0; py <= gy1; py++) {
      var j = Math.floor((win.y1 - (N1 - (py + 0.5) * P)) / r); if (j < 0 || j >= H) continue;
      var Tr = Math.floor(py / 256), oy = (py - Tr * 256) * 256;
      for (var px = gx0; px <= gx1; px++) {
        var ii = Math.floor((E0 + (px + 0.5) * P - win.x0) / r); if (ii < 0 || ii >= W || !T.mask[j * W + ii]) continue;
        var Tc = Math.floor(px / 256), L = tiles[Tc + '_' + Tr], h = L ? L.pal[L.idx[oy + px - Tc * 256]] : 0, Hh = h ? hist[h - 1] : null;
        var g = EPY.map(function (yr, e) { var code = Hh ? Hh[EP[yr]] : 0; cls[e][code] = (cls[e][code] || 0) + S; return CODE2G[code]; });
        var st = rip[(py - gy0) * gw + px - gx0];
        for (var e = 0; e < 4; e++) { area[e][g[e]] += S; if (st) ripA[e][g[e]] += S; }
        tr[g[1] * G + g[3]] += S; tr18[g[1] * G + g[2]] += S; total += S;
      }
    }
    return { area: area, cls: cls, rip: ripA, tr: tr, tr18: tr18, total: total, ripNote: 'within about 50 m of LiDAR-traced streams draining at least 0.5 km²' };
  }
  function woody(a) { return WOODY.reduce(function (s, g) { return s + a[g]; }, 0); }
  // the same summary for a custom area (area.js): LCDB pixels whose centres fall inside, every s-th pixel for large areas
  function lcNew() { return { area: EPY.map(function () { return new Float64Array(G); }), cls: EPY.map(function () { return {}; }), rip: EPY.map(function () { return new Float64Array(G); }), tr: new Float64Array(G * G), tr18: new Float64Array(G * G), total: 0 }; }
  function lcAdd(o, Hh, S, stream) {
    var c0 = Hh ? Hh[0] : 0, c1 = Hh ? Hh[3] : 0, c2 = Hh ? Hh[4] : 0, c3 = Hh ? Hh[5] : 0, g0 = CODE2G[c0], g1 = CODE2G[c1], g2 = CODE2G[c2], g3 = CODE2G[c3];
    o.cls[0][c0] = (o.cls[0][c0] || 0) + S; o.cls[1][c1] = (o.cls[1][c1] || 0) + S; o.cls[2][c2] = (o.cls[2][c2] || 0) + S; o.cls[3][c3] = (o.cls[3][c3] || 0) + S;
    o.area[0][g0] += S; o.area[1][g1] += S; o.area[2][g2] += S; o.area[3][g3] += S;
    if (stream) { o.rip[0][g0] += S; o.rip[1][g1] += S; o.rip[2][g2] += S; o.rip[3][g3] += S; }
    o.tr[g1 * G + g3] += S; o.tr18[g1 * G + g2] += S; o.total += S;
  }
  async function landCoverArea(A, progress) {
    var hist = await R.loadHist(), P = 25, s = Math.max(1, Math.ceil(Math.sqrt(A.area / 1500))), S = 0.000625 * s * s;
    var SP = NZArea.spans(A.xy, P, s), need = {}, tiles = {}, done = 0, k, j;
    for (k = 0; k < SP.length; k += 2) { var ty = Math.floor(SP[k] / 256), seg = SP[k + 1]; for (j = 0; j < seg.length; j += 2) for (var tx = Math.floor(seg[j] / 256); tx <= Math.floor(seg[j + 1] / 256); tx++) need[tx + '_' + ty] = 1; }
    var keys = Object.keys(need), queue = keys.slice();
    async function worker() { while (queue.length) { var key = queue.shift(), q = key.split('_'); tiles[key] = await R.lcdbTile(+q[0], +q[1]); done++; progress && progress(done / keys.length); } }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    var o = lcNew();
    for (k = 0; k < SP.length; k += 2) {
      var py = SP[k], Tr = Math.floor(py / 256), oy = (py - Tr * 256) * 256, segs = SP[k + 1], r100 = Math.floor(py / 4);
      for (j = 0; j < segs.length; j += 2) for (var px = segs[j]; px <= segs[j + 1]; px += s) {
        var Tc = Math.floor(px / 256), L = tiles[Tc + '_' + Tr], h = L ? L.pal[L.idx[oy + px - Tc * 256]] : 0, f = fcell(Math.floor(px / 4), r100);
        lcAdd(o, h ? hist[h - 1] : null, S, f && f[1] >= STREAM_A);
      }
    }
    o.ripNote = '100 m cells with at least 0.5 km² upstream'; o.step = s;
    return o;
  }

  // ---------- water quality ----------
  function sitesIn(W, cat) {
    var out = [];
    W.xy.forEach(function (p, i) {
      var c = Math.floor((p[0] - E0) / FR), r = Math.floor((N1 - p[1]) / FR), hit = false;
      for (var a = -1; a <= 1 && !hit; a++) for (var b = -1; b <= 1 && !hit; b++) if (cat.inM(c + a, r + b)) hit = true;
      if (hit) { var f = fcell(c, r); out.push({ i: i, d: Math.hypot(p[0] - cat.snap.x, p[1] - cat.snap.y), a: f ? areaOf(f[1]) : 0 }); }
    });
    return out.sort(function (p, q) { return p.d - q.d; });
  }
  async function downstreamSite(W, cat) {     // follow the flow path for up to 150 km and stop at the first site
    var c = cat.snap.c, r = cat.snap.r;
    for (var k = 0; k < 2000; k++) {
      var f = fcell(c, r);
      if (f === null) { await ensureFlow([Math.floor(c / TS) + '_' + Math.floor(r / TS)]); f = fcell(c, r); }
      if (!f || !f[0]) return null;
      c += DX[f[0]]; r += DY[f[0]];
      for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) { var l = W.cell[(c + a) + ',' + (r + b)]; if (l) { var i = l.filter(function (i) { return W.by[i] && W.by[i].t10; })[0]; if (i !== undefined) return { i: i, d: (k + 1) * FR }; } }
    }
    return null;
  }
  function scoreCell(rec) {
    if (!rec) return '<td class="n muted">–</td>';
    var s = rec[1], pct = rec[2];
    return '<td class="n"><span class="tdot" style="background:' + SCORE_COL[s] + '"></span>' + (pct == null ? '' : (pct > 0 ? '+' : '') + pct.toFixed(1) + '%/yr') + '</td>';
  }
  function siteTable(W, i) {
    var o = W.by[i] || {}, s = W.sites[i], rows = [];
    MEAS_ORDER.forEach(function (m) {
      var t10 = o.t10 && o.t10[m], t20 = o.t20 && o.t20[m], st = o.state && o.state[m];
      if (!t10 && !t20 && !st) return;
      rows.push('<tr><td>' + esc(MEAS_SHORT[m] || m) + '</td>' + scoreCell(t10) + scoreCell(t20) + '<td class="n">' + (st ? fmtNum(st[1]) + ' ' + esc(W.meas[m][1]) + (st[2] ? ' (' + st[2] + ')' : '') : '–') + '</td></tr>');
    });
    return '<div class="tblwrap"><table class="near wq"><thead><tr><th>Measure</th><th class="n">2011–2020</th><th class="n">2001–2020</th><th class="n">Median 2016–20 (NOF)</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>' +
      rollChart(W, i) + '<p class="note">Site ' + esc(s[0]) + '. Dots show trend direction: ' + [2, 1, 0, -1, -2].map(function (k) { return '<span class="tdot" style="background:' + SCORE_COL[k] + '"></span>' + SCORE_TXT[k].toLowerCase(); }).join(', ') + '. Rates are Sen slopes as percent of the median per year.</p>';
  }
  function fmtNum(v) { return v >= 100 ? Math.round(v) : v >= 1 ? v.toFixed(2) : v.toPrecision(2); }
  function rollChart(W, i) {                  // rolling 10-year trends ending 2001-2020 for a few key measures
    var ms = ['NNN', 'DRP', 'ECOLI', 'CLAR', 'MCI'].filter(function (m) { return W.roll[m] && W.roll[m][i]; });
    if (!ms.length) return '';
    var w = 600, h = 34, rowH = 40, x0 = 128, x1 = 590, y0 = 2001, y1 = 2020;
    var sx = function (y) { return x0 + (y - y0) / (y1 - y0) * (x1 - x0); };
    var svg = '<svg class="roll" viewBox="0 0 ' + w + ' ' + (ms.length * rowH + 18) + '" role="img" aria-label="Rolling 10-year trends ending 2001 to 2020">';
    ms.forEach(function (m, k) {
      var y = k * rowH + 6, list = W.roll[m][i];
      svg += '<text x="0" y="' + (y + h / 2 + 4) + '">' + esc(MEAS_SHORT[m]) + '</text><line class="grid" x1="' + x0 + '" x2="' + x1 + '" y1="' + (y + h / 2) + '" y2="' + (y + h / 2) + '"/>';
      list.forEach(function (p) { svg += '<rect x="' + (sx(p[0]) - 9) + '" y="' + (p[1] > 0 ? y + h / 2 - Math.abs(p[1]) * 7 : y + h / 2) + '" width="18" height="' + Math.max(1.5, Math.abs(p[1]) * 7) + '" fill="' + SCORE_COL[p[1]] + '"><title>10 years to ' + p[0] + ': ' + SCORE_TXT[p[1]] + (p[2] != null ? ', ' + p[2] + '% per year' : '') + '</title></rect>'; });
    });
    [2001, 2005, 2010, 2015, 2020].forEach(function (yv) { svg += '<text x="' + sx(yv) + '" y="' + (ms.length * rowH + 14) + '" text-anchor="middle">' + yv + '</text>'; });
    return '<h3>Rolling 10-year trends (bar up = improving, by end year)</h3>' + svg + '</svg>';
  }

  // ---------- NIWA long-term network (NRWQN) ----------
  var NR_CHARTS = ['NNN', 'TN', 'DRP', 'TP', 'ECOLI', 'CLAR'], NR_TABLE = ['NNN', 'TN', 'NH4N', 'DRP', 'TP', 'ECOLI', 'CLAR'];
  var NR_WIN = ['2011-2020', '2015-2024'];
  function nrSitesIn(N, cat) {                // sites whose outlet cell (on the 100 m flow network) is in the catchment
    var out = [];
    N.xy.forEach(function (p, i) {
      var c = Math.floor((p[0] - E0) / FR), r = Math.floor((N1 - p[1]) / FR), hit = false;
      for (var a = -1; a <= 1 && !hit; a++) for (var b = -1; b <= 1 && !hit; b++) if (cat.inM(c + a, r + b)) hit = true;
      if (hit) out.push({ i: i, d: Math.hypot(p[0] - cat.snap.x, p[1] - cat.snap.y) });
    });
    return out.sort(function (p, q) { return p.d - q.d; });
  }
  async function nrDownstream(N, cat) {       // follow the flow path for up to ~400 km
    var c = cat.snap.c, r = cat.snap.r, dist = 0;
    for (var k = 0; k < 3000; k++) {
      var f = fcell(c, r);
      if (f === null) { await ensureFlow([Math.floor(c / TS) + '_' + Math.floor(r / TS)]); f = fcell(c, r); }
      if (!f || !f[0]) return null;
      c += DX[f[0]]; r += DY[f[0]]; dist += (DX[f[0]] && DY[f[0]] ? Math.SQRT2 : 1) * FR;
      for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) { var l = N.cell[(c + a) + ',' + (r + b)]; if (l) return { i: l[0], d: dist }; }
    }
    return null;
  }
  function nrUnit(N, m) { return N.meas[m][1].replace('g/m3', 'g/m³').replace('MPN/100ml', 'per 100 mL'); }
  function nrTrend(N, w, m, i) { var t = N.trends[w] && N.trends[w][m] && N.trends[w][m][i]; return t ? [i, t[0], t[1], t[2]] : null; }
  function niceMax(v) { if (!(v > 0)) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; var k = [1, 2, 3, 4, 5, 6, 8, 10].filter(function (k) { return m <= k + 1e-9; })[0]; return k * p; }
  function nrChart(N, m, i) {
    var ann = N.annual[m] && N.annual[m][i]; if (!ann || ann.length < 3) return '';
    var w = 300, h = 140, x0 = 46, x1 = 292, yT = 24, yB = 112, xa = 1989, xb = 2025;
    var top = niceMax(Math.max.apply(null, ann.map(function (a) { return a[1]; })) * 1.05);
    var sx = function (y) { return x0 + (y - xa) / (xb - xa) * (x1 - x0); }, sy = function (v) { return yB - Math.max(0, Math.min(top, v)) / top * (yB - yT); };
    var unit = nrUnit(N, m);
    var s = '<svg class="nr" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' + esc(MEAS_SHORT[m]) + ', annual medians">';
    s += '<text class="tt" x="0" y="12">' + esc(MEAS_SHORT[m]) + ' (' + esc(unit) + ')</text>';
    s += '<rect class="band" x="' + sx(2012) + '" y="' + yT + '" width="' + (sx(2023) - sx(2012)) + '" height="' + (yB - yT) + '"><title>2012–2023: land-cover change from LCDB</title></rect>';
    [0, top / 2, top].forEach(function (v) { s += '<line class="grid" x1="' + x0 + '" x2="' + x1 + '" y1="' + sy(v) + '" y2="' + sy(v) + '"/><text x="' + (x0 - 5) + '" y="' + (sy(v) + 3) + '" text-anchor="end">' + (v ? fmtNum(v) : '0') + '</text>'; });
    [1990, 2000, 2010, 2020].forEach(function (y) { s += '<text x="' + sx(y) + '" y="' + (yB + 15) + '" text-anchor="middle">' + y + '</text>'; });
    var d = '', prev = null;
    ann.forEach(function (a) { if (a[2] < 6) { prev = null; return; } d += (prev !== null && a[0] === prev + 1 ? 'L' : 'M') + sx(a[0]).toFixed(1) + ',' + sy(a[1]).toFixed(1); prev = a[0]; });
    s += '<path class="nrl" d="' + d + '"/>';
    ann.forEach(function (a) { s += '<circle class="nrp' + (a[2] < 6 ? ' part' : '') + '" cx="' + sx(a[0]).toFixed(1) + '" cy="' + sy(a[1]).toFixed(1) + '" r="2.8"><title>' + a[0] + ': median ' + fmtNum(a[1]) + ' ' + esc(unit) + ' from ' + a[2] + ' sample' + (a[2] === 1 ? '' : 's') + '</title></circle>'; });
    var t = nrTrend(N, '2015-2024', m, i);
    if (t && t[3] > 0) {
      var sl = t[2] / 100 * t[3], ya = t[3] + sl * (2015 - 2019.5), yb2 = t[3] + sl * (2024 - 2019.5);
      s += '<path class="nrt" stroke="' + SCORE_COL[t[1]] + '" d="M' + sx(2015) + ',' + sy(ya) + 'L' + sx(2024) + ',' + sy(yb2) + '"><title>2015–2024: ' + SCORE_TXT[t[1]] + ', ' + (t[2] > 0 ? '+' : '') + t[2] + '% per year</title></path>';
    }
    return s + '</svg>';
  }
  function nrSite(N, i) {
    var s = N.sites[i], rows = [];
    NR_TABLE.forEach(function (m) {
      var a = nrTrend(N, NR_WIN[0], m, i), b = nrTrend(N, NR_WIN[1], m, i), med = b || a;
      if (!a && !b) return;
      rows.push('<tr><td>' + esc(MEAS_SHORT[m]) + '</td>' + scoreCell(a) + scoreCell(b) + '<td class="n">' + (med ? fmtNum(med[3]) + ' ' + esc(nrUnit(N, m)) : '–') + '</td></tr>');
    });
    var charts = NR_CHARTS.map(function (m) { return nrChart(N, m, i); }).join('');
    return '<p><b>' + esc(s[1]) + '</b> (NIWA site ' + esc(s[0]) + '), sampled monthly ' + s[5] + '–' + s[6] + ', ' + s[7].toLocaleString('en-NZ') + ' visits.</p>' +
      (rows.length ? '<div class="tblwrap"><table class="near nrtab"><thead><tr><th>Measure</th><th class="n">2011–2020</th><th class="n">2015–2024</th><th class="n">Median (latest period)</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>'
        : '<p class="muted">Sampling at this site ended too early for trends over 2011–2020 or 2015–2024.</p>') +
      '<div class="nrgrid">' + charts + '</div>' +
      '<p class="note">Annual medians of the monthly samples (hollow: years with fewer than 6 samples). Shaded: 2012 to 2023, the land-cover change measured above. Coloured segment: the 2015–2024 trend (seasonal Sen slope), coloured by confidence as in the table.</p>';
  }
  function nrHTML(C) {
    var N = C.N, h = '<h3>Long-term record since 1989 (NIWA National River Water Quality Network)</h3>';
    if (!N) return '';
    var note = '<p class="note">National River Water Quality Network, NIWA / Earth Sciences New Zealand, via the ESNZ DataHub (CC BY). Values below detection limits count as half the limit. Annual medians and trends (seasonal Mann–Kendall with Sen slopes, at least 8 years and 60% of months sampled) were derived for this site; the monthly data are available from the DataHub.</p>';
    if (C.nrIn.length) {
      h += '<p>' + (C.nrIn.length === 1 ? 'One' : C.nrIn.length) + ' of the 77 sites NIWA has sampled every month since 1989 ' + (C.nrIn.length === 1 ? 'lies' : 'lie') + ' in this ' + noun(C) + '. The long record shows conditions before, during and after the land-cover change measured above.</p>';
      if (C.nrIn.length > 1) h += '<p><label>Site <select id="nrSite">' + C.nrIn.map(function (s, k) { return '<option value="' + s.i + '"' + (k ? '' : ' selected') + '>' + esc(N.sites[s.i][1]) + (s.d < 400 ? ' (at the outlet)' : ' (' + R.fmtDist(s.d) + ' from the outlet)') + '</option>'; }).join('') + '</select></label></p>';
      return h + '<div id="nrOut">' + nrSite(N, C.nrIn[0].i) + '</div>' + note;
    }
    if (C.nrDown) {
      var A = N.area[C.nrDown.i], a = areaKm(C), share = A ? a / A * 100 : null;
      if (C.A) h += '<p>No NIWA long-term site lies in this area. The nearest one downstream of where its largest stream leaves the area is ' + esc(N.sites[C.nrDown.i][1]) + ', about ' + R.fmtDist(C.nrDown.d) + ' down the river' + (A ? ', with a catchment of ' + fmtKm(A) : '') + '.</p>';
      else h += '<p>No NIWA long-term site lies in this catchment. The nearest one downstream is ' + esc(N.sites[C.nrDown.i][1]) + ', about ' + R.fmtDist(C.nrDown.d) + ' down the river' +
        (share != null ? '; this catchment is ' + (share >= 10 ? Math.round(share) : share >= 1 ? share.toFixed(1) : '<1') + '% of the ' + fmtKm(A) + ' that drains to it, so its record ' + (share >= 50 ? 'mostly reflects this catchment' : 'mixes in a lot of other land') : '') + '.</p>';
      return h + '<div id="nrOut">' + nrSite(N, C.nrDown.i) + '</div>' + note;
    }
    return h + '<p class="muted">None of the 77 NIWA long-term sites lies in or downstream of this ' + noun(C) + '.</p>';
  }

  // ---------- Sentinel-2 NDVI (Earth Search STAC + COGs read in the browser) ----------
  var STAC = 'https://earth-search.aws.element84.com/v1/search';
  var tiffs = new Map();
  async function rng(url, off, len) {
    var r = await fetch(url, { headers: { Range: 'bytes=' + off + '-' + (off + len - 1) } });
    if (!(r.status === 206 || r.status === 200)) throw new Error('fetch ' + r.status);
    var b = new Uint8Array(await r.arrayBuffer()); return r.status === 200 ? b.subarray(off, off + len) : b;
  }
  function tiffOpen(url) {
    if (!tiffs.has(url)) tiffs.set(url, (async function () {
      var head = await rng(url, 0, 65536), dv = new DataView(head.buffer, head.byteOffset, head.byteLength), le = head[0] === 0x49;
      var SZ = { 1: 1, 3: 2, 4: 4, 12: 8, 16: 8 };
      async function vals(type, count, voff) {
        var n = SZ[type] * count, src = dv, o;
        if (n <= 4) o = voff; else { var off = dv.getUint32(voff, le); if (off + n <= head.byteLength) o = off; else { var b = await rng(url, off, n); src = new DataView(b.buffer, b.byteOffset, b.byteLength); o = 0; } }
        var a = new Array(count); for (var i = 0; i < count; i++) a[i] = type === 3 ? src.getUint16(o + 2 * i, le) : type === 4 ? src.getUint32(o + 4 * i, le) : src.getUint8(o + i);
        return a;
      }
      var ifds = [], off = dv.getUint32(4, le);
      while (off && off + 2 < head.byteLength) {
        var cnt = dv.getUint16(off, le), I = {};
        for (var i = 0; i < cnt; i++) {
          var e = off + 2 + 12 * i, tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
          if ([256, 257, 258, 317, 322, 323].indexOf(tag) >= 0) I[tag] = (await vals(type, 1, e + 8))[0];
          else if (tag === 324) I.off = await vals(type, count, e + 8); else if (tag === 325) I.len = await vals(type, count, e + 8);
        }
        ifds.push({ w: I[256], h: I[257], bps: I[258], pred: I[317] || 1, tw: I[322], th: I[323], off: I.off, len: I.len });
        off = dv.getUint32(off + 2 + 12 * cnt, le);
      }
      return { ifds: ifds, tiles: new Map() };
    })());
    return tiffs.get(url);
  }
  async function tiffTile(url, T, L, j) {
    var k = L + ':' + j;
    if (!T.tiles.has(k)) T.tiles.set(k, (async function () {
      var I = T.ifds[L]; if (!I.len[j]) return null;
      var raw = await R.inflate(await rng(url, I.off[j], I.len[j])), n = I.tw * I.th;
      var a = I.bps === 16 ? new Uint16Array(raw.buffer, raw.byteOffset, n) : raw.subarray(0, n);
      if (I.bps === 16) a = new Uint16Array(a);           // aligned copy
      if (I.pred === 2) for (var y = 0; y < I.th; y++) { var o = y * I.tw; for (var x = 1; x < I.tw; x++) a[o + x] += a[o + x - 1]; }
      return a;
    })());
    return T.tiles.get(k);
  }
  // sample a COG at points given in the image CRS; tr = [res, 0, x0, 0, -res, y0] of the full-resolution image
  async function sampleCOG(url, tr, pts, targetRes) {
    var T = await tiffOpen(url), L = 0;
    for (var k = T.ifds.length - 1; k >= 0; k--) if (tr[0] * T.ifds[0].w / T.ifds[k].w <= targetRes * 1.01) { L = k; break; }
    var I = T.ifds[L], res = tr[0] * T.ifds[0].w / I.w, across = Math.ceil(I.w / I.tw), out = new Float32Array(pts.length).fill(NaN), groups = {};
    pts.forEach(function (p, i) {
      var px = Math.floor((p[0] - tr[2]) / res), py = Math.floor((tr[5] - p[1]) / res);
      if (px < 0 || py < 0 || px >= I.w || py >= I.h) return;
      var j = Math.floor(py / I.th) * across + Math.floor(px / I.tw); (groups[j] = groups[j] || []).push([i, (py % I.th) * I.tw + (px % I.tw)]);
    });
    await Promise.all(Object.keys(groups).map(function (j) { return tiffTile(url, T, L, +j).then(function (a) { if (a) groups[j].forEach(function (g) { out[g[0]] = a[g[1]]; }); }); }));
    return out;
  }
  function utm(epsg) { var z = epsg % 100, s = epsg >= 32700; return '+proj=utm +zone=' + z + (s ? ' +south' : '') + ' +datum=WGS84 +units=m +no_defs'; }
  function inPolyLL(lon, lat, geom) {
    var polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    return polys.some(function (p) { return inRing(lon, lat, p[0]); });
  }
  function samplePts(C) {                      // up to ~2,500 NZTM points spread over the active catchment
    var out = [], i, step;
    if (C.A) {
      var sp = Math.max(20, Math.sqrt(C.A.area * 1e6 / 2500)), SP = NZArea.spans(C.A.xy, sp);
      for (i = 0; i < SP.length; i += 2) { var yy = N1 - (SP[i] + 0.5) * sp, sg = SP[i + 1]; for (var q = 0; q < sg.length; q += 2) for (var px = sg[q]; px <= sg[q + 1]; px++) out.push([E0 + (px + 0.5) * sp, yy]); }
      if (!out.length) out.push(C.A.insideXY.slice());
    } else if (C.useL) {
      var T = C.lidar, W = T.win.W, r = T.win.r, cells = Int32Array.from(T.cells).sort();
      step = Math.max(1, Math.floor(cells.length / 2500));
      for (i = 0; i < cells.length; i += step) { var x = cells[i] % W, y = (cells[i] - x) / W; out.push([T.win.x0 + (x + 0.5) * r, T.win.y1 - (y + 0.5) * r]); }
    } else {
      var cat = C.cat; step = Math.max(1, Math.floor(cat.n / 2500));
      for (i = 0; i < cat.n; i += step) out.push([E0 + (cat.c[i] + 0.5) * FR, N1 - (cat.r[i] + 0.5) * FR]);
    }
    return out;
  }
  async function ndviSeries(xy, areaKm2, status) {
    var pts = xy.map(function (p) { return R.toLL(p[0], p[1]); }), i;
    var lons = pts.map(function (p) { return p[0]; }), lats = pts.map(function (p) { return p[1]; });
    var bbox = [Math.min.apply(null, lons), Math.min.apply(null, lats), Math.max.apply(null, lons), Math.max.apply(null, lats)];
    var targetRes = areaKm2 < 60 ? 20 : areaKm2 < 1500 ? 40 : 80, results = [], years = [];
    for (var y = 2019; y <= 2026; y++) years.push(y);
    for (var yi = 0; yi < years.length; yi++) {
      var yr = years[yi];
      status('Summer ' + (yr - 1) + '/' + String(yr).slice(2) + ': searching Sentinel-2 scenes…');
      var body = { collections: ['sentinel-2-l2a'], bbox: bbox, datetime: (yr - 1) + '-12-01T00:00:00Z/' + yr + '-03-31T23:59:59Z', limit: 60,
        query: { 'eo:cloud_cover': { lt: 35 } }, sortby: [{ field: 'properties.eo:cloud_cover', direction: 'asc' }] };
      var js = await fetch(STAC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return r.json(); });
      var byDate = {};
      (js.features || []).forEach(function (f) { var d = f.properties.datetime.slice(0, 10); (byDate[d] = byDate[d] || []).push(f); });
      var best = null;
      Object.keys(byDate).forEach(function (d) {
        var items = byDate[d], cov = 0;
        pts.forEach(function (p) { if (items.some(function (f) { return inPolyLL(p[0], p[1], f.geometry); })) cov++; });
        cov /= pts.length;
        var cloud = items.reduce(function (s, f) { return s + f.properties['eo:cloud_cover']; }, 0) / items.length, sc = cov - cloud / 100;
        if (!best || sc > best.sc) best = { d: d, items: items, cov: cov, cloud: cloud, sc: sc };
      });
      if (!best || best.cov < 0.5) { results.push({ year: yr, none: true }); continue; }
      status('Summer ' + (yr - 1) + '/' + String(yr).slice(2) + ': reading ' + best.items.length + ' scene' + (best.items.length > 1 ? 's' : '') + ' from ' + best.d + '…');
      var red = new Float32Array(pts.length).fill(NaN), nir = red.slice(), scl = red.slice();
      for (var k = 0; k < best.items.length; k++) {
        var f = best.items[k], idx = [], sub = [];
        pts.forEach(function (p, i) { if (isNaN(red[i]) && inPolyLL(p[0], p[1], f.geometry)) { idx.push(i); sub.push(proj4('EPSG:4326', utm(f.properties['proj:epsg']), p)); } });
        if (!idx.length) continue;
        var A = f.assets, off = (parseFloat(f.properties['s2:processing_baseline']) >= 4 && !f.properties['earthsearch:boa_offset_applied']) ? 1000 : 0;
        var rr = await Promise.all([sampleCOG(A.red.href, A.red['proj:transform'], sub, targetRes), sampleCOG(A.nir.href, A.nir['proj:transform'], sub, targetRes), sampleCOG(A.scl.href, A.scl['proj:transform'], sub, Math.max(20, targetRes))]);
        idx.forEach(function (i, j) { red[i] = rr[0][j] - off; nir[i] = rr[1][j] - off; scl[i] = rr[2][j]; });
      }
      var vals = [];
      for (i = 0; i < pts.length; i++) { var s = scl[i]; if ((s === 4 || s === 5 || s === 6 || s === 7) && red[i] + nir[i] > 0) vals.push((nir[i] - red[i]) / (nir[i] + red[i])); else vals.push(NaN); }
      var good = vals.filter(function (v) { return !isNaN(v); }).sort(function (a, b) { return a - b; });
      results.push({ year: yr, date: best.d, cloud: best.cloud, valid: good.length / pts.length, median: good.length ? good[Math.floor(good.length / 2)] : NaN,
        dense: good.length ? good.filter(function (v) { return v >= 0.75; }).length / good.length : NaN, vals: vals, ids: best.items.map(function (f) { return f.id; }) });
    }
    return { pts: pts, results: results, targetRes: targetRes };
  }

  // ---------- rendering ----------
  var layer = L.layerGroup(), ndviLayer = L.layerGroup(), current = null, wqLayer = L.layerGroup();
  function clear() { if (window.NZArea) NZArea.cancelDraw(); layer.clearLayers(); ndviLayer.clearLayers(); current = null; R.map.removeLayer(layer); R.map.removeLayer(ndviLayer); }
  function bar(parts, total) {
    return '<div class="stack">' + parts.map(function (p) { var w = p[1] / total * 100; return w < 0.15 ? '' : '<span style="width:' + w.toFixed(2) + '%;background:' + p[2] + '" title="' + esc(p[0]) + ': ' + w.toFixed(1) + '%"></span>'; }).join('') + '</div>';
  }
  function render(P, id) {
    var el = $('catch'); if (!el) return;
    el.innerHTML = '<h2>Catchment and water quality</h2><p>Trace the river catchment that drains to this point, or choose an area of your own such as a park, reserve or farm. Then compare its land-cover change since 2012 (tree planting, regenerating bush, harvest and clearance) with water-quality trends at monitoring sites and a satellite vegetation index.</p>' +
      '<p class="dl"><button class="btn" type="button" id="catchGo">Analyse the catchment upstream of this point</button><button class="btn ghost" type="button" id="areaGo" aria-expanded="false" aria-controls="areaPanel">Use a custom area…</button></p><div id="areaPanel" hidden></div><div id="catchOut"></div>';
    $('catchGo').onclick = function () { run(P, id); };
    $('areaGo').onclick = function () {
      var pn = $('areaPanel'), open = pn.hidden; pn.hidden = !open; this.setAttribute('aria-expanded', String(open));
      if (open && !pn.dataset.ready && window.NZArea) { pn.dataset.ready = '1'; NZArea.panel(pn, P, function (A) { chooseArea(P, id, A); }); }
    };
    var o = P.opts || {};
    if (o.areaObj) runArea(P, id, o.areaObj);
    else if (o.area && window.NZArea) {
      $('catchOut').innerHTML = '<p class="loadline" id="catchStatus">Loading the area from the link…</p>';
      NZArea.fromHash(o.area).then(function (A) { if (R.runId() === id) runArea(P, id, A); }, function (e) { var s = $('catchStatus'); if (s) s.textContent = 'The area in this link could not be loaded (' + (e && e.message || e) + ').'; });
    } else if (o.catchment) run(P, id);
  }
  // ---------- custom areas (area.js) ----------
  function chooseArea(P, id, A) {
    var pn = $('areaPanel'); if (pn) { pn.hidden = true; var b = $('areaGo'); if (b) b.setAttribute('aria-expanded', 'false'); }
    if (NZArea.inside(P.x, P.y, A.xy)) runArea(P, id, A);
    else R.choose(A.inside[0], A.inside[1], A.name, true, { areaObj: A, area: A.hash });   // move the report into the area
  }
  async function runArea(P, id, A) {
    var out = $('catchOut'), go = $('catchGo'); if (!out) return;
    if (go) go.disabled = true;
    history.replaceState(null, '', '#' + P.lat.toFixed(5) + ',' + P.lon.toFixed(5) + (A.hash ? ',a=' + A.hash : ''));
    out.innerHTML = '<p class="loadline" id="catchStatus">Preparing ' + esc(A.name) + '…</p>';
    var st = function (t) { var e = $('catchStatus'); if (e) e.textContent = t; };
    layer.clearLayers(); ndviLayer.clearLayers();
    var poly = L.polygon(A.mp.map(function (p) { return p.map(function (r) { return r.map(function (q) { return [q[1], q[0]]; }); }); }), { color: NZArea.COL, weight: 2, fillOpacity: 0.08, interactive: false });
    layer.addLayer(poly); layer.addTo(R.map); R.map.fitBounds(poly.getBounds(), { padding: [20, 20], maxZoom: 16 });
    var b = A.bbox, keys = {};
    for (var ty = Math.floor((N1 - b.y1) / FT); ty <= Math.floor((N1 - b.y0) / FT); ty++) for (var tx = Math.floor((b.x0 - E0) / FT); tx <= Math.floor((b.x1 - E0) / FT); tx++) keys[tx + '_' + ty] = 1;
    st('Loading the river network…');
    await ensureFlow(Object.keys(keys));
    if (R.runId() !== id) return;
    var SP = NZArea.spans(A.xy, FR), cols = [], rows = [], set = new Set(), k, j, best = -1, ba = 0;
    for (k = 0; k < SP.length; k += 2) { var seg = SP[k + 1]; for (j = 0; j < seg.length; j += 2) for (var c = seg[j]; c <= seg[j + 1]; c++) { cols.push(c); rows.push(SP[k]); set.add(c * 100000 + SP[k]); } }
    if (!cols.length) { var c0 = Math.floor((A.insideXY[0] - E0) / FR), r0 = Math.floor((N1 - A.insideXY[1]) / FR); cols.push(c0); rows.push(r0); set.add(c0 * 100000 + r0); }
    for (k = 0; k < cols.length; k++) { var f = fcell(cols[k], rows[k]); if (f && f[0] && f[1] > ba) { ba = f[1]; best = k; } }   // where the largest stream leaves the area
    var sc = best >= 0 ? cols[best] : cols[0], sr = best >= 0 ? rows[best] : rows[0];
    var cat = { c: Int32Array.from(cols), r: Int32Array.from(rows), n: cols.length, inM: function (c, r) { return set.has(c * 100000 + r) ? 1 : 0; },
      snap: { c: sc, r: sr, x: E0 + (sc + 0.5) * FR, y: N1 - (sr + 0.5) * FR, moved: 0, area: areaOf(ba) }, exit: best >= 0 };
    if (cat.exit && cat.snap.area >= 0.5) { var sll = R.toLL(cat.snap.x, cat.snap.y); layer.addLayer(L.circleMarker([sll[1], sll[0]], { radius: 6, color: NZArea.COL, weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip('The largest stream leaves the area here (' + fmtKm(cat.snap.area) + ' upstream)')); }
    st('Summarising land cover in ' + fmtKm(A.area) + '…');
    var lc = await landCoverArea(A, function (p) { st('Loading land cover… ' + Math.round(p * 100) + '%'); });
    if (R.runId() !== id) return;
    var W = null; try { W = await loadWQ(); } catch (e) { W = null; }
    var inside = W ? sitesInArea(W.xy, A, cat).filter(function (s) { return W.by[s.i]; }) : [], down = W && !inside.length && cat.exit ? await downstreamSite(W, cat) : null;
    var N = null; try { N = await loadNR(); } catch (e) { N = null; }
    var nrIn = N ? sitesInArea(N.xy, A, cat) : [], nrDown = N && !nrIn.length && cat.exit ? await nrDownstream(N, cat) : null;
    if (R.runId() !== id) return;
    current = { kind: 'area', A: A, P: P, id: id, cat: cat, polys: null, lc: lc, lc100: lc, W: W, inside: inside, down: down, N: N, nrIn: nrIn, nrDown: nrDown, ndvi: null, alt: null, lidar: null, useL: false, lplan: null };
    rerender(current);
    if (go) go.disabled = false;
  }
  function sitesInArea(xy, A, cat) {          // monitoring sites inside the area, largest upstream area first
    var out = [], b = A.bbox;
    xy.forEach(function (p, i) {
      if (p[0] < b.x0 || p[0] > b.x1 || p[1] < b.y0 || p[1] > b.y1 || !NZArea.inside(p[0], p[1], A.xy)) return;
      var f = fcell(Math.floor((p[0] - E0) / FR), Math.floor((N1 - p[1]) / FR));
      out.push({ i: i, d: Math.hypot(p[0] - cat.snap.x, p[1] - cat.snap.y), a: f ? areaOf(f[1]) : 0 });
    });
    return out.sort(function (p, q) { return q.a - p.a; });
  }
  function areaHTML(C) {
    var A = C.A, lc = C.lc, a = lc.total, w12 = woody(lc.area[1]) / a * 100, w18 = woody(lc.area[2]) / a * 100, w23 = woody(lc.area[3]) / a * 100;
    var osmUrl = A.osm ? 'https://www.openstreetmap.org/' + { N: 'node', W: 'way', R: 'relation' }[A.osm[0]] + '/' + A.osm.slice(1) : null;
    var src = A.source === 'osm' ? esc(A.kind || 'Area') + ' boundary from <a href="' + osmUrl + '" target="_blank" rel="noopener">OpenStreetMap</a>'
      : A.source === 'file' ? 'uploaded from ' + esc(A.file) : A.source === 'link' ? 'from a shared link' : 'drawn on the map';
    return '<p class="areahead"><span class="sw" style="background:' + NZArea.COL + '"></span><b>' + esc(A.name) + '</b> · ' + src + '</p>' +
      '<div class="kpis"><div><b>' + (A.area >= 100 ? Math.round(A.area).toLocaleString('en-NZ') : A.area >= 1 ? A.area.toFixed(1) : A.area.toFixed(2)) + ' km²</b><span>area</span></div>' +
      '<div><b>' + w12.toFixed(1) + '% → ' + w23.toFixed(1) + '%</b><span>woody cover 2012 → 2023</span></div>' +
      '<div><b>' + ((w23 - w12) >= 0 ? '+' : '') + (w23 - w12).toFixed(1) + ' pts</b><span>change in woody cover (' + ((w18 - w12) >= 0 ? '+' : '') + (w18 - w12).toFixed(1) + ' by 2018)</span></div>' +
      '<div><b>' + C.inside.length + '</b><span>monitoring site' + (C.inside.length === 1 ? '' : 's') + ' in the area</span></div></div>' +
      (C.cat.exit && C.cat.snap.area >= 0.5 ? '<p class="altbox">The largest stream in this area drains ' + fmtKm(C.cat.snap.area) + ' where it leaves the area (marked on the map). <button class="btn ghost" type="button" id="areaMain">Analyse that stream’s whole catchment</button></p>' : '') +
      '<p class="note">Land cover is summarised from the 25 m LCDB pixels whose centres fall inside the area' + (lc.step > 1 ? ' (every ' + ({ 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth' }[lc.step] || lc.step + 'th') + ' pixel each way, as the area is large)' : '') + '. Monitoring sites count when they lie inside it; if none do, the report follows the 100 m river network from where the largest stream leaves the area to the nearest site downstream. An area is not a catchment: streams flowing into it also carry water from land outside it.' +
      (A.hash ? '' : ' This uploaded boundary has too many corners to fit in a link; share the GeoJSON instead.') + (A.source === 'osm' ? ' Boundary © OpenStreetMap contributors (ODbL).' : '') + '</p>';
  }
  async function run(P, id, force) {
    var out = $('catchOut'), go = $('catchGo'); if (!out) return;
    go.disabled = true; history.replaceState(null, '', '#' + P.lat.toFixed(5) + ',' + P.lon.toFixed(5) + ',c' + (P.opts && P.opts.lidar && !force ? ',l' : ''));
    out.innerHTML = '<p class="loadline" id="catchStatus">Tracing the catchment…</p>';
    var st = function (t) { var e = $('catchStatus'); if (e) e.textContent = t; };
    var cat = await delineate(P.x, P.y, function (p) { st('Tracing the catchment… ' + Math.round(p * 100) + '%'); }, force);
    if (R.runId() !== id) return;
    if (!cat) { st('No river network here (the point may be at sea or outside the mapped land).'); go.disabled = false; return; }
    st('Mapping the catchment outline…');
    await new Promise(function (r) { setTimeout(r, 0); });
    var rings = boundary(cat), polys = polygons(rings);
    layer.clearLayers();
    var ll = polys.map(function (p) { return p.map(ringLL); });
    var poly = L.polygon(ll, { color: '#23698a', weight: 2, fillOpacity: 0.06, interactive: false });
    layer.addLayer(poly); var sll = R.toLL(cat.snap.x, cat.snap.y);
    layer.addLayer(L.circleMarker([sll[1], sll[0]], { radius: 6, color: '#23698a', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip('Catchment outlet'));
    layer.addTo(R.map); R.map.fitBounds(poly.getBounds(), { padding: [20, 20], maxZoom: 15 });
    st('Summarising land cover in ' + cat.n.toLocaleString('en-NZ') + ' cells…');
    var lc = await landCover(cat, function (p) { st('Loading land cover… ' + Math.round(p * 100) + '%'); });
    if (R.runId() !== id) return;
    var W = null; try { W = await loadWQ(); } catch (e) { W = null; }
    var inside = W ? sitesIn(W, cat).filter(function (s) { return W.by[s.i]; }) : [], down = W && !inside.length ? await downstreamSite(W, cat) : null;
    var N = null; try { N = await loadNR(); } catch (e) { N = null; }
    var nrIn = N ? nrSitesIn(N, cat) : [], nrDown = N && !nrIn.length ? await nrDownstream(N, cat) : null;
    var alt = force ? null : await snap(P.x, P.y, 6);   // a much larger river within 600 m?
    if (alt && (alt.c === cat.snap.c && alt.r === cat.snap.r || areaOf(alt.a) < 3 * cat.snap.area)) alt = null;
    if (R.runId() !== id) return;
    current = { P: P, id: id, cat: cat, polys: polys, lc: lc, lc100: lc, W: W, inside: inside, down: down, N: N, nrIn: nrIn, nrDown: nrDown, ndvi: null, alt: alt,
      lidar: null, useL: false, lplan: window.NZLidar ? NZLidar.plan(catBounds(cat)) : null };
    if (current.lplan) { try { current.lcov = await NZLidar.coverage(current.lplan); } catch (e) { current.lcov = null; } if (R.runId() !== id) return; }
    rerender(current);
    go.disabled = false;
    if (P.opts && P.opts.lidar && !force && current.lplan && !(current.lcov && !current.lcov.lidar)) runLidar(current);
  }
  function rerender(C) {
    var out = $('catchOut'); if (!out) return;
    out.innerHTML = (C.A ? areaHTML(C) : summaryHTML(C)) + landHTML(C) + wqHTML(C) + nrHTML(C) + ndviShell(C) + exportHTML(C);
    wire(C);
  }
  function areaKm(C) { return C.A ? C.A.area : C.useL ? C.lidar.area : C.cat.n * 0.01; }
  function noun(C) { return C.A ? 'area' : 'catchment'; }
  function catBounds(cat) {
    var c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
    for (var i = 0; i < cat.n; i++) { var c = cat.c[i], r = cat.r[i]; if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r; }
    return { x0: E0 + c0 * FR, x1: E0 + (c1 + 1) * FR, y0: N1 - (r1 + 1) * FR, y1: N1 - r0 * FR };
  }

  // ---------- LiDAR outline (lidar.js) ----------
  async function runLidar(C) {
    var btn = $('lidarGo'), st = function (t) { var e = $('lidarStatus'); if (e) { e.hidden = false; e.textContent = t; } };
    var alive = function () { return current === C && R.runId() === C.id; };
    if (btn) btn.disabled = true;
    try {
      var T = await NZLidar.trace({
        bounds: catBounds(C.cat), outlet: { x: C.cat.snap.x, y: C.cat.snap.y, area: C.cat.n * 0.01 }, progress: st, alive: alive,
        prepare: function (c0, r0, c1, r1) { var ks = {}; for (var ty = Math.floor(r0 / TS); ty <= Math.floor(r1 / TS); ty++) for (var tx = Math.floor(c0 / TS); tx <= Math.floor(c1 / TS); tx++) ks[tx + '_' + ty] = 1; return ensureFlow(Object.keys(ks)); },
        land: function (c, r) { var f = fcell(c, r); return f && f[0] ? 1 : 0; }
      });
      if (!T || !alive()) return;
      st('Summarising land cover in the LiDAR catchment…');
      T.lc = await landCoverL(T, function (p) { st('Loading land cover… ' + Math.round(p * 100) + '%'); });
      if (!alive()) return;
      C.lidar = T; setMode(C, true);
    } catch (e) {
      if (!alive()) return;
      st('LiDAR tracing did not work here (' + (e && e.message || e) + ').');
      if (btn) btn.disabled = false;
    }
  }
  function setMode(C, useL) {
    C.useL = useL; C.lc = useL ? C.lidar.lc : C.lc100; C.ndvi = null; ndviLayer.clearLayers();
    rerender(C); drawOutline(C);
    history.replaceState(null, '', '#' + C.P.lat.toFixed(5) + ',' + C.P.lon.toFixed(5) + ',c' + (useL ? ',l' : ''));
  }
  function llRing(ring) { return ring.map(function (p) { var ll = R.toLL(p[0], p[1]); return [ll[1], ll[0]]; }); }
  function drawOutline(C) {                    // the active outline solid, the other one dashed
    layer.clearLayers();
    var solid = { color: '#23698a', weight: 2, fillOpacity: 0.06, interactive: false }, dashed = { color: '#23698a', weight: 1.5, dashArray: '5 5', fill: false, interactive: false };
    layer.addLayer(L.polygon(C.polys.map(function (p) { return p.map(ringLL); }), C.useL ? dashed : solid));
    if (C.lidar) layer.addLayer(L.polygon(C.lidar.polys.map(function (p) { return p.map(llRing); }), C.useL ? solid : dashed));
    var o = C.useL ? C.lidar.outlet : C.cat.snap, sll = R.toLL(o.x, o.y);
    layer.addLayer(L.circleMarker([sll[1], sll[0]], { radius: 6, color: '#23698a', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip('Catchment outlet'));
    layer.addTo(R.map);
  }
  function lidarHTML(C) {
    var T = C.lidar;
    if (T) {
      var a100 = C.cat.n * 0.01, d = (T.area - a100) / a100 * 100;
      var only8 = T.share8 > 0.99, what = only8 ? 'the 8 m contour DEM (there is no LiDAR here yet)' : 'the LINZ 1 m LiDAR elevation model';
      return '<div class="lidarbox"><p>' + (C.useL
        ? '<b>Outline and land cover from ' + (only8 ? 'the 8 m DEM' : 'LiDAR') + '.</b> Traced on ' + what + ' read at ' + T.r + '&nbsp;m: ' + fmtKm(T.area) + ', against ' + fmtKm(a100) + ' from the 100 m flow grid (' + (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(0) + '%, dashed on the map).'
        : '<b>' + (only8 ? '8 m DEM' : 'LiDAR') + ' outline available.</b> ' + fmtKm(T.area) + ' traced at ' + T.r + '&nbsp;m (dashed on the map). The figures below use the 100 m flow grid.') +
        (T.share8 > 0.01 && !only8 ? ' About ' + Math.round(T.share8 * 100) + '% of it has no LiDAR yet, so the 8 m contour DEM was used there.' : '') +
        (Math.abs(d) > 50 ? ' Outlines this different usually mean flat land with drains and culverts, where neither is reliable; check them against the aerial photos.' : '') +
        (T.edge ? ' The catchment reaches the edge of the area read, so it may be larger than shown.' : '') +
        ' <button class="btn ghost" type="button" id="lidarMode">' + (C.useL ? 'Use the 100 m outline' : 'Use the LiDAR outline') + '</button></p></div>';
    }
    if (!C.lplan || !window.NZLidar) return '';
    if (C.lcov && !C.lcov.lidar) return '<p class="note">No LiDAR has been published for this area yet, so the outline cannot be sharpened.</p>';
    return '<div class="lidarbox"><p><b>Sharpen the outline with LiDAR.</b> Re-trace this catchment on the LINZ 1 m LiDAR elevation model, read at ' + C.lplan.r + '&nbsp;m (about ' + Math.max(1, Math.round(C.lplan.mb)) + '&nbsp;MB to download). It helps most for catchments of a few km² and on flat land, where the 100 m grid can put the divide in the wrong place. ' +
      '<button class="btn ghost" type="button" id="lidarGo">Trace with LiDAR</button></p><p class="loadline" id="lidarStatus" hidden></p></div>';
  }
  function summaryHTML(C) {
    var A = areaKm(C), lc = C.lc, a = lc.total, w12 = woody(lc.area[1]) / a * 100, w18 = woody(lc.area[2]) / a * 100, w23 = woody(lc.area[3]) / a * 100;
    return '<div class="kpis"><div><b>' + (A >= 100 ? Math.round(A).toLocaleString('en-NZ') : A >= 1 ? A.toFixed(1) : A.toFixed(2)) + ' km²</b><span>catchment area' + (C.useL ? (C.lidar.share8 > 0.99 ? ' (8 m DEM)' : ' (LiDAR)') : '') + '</span></div>' +
      '<div><b>' + w12.toFixed(1) + '% → ' + w23.toFixed(1) + '%</b><span>woody cover 2012 → 2023</span></div>' +
      '<div><b>' + ((w23 - w12) >= 0 ? '+' : '') + (w23 - w12).toFixed(1) + ' pts</b><span>change in woody cover (' + ((w18 - w12) >= 0 ? '+' : '') + (w18 - w12).toFixed(1) + ' by 2018)</span></div>' +
      '<div><b>' + C.inside.length + '</b><span>monitoring site' + (C.inside.length === 1 ? '' : 's') + ' in the catchment</span></div></div>' +
      (C.alt ? '<p class="altbox">A larger river (' + fmtKm(areaOf(C.alt.a)) + ' upstream) runs about ' + R.fmtDist(Math.hypot(C.alt.c - Math.floor((C.P.x - E0) / FR), C.alt.r - Math.floor((N1 - C.P.y) / FR)) * FR) + ' from this point. <button class="btn ghost" type="button" id="altGo">Use that river instead</button></p>' : '') +
      '<p class="note">Outlet snapped to the strongest stream within 200 m' + (C.cat.snap.moved > 1 ? ' (moved ' + R.fmtDist(C.cat.snap.moved) + ')' : '') + '. Catchments come from 100 m flow directions derived from the LINZ-contour DEM with Topo50 rivers burnt in; boundaries are approximate, especially on flat plains and for catchments under a few km².' +
      (C.useL ? ' The LiDAR outlet is the cell within 150 m of that outlet whose upstream area best matches' + (C.lidar.outlet.moved > 1 ? ' (' + R.fmtDist(C.lidar.outlet.moved) + ' away)' : '') + '; flow is routed with a priority-flood over the LiDAR surface, so culverts under roads are not represented. LiDAR: Toitū Te Whenua LINZ, New Zealand LiDAR 1m DEM and Contour-Interpolated 8m DEM (CC BY 4.0).' : '') +
      ' Monitoring sites are matched on the 100 m grid.</p>' + lidarHTML(C);
  }
  function landHTML(C) {
    var lc = C.lc, a = lc.total, rows = '';
    GROUPS.forEach(function (g, i) {
      if (g[0] === 'none') return;
      var v = EPY.map(function (y, e) { return lc.area[e][i]; });
      if (Math.max.apply(null, v) < a * 0.001) return;
      var d = v[3] - v[1];
      rows += '<tr><td><span class="sw" style="background:' + g[2] + '"></span>' + esc(g[1]) + '</td>' + v.map(function (x) { return '<td class="n">' + (x / a * 100).toFixed(1) + '%</td>'; }).join('') +
        '<td class="n ' + (d > 0.0005 * a ? 'up' : d < -0.0005 * a ? 'down' : '') + '">' + (d >= 0 ? '+' : '−') + fmtKm(Math.abs(d)) + '</td></tr>';
    });
    var bars = EPY.map(function (y, e) { return '<div class="barrow"><span class="yl">' + y + '</span>' + bar(GROUPS.map(function (g, i) { return [g[1], lc.area[e][i], g[2]]; }), a) + '</div>'; }).join('');
    // main transitions 2012 -> 2023
    var tr = [];
    for (var i = 0; i < G; i++) for (var j = 0; j < G; j++) if (i !== j && lc.tr[i * G + j] > 0) tr.push([i, j, lc.tr[i * G + j]]);
    tr.sort(function (p, q) { return q[2] - p[2]; });
    var planted = sumTr(lc.tr, ['pasture', 'crop', 'natgrass', 'exshrub', 'regen', 'harv'], ['exotic']), regen = sumTr(lc.tr, ['pasture', 'crop', 'natgrass', 'exshrub', 'exotic', 'harv', 'urban'], ['native', 'regen']);
    var harvest = sumTr(lc.tr, ['exotic'], ['harv']), cleared = sumTr(lc.tr, ['native', 'regen', 'exotic', 'exshrub', 'harv'], ['pasture', 'crop', 'urban']);
    var ripT = woody(lc.rip[1]), ripE = woody(lc.rip[3]), ripA = lc.rip[1].reduce(function (s, v) { return s + v; }, 0);
    return '<h3>Land cover in the ' + noun(C) + ' (LCDB)</h3>' + bars +
      '<div class="tblwrap"><table class="near lc"><thead><tr><th>Cover</th>' + EPY.map(function (y) { return '<th class="n">' + R.season(y) + '</th>'; }).join('') + '<th class="n">2012→2023</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<h3>Changes since 2012</h3><ul class="chg">' +
      '<li><b>' + fmtKm(planted) + '</b> became plantation forest (new planting, including carbon forestry)</li>' +
      '<li><b>' + fmtKm(regen) + '</b> became native forest or regenerating native scrub (restoration planting or reversion)</li>' +
      '<li><b>' + fmtKm(harvest) + '</b> of plantation forest was harvested; <b>' + fmtKm(cleared) + '</b> of woody cover became pasture, crops or urban land</li>' +
      (ripA > 0 ? '<li>Along streams (' + lc.ripNote + ', ' + fmtKm(ripA) + '): woody cover ' + (ripT / ripA * 100).toFixed(1) + '% in 2012 and ' + (ripE / ripA * 100).toFixed(1) + '% in 2023</li>' : '') +
      '</ul><details class="trs"><summary>Largest land-cover transitions 2012 → 2023</summary><table class="near"><tbody>' +
      tr.slice(0, 12).map(function (t) { return '<tr><td>' + esc(GROUPS[t[0]][1]) + ' → ' + esc(GROUPS[t[1]][1]) + '</td><td class="n">' + fmtKm(t[2]) + '</td></tr>'; }).join('') + '</tbody></table></details>' +
      '<p class="note">LCDB maps change at a minimum of about 1 ha, so narrow riparian plantings and young trees are often missed until they form a canopy; the satellite series below and finer imagery classification can pick up more.</p>';
  }
  function sumTr(tr, from, to) { var s = 0; from.forEach(function (f) { to.forEach(function (t) { s += tr[GI[f] * G + GI[t]]; }); }); return s; }
  function fmtKm(v) { return v >= 10 ? Math.round(v).toLocaleString('en-NZ') + ' km²' : v >= 0.1 ? v.toFixed(1) + ' km²' : Math.round(v * 100) + ' ha'; }
  function wqHTML(C) {
    if (!C.W) return '<h3>Water quality</h3><p class="muted">The water-quality data could not be loaded.</p>';
    var W = C.W, h = '<h3>River water quality at monitored sites</h3>';
    if (C.inside.length) {
      var opts = C.inside.map(function (s, k) { return '<option value="' + s.i + '"' + (k ? '' : ' selected') + '>' + esc(W.sites[s.i][0]) + (C.A ? ' (' + (s.a >= 1 ? Math.round(s.a) : s.a.toFixed(1)) + ' km² upstream)' : s.d < 300 ? ' (at the outlet)' : ' (' + R.fmtDist(s.d) + ' from the outlet, ' + (s.a >= 1 ? Math.round(s.a) : s.a.toFixed(1)) + ' km² upstream)') + '</option>'; }).join('');
      h += '<p><label>Site <select id="wqSite">' + opts + '</select></label></p><div id="wqTable">' + siteTable(W, C.inside[0].i) + '</div>';
    } else if (C.down) {
      h += (C.A ? '<p>No monitored site lies inside this area. The nearest site downstream of where its largest stream leaves the area is ' + esc(W.sites[C.down.i][0]) + ', about ' + R.fmtDist(C.down.d) + ' further down the river, so its results reflect a larger catchment.</p>'
        : '<p>No monitored site lies inside this catchment. The nearest site downstream is ' + esc(W.sites[C.down.i][0]) + ', about ' + R.fmtDist(C.down.d) + ' down the river, so its results include this catchment as part of a larger one.</p>') + siteTable(W, C.down.i);
    } else h += '<p class="muted">No monitored site lies in or close downstream of this ' + noun(C) + '.</p>';
    return h + '<p class="note">State and trends from the Ministry for the Environment and Stats NZ (data from regional councils and NIWA, analysed by Whitehead et al. 2021; CC BY 4.0). Trend periods end in 2020, so compare them with land-cover change from 2012 to 2018 as well as to 2023. More recent data for each site: <a href="https://www.lawa.org.nz/explore-data/river-quality/" target="_blank" rel="noopener">LAWA</a>.</p>';
  }
  function ndviShell(C) {
    return '<h3>Satellite vegetation index (Sentinel-2)</h3><p>Summer NDVI from one clear Sentinel-2 scene per summer since 2018/19, sampled across the ' + noun(C) + ' directly from the Earth Search archive. It downloads about 5 to 60 MB depending on ' + noun(C) + ' size.</p>' +
      '<p><button class="btn ghost" type="button" id="ndviGo">Compute the summer NDVI series</button></p><div id="ndviOut"></div>';
  }
  function exportHTML(C) {
    return '<h3>Download for analysis</h3><p class="dl"><button class="btn ghost" type="button" data-dl="geojson">' + (C.A ? 'Area' : 'Catchment') + ' outline (GeoJSON)</button> <button class="btn ghost" type="button" data-dl="lc">Land cover by year (CSV)</button> ' +
      '<button class="btn ghost" type="button" data-dl="tr">Transitions 2012→2023 (CSV)</button> <button class="btn ghost" type="button" data-dl="wq">Water-quality trends (CSV)</button> ' +
      (C.nrIn.length || C.nrDown ? '<button class="btn ghost" type="button" data-dl="nr">NIWA annual medians since 1989 (CSV)</button> ' : '') + '<button class="btn ghost" type="button" data-dl="stac">Sentinel-2 search (JSON)</button></p>';
  }
  function wire(C) {
    var sel = $('wqSite'); if (sel) sel.onchange = function () { $('wqTable').innerHTML = siteTable(C.W, +this.value); };
    var nsel = $('nrSite'); if (nsel) nsel.onchange = function () { $('nrOut').innerHTML = nrSite(C.N, +this.value); };
    var ab = $('altGo'); if (ab) ab.onclick = function () { run(C.P, C.id, { c: C.alt.c, r: C.alt.r }); };
    var lg = $('lidarGo'); if (lg) lg.onclick = function () { runLidar(C); };
    var lm = $('lidarMode'); if (lm) lm.onclick = function () { setMode(C, !C.useL); };
    var am = $('areaMain'); if (am) am.onclick = function () { run(C.P, C.id, { c: C.cat.snap.c, r: C.cat.snap.r }); };
    $('ndviGo').onclick = async function () {
      var b = this; b.disabled = true; var o = $('ndviOut');
      o.innerHTML = '<p class="loadline" id="ndviStatus">Starting…</p>';
      try {
        C.ndvi = await ndviSeries(samplePts(C), areaKm(C), function (t) { var e = $('ndviStatus'); if (e) e.textContent = t; });
        o.innerHTML = ndviHTML(C); drawNdviMap(C);
      } catch (e) { o.innerHTML = '<p class="muted">The satellite archive could not be read (' + esc(e.message) + ').</p>'; b.disabled = false; }
    };
    [].forEach.call(document.querySelectorAll('[data-dl]'), function (b) { b.onclick = function () { download(C, b.dataset.dl); }; });
  }
  function ndviHTML(C) {
    var rs = C.ndvi.results.filter(function (r) { return !r.none && r.valid >= 0.3; });
    if (!rs.length) return '<p class="muted">No clear summer scenes were found for this ' + noun(C) + '.</p>';
    var w = 600, h = 200, x0 = 44, x1 = 590, yT = 14, yB = 170, ya = 2019, yb = 2026;
    var sx = function (y) { return x0 + (y - ya) / (yb - ya) * (x1 - x0); }, sy = function (v) { return yB - v * (yB - yT); };
    var svg = '<svg class="ndvi" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Summer NDVI by year">';
    [0, 0.25, 0.5, 0.75, 1].forEach(function (v) { svg += '<line class="grid" x1="' + x0 + '" x2="' + x1 + '" y1="' + sy(v) + '" y2="' + sy(v) + '"/><text x="' + (x0 - 6) + '" y="' + (sy(v) + 3) + '" text-anchor="end">' + v + '</text>'; });
    [2019, 2024].forEach(function (y, k) { svg += '<line class="ep" x1="' + sx(y) + '" x2="' + sx(y) + '" y1="' + yT + '" y2="' + yB + '"/><text x="' + (sx(y) + 3) + '" y="' + (yT - 3) + '" text-anchor="start">LCDB ' + ['2018/19', '2023/24'][k] + '</text>'; });
    var line = function (key, cls) { return '<path class="' + cls + '" d="' + rs.map(function (r, k) { return (k ? 'L' : 'M') + sx(r.year) + ',' + sy(r[key]); }).join('') + '"/>' + rs.map(function (r) { return '<circle class="' + cls + '" cx="' + sx(r.year) + '" cy="' + sy(r[key]) + '" r="3.5"><title>' + (r.year - 1) + '/' + String(r.year).slice(2) + ' (' + r.date + '): ' + (key === 'median' ? 'median NDVI ' + r.median.toFixed(3) : (r.dense * 100).toFixed(1) + '% of points NDVI ≥ 0.75') + '</title></circle>'; }).join(''); };
    svg += line('median', 'nd1') + line('dense', 'nd2');
    for (var y = ya; y <= yb; y++) svg += '<text x="' + sx(y) + '" y="' + (yB + 16) + '" text-anchor="middle">' + (y - 1) + '/' + String(y).slice(2) + '</text>';
    svg += '</svg>';
    var f = rs[0], l = rs[rs.length - 1];
    return svg + '<p class="legend-inline"><span class="sw" style="background:#2f7d4f"></span>median NDVI &nbsp; <span class="sw" style="background:#b5a832"></span>share of points with NDVI ≥ 0.75 (dense vegetation)</p>' +
      '<p>From ' + (f.year - 1) + '/' + String(f.year).slice(2) + ' to ' + (l.year - 1) + '/' + String(l.year).slice(2) + ' the median NDVI went from ' + f.median.toFixed(3) + ' to ' + l.median.toFixed(3) + ', and the dense-vegetation share from ' + (f.dense * 100).toFixed(0) + '% to ' + (l.dense * 100).toFixed(0) + '%. The map shows the change at each sample point (green: greener, brown: less green).</p>' +
      '<p class="note">Single summer scenes vary with drought, grazing and harvest, so treat one-year steps with caution. ' + C.ndvi.pts.length.toLocaleString('en-NZ') + ' sample points at about ' + C.ndvi.targetRes + ' m; clouds, shadows and snow are excluded using the scene classification layer. Sentinel-2 L2A via Earth Search (Element 84), Copernicus data.</p>' +
      '<p class="dl"><button class="btn ghost" type="button" data-dl="ndvi">NDVI by summer (CSV)</button></p>';
  }
  function drawNdviMap(C) {
    ndviLayer.clearLayers();
    var rs = C.ndvi.results.filter(function (r) { return !r.none && r.valid >= 0.3; }); if (rs.length < 2) return;
    var a = rs[0].vals, b = rs[rs.length - 1].vals, ren = L.canvas({ padding: 0.2 });
    C.ndvi.pts.forEach(function (p, i) {
      if (isNaN(a[i]) || isNaN(b[i])) return;
      var d = Math.max(-0.3, Math.min(0.3, b[i] - a[i])), t = (d + 0.3) / 0.6;
      var col = 'rgb(' + Math.round(150 + (1 - t) * 90 - t * 110) + ',' + Math.round(110 + t * 70) + ',' + Math.round(60 + t * 20) + ')';
      ndviLayer.addLayer(L.circleMarker([p[1], p[0]], { renderer: ren, radius: 3, stroke: false, fillColor: col, fillOpacity: 0.85, interactive: false }));
    });
    ndviLayer.addTo(R.map);
    [].forEach.call(document.querySelectorAll('#ndviOut [data-dl]'), function (bt) { bt.onclick = function () { download(C, bt.dataset.dl); }; });
  }
  function outlineLL(C) {                     // active outline as GeoJSON polygon coordinates [lon, lat]
    var f = function (x, y) { var ll = R.toLL(x, y); return [+ll[0].toFixed(6), +ll[1].toFixed(6)]; };
    if (C.A) return C.A.mp.map(function (p) { return p.map(function (r) { return r.map(function (q) { return [+q[0].toFixed(6), +q[1].toFixed(6)]; }); }); });
    if (C.useL) return C.lidar.polys.map(function (p) { return p.map(function (ring) { return ring.map(function (q) { return f(q[0], q[1]); }); }); });
    return C.polys.map(function (p) { return p.map(function (r) { return r.pts.map(function (q) { return f(E0 + q[0] * FR, N1 - q[1] * FR); }); }); });
  }
  function download(C, kind) {
    var name = C.A ? 'area_' + (C.A.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'custom') : 'catchment_' + C.P.lat.toFixed(4) + '_' + C.P.lon.toFixed(4), txt, type = 'text/csv';
    if (kind === 'geojson') {
      var coords = outlineLL(C), T = C.lidar, o = C.useL && !C.A ? T.outlet : C.cat.snap, sll = R.toLL(o.x, o.y);
      var props = C.A ? { name: C.A.name, kind: C.A.kind || null, source: C.A.source === 'osm' ? 'OpenStreetMap (ODbL)' : C.A.source, osm_id: C.A.osm || null, area_km2: +C.A.area.toFixed(4), created: new Date().toISOString() } : C.useL ? { area_km2: +T.area.toFixed(3), area_100m_grid_km2: +(C.cat.n * 0.01).toFixed(2), outlet_lon: +sll[0].toFixed(6), outlet_lat: +sll[1].toFixed(6),
        method: 'D8 priority-flood on the LINZ New Zealand LiDAR 1m DEM read at ' + T.r + ' m' + (T.share8 > 0 ? ', with the New Zealand Contour-Interpolated 8m DEM where there is no LiDAR (' + (T.share8 * 100).toFixed(1) + '% of the catchment)' : ''),
        dem_sheets: T.sheets.join(' '), source: 'Toitū Te Whenua LINZ, CC BY 4.0', created: new Date().toISOString() }
        : { area_km2: +(C.cat.n * 0.01).toFixed(2), outlet_lon: +sll[0].toFixed(6), outlet_lat: +sll[1].toFixed(6), method: '100 m D8 flow directions from LINZ-contour DEM with Topo50 rivers burnt in (priority-flood)', created: new Date().toISOString() };
      txt = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: props,
        geometry: coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords } }] });
      type = 'application/geo+json'; name += C.useL && !C.A ? '_lidar.geojson' : '.geojson';
    } else if (kind === 'lc') {
      txt = 'group,' + EPY.map(function (y) { return 'km2_' + y; }).join(',') + '\n' + GROUPS.map(function (g, i) { return '"' + g[1] + '",' + EPY.map(function (y, e) { return C.lc.area[e][i].toFixed(4); }).join(','); }).join('\n') +
        '\n\nlcdb_class,' + EPY.map(function (y) { return 'km2_' + y; }).join(',') + '\n' + Object.keys(R.LCDB).map(function (k) { return '"' + R.LCDB[k][0] + '",' + EPY.map(function (y, e) { return (C.lc.cls[e][k] || 0).toFixed(4); }).join(','); }).join('\n') + '\n';
      name += '_landcover.csv';
    } else if (kind === 'tr') {
      txt = 'from_2012,to_2023,km2\n';
      for (var i = 0; i < G; i++) for (var j = 0; j < G; j++) if (C.lc.tr[i * G + j] > 0) txt += '"' + GROUPS[i][1] + '","' + GROUPS[j][1] + '",' + C.lc.tr[i * G + j].toFixed(4) + '\n';
      name += '_transitions.csv';
    } else if (kind === 'wq') {
      txt = 'site,lat,lon,measure,period,trend,percent_per_year,median\n';
      var list = C.inside.length ? C.inside.map(function (s) { return s.i; }) : C.down ? [C.down.i] : [];
      list.forEach(function (i) { var o = C.W.by[i] || {}, s = C.W.sites[i]; [['t10', '2011-2020'], ['t20', '2001-2020'], ['t30', '1991-2020']].forEach(function (p) { if (!o[p[0]]) return; Object.keys(o[p[0]]).forEach(function (m) { var r = o[p[0]][m]; txt += s[0] + ',' + s[1] + ',' + s[2] + ',' + m + ',' + p[1] + ',"' + SCORE_TXT[r[1]] + '",' + (r[2] == null ? '' : r[2]) + ',' + (r[3] == null ? '' : r[3]) + '\n'; }); }); });
      name += '_water_quality.csv';
    } else if (kind === 'nr') {
      var N = C.N, ids = C.nrIn.length ? C.nrIn.map(function (s) { return s.i; }) : [C.nrDown.i];
      txt = '# National River Water Quality Network, NIWA / Earth Sciences New Zealand, via the ESNZ DataHub (CC BY). Annual medians of monthly samples; values below detection limits count as half the limit.\n' +
        'site,name,lat,lon,measure,units,year,median,samples\n';
      ids.forEach(function (i) { var s = N.sites[i]; Object.keys(N.meas).forEach(function (m) { ((N.annual[m] || {})[i] || []).forEach(function (a) { txt += s[0] + ',"' + s[1] + '",' + s[3] + ',' + s[4] + ',' + m + ',' + N.meas[m][1] + ',' + a[0] + ',' + a[1] + ',' + a[2] + '\n'; }); }); });
      txt += '\nsite,measure,period,trend,percent_per_year,median,months\n';
      ids.forEach(function (i) { var s = N.sites[i]; NR_WIN.forEach(function (w) { Object.keys(N.trends[w] || {}).forEach(function (m) { var t = N.trends[w][m][i]; if (t) txt += s[0] + ',' + m + ',' + w + ',"' + SCORE_TXT[t[0]] + '",' + t[1] + ',' + t[2] + ',' + t[3] + '\n'; }); }); });
      name += '_niwa_nrwqn_annual.csv';
    } else if (kind === 'ndvi') {
      txt = 'summer,scene_date,cloud_percent,valid_share,median_ndvi,dense_share,scenes\n' + C.ndvi.results.map(function (r) { return r.none ? (r.year - 1) + '/' + r.year + ',,,,,,' : (r.year - 1) + '/' + r.year + ',' + r.date + ',' + r.cloud.toFixed(1) + ',' + r.valid.toFixed(3) + ',' + r.median.toFixed(4) + ',' + r.dense.toFixed(4) + ',"' + r.ids.join(' ') + '"'; }).join('\n') + '\n';
      name += '_ndvi.csv';
    } else if (kind === 'stac') {
      var b = outlineLL(C)[0][0], lo = b.map(function (p) { return p[0]; }), la = b.map(function (p) { return p[1]; });
      txt = JSON.stringify({ url: STAC, method: 'POST', body: { collections: ['sentinel-2-l2a'], bbox: [Math.min.apply(null, lo), Math.min.apply(null, la), Math.max.apply(null, lo), Math.max.apply(null, la)].map(function (v) { return +v.toFixed(5); }), datetime: '2015-07-01T00:00:00Z/..', query: { 'eo:cloud_cover': { lt: 20 } }, limit: 100 } }, null, 2);
      type = 'application/json'; name += '_sentinel2_stac_query.json';
    }
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- map layer of monitoring sites ----------
  var tools = document.querySelector('.maptools');
  if (tools) {
    var lab = document.createElement('label'); lab.innerHTML = '<input type="checkbox" id="wqOn"> Water-quality sites';
    var sel = document.createElement('select'); sel.id = 'wqMeas'; sel.setAttribute('aria-label', 'Water-quality measure');
    sel.innerHTML = MEAS_ORDER.map(function (m) { return '<option value="' + m + '"' + (m === 'NNN' ? ' selected' : '') + '>' + MEAS_SHORT[m] + ' trend 2011–20</option>'; }).join('');
    tools.appendChild(lab); tools.appendChild(sel);
    var drawTok = 0;
    var drawSites = function () {
      var tok = ++drawTok;
      wqLayer.clearLayers();
      loadWQ().then(function (W) {
        if (tok !== drawTok) return;
        var m = sel.value, ren = L.canvas({ padding: 0.3 });
        (W.t10[m] || []).forEach(function (r) {
          var s = W.sites[r[0]];
          wqLayer.addLayer(L.circleMarker([s[1], s[2]], { renderer: ren, radius: 5, color: '#fff', weight: 1, fillColor: SCORE_COL[r[1]], fillOpacity: 0.95 })
            .bindTooltip(esc(s[0]) + ': ' + MEAS_SHORT[m] + ' ' + SCORE_TXT[r[1]].toLowerCase() + (r[2] != null ? ' (' + (r[2] > 0 ? '+' : '') + r[2] + '%/yr)' : '') + '. Click to analyse its catchment.')
            .on('click', function () { R.choose(s[1], s[2], 'Monitoring site ' + s[0], true, { catchment: true }); }));
        });
        return loadNR().catch(function () { return null; });
      }).then(function (N) {                  // NIWA long-term sites on top: larger, dark ring, coloured by the 2015-2024 trend
        if (!N || tok !== drawTok) return;
        var m = sel.value, ren = L.canvas({ padding: 0.3 });
        N.sites.forEach(function (s, i) {
          var t = nrTrend(N, '2015-2024', m, i), ll = N.ll[i];
          wqLayer.addLayer(L.circleMarker([s[3], s[4]], { renderer: ren, radius: 7.5, color: '#1b2420', weight: 2.5, fillColor: t ? SCORE_COL[t[1]] : '#ffffff', fillOpacity: 0.95 })
            .bindTooltip('NIWA long-term site ' + esc(s[0]) + ', ' + esc(s[1]) + ' (monthly ' + s[5] + '–' + s[6] + '): ' + (t ? MEAS_SHORT[m] + ' 2015–2024 ' + SCORE_TXT[t[1]].toLowerCase() + ' (' + (t[2] > 0 ? '+' : '') + t[2] + '%/yr)' : 'no 2015–2024 trend for ' + (MEAS_SHORT[m] || m)) + '. Click to analyse its catchment.')
            .on('click', function () { R.choose(ll[0], ll[1], 'NIWA site ' + s[0] + ' ' + s[1], true, { catchment: true }); }));
        });
      }).then(function () { if ($('wqOn').checked) wqLayer.addTo(R.map); });
    };
    $('wqOn').addEventListener('change', function () { if (this.checked) { drawSites(); if (R.map.getZoom() > 9) R.map.setZoom(8); } else R.map.removeLayer(wqLayer); });
    sel.addEventListener('change', function () { if ($('wqOn').checked) drawSites(); });
  }

  window.NZCatch = { render: render, clear: clear, delineate: delineate, landCover: landCover, loadWQ: loadWQ, state: function () { return current; } };
})();
