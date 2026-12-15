// Custom areas for the catchment section: named areas from OpenStreetMap (near the point, or by name),
// polygons drawn on the map or uploaded as GeoJSON. catchment.js runs the land-cover and water-quality
// summaries on the chosen area.
(function () {
  'use strict';
  var R = window.NZReport, $ = function (id) { return document.getElementById(id); }, esc = R.esc;
  var E0 = 1000000, N1 = 6250000, MAX_KM2 = 30000, COL = '#6b3fa0';
  var NOMINATIM = 'https://nominatim.openstreetmap.org/';
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

  // ---------- geometry ----------
  function ringArea(r) { var a = 0; for (var i = 0; i + 1 < r.length; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2; }
  function closeRing(r) { var a = r[0], b = r[r.length - 1]; if (a[0] !== b[0] || a[1] !== b[1]) r = r.concat([a.slice()]); return r; }
  // normalise a GeoJSON Polygon or MultiPolygon (lon/lat, or NZTM if the numbers are large) into an area object
  function make(geom, meta) {
    var mp = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : null;
    if (!mp) throw new Error('the shape is not a polygon');
    var nztm = Math.abs(mp[0][0][0][0]) > 1000;
    mp = mp.map(function (p) { return p.filter(function (r) { return r.length >= 3; }).map(function (r) { return closeRing(r.map(function (q) { return [+q[0], +q[1]]; })); }); }).filter(function (p) { return p.length && p[0].length >= 4; });
    if (!mp.length) throw new Error('the polygon has fewer than three corners');
    var xy = mp.map(function (p) { return p.map(function (r) { return r.map(function (q) { return nztm ? q.slice() : R.toNZTM(q[0], q[1]); }); }); });
    if (nztm) mp = xy.map(function (p) { return p.map(function (r) { return r.map(function (q) { var ll = R.toLL(q[0], q[1]); return [+ll[0].toFixed(6), +ll[1].toFixed(6)]; }); }); });
    var area = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, nv = 0;
    xy.forEach(function (p) { p.forEach(function (r, k) { area += (k ? -1 : 1) * Math.abs(ringArea(r)); nv += r.length - 1; r.forEach(function (q) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }); }); });
    area /= 1e6;
    if (!(x1 > 1000000 && x0 < 2150000 && y1 > 4700000 && y0 < 6250000)) throw new Error('the area is outside New Zealand');
    if (area > MAX_KM2) throw new Error('the area is ' + Math.round(area).toLocaleString('en-NZ') + ' km², more than the ' + MAX_KM2.toLocaleString('en-NZ') + ' km² this page can summarise');
    var A = Object.assign({ name: 'Custom area', source: 'drawn' }, meta || {}, { mp: mp, xy: xy, area: area, nv: nv, bbox: { x0: x0, x1: x1, y0: y0, y1: y1 } });
    // a point inside the area, near the middle of its bounding box
    var P = Math.max(5, Math.sqrt(area * 1e6) / 25), S = spans(xy, P), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, best = null;
    for (var k = 0; k < S.length; k += 2) { var y = N1 - (S[k] + 0.5) * P, seg = S[k + 1]; for (var j = 0; j < seg.length; j += 2) for (var px = seg[j]; px <= seg[j + 1]; px++) { var x = E0 + (px + 0.5) * P, d = (x - cx) * (x - cx) + (y - cy) * (y - cy); if (!best || d < best[2]) best = [x, y, d]; } }
    if (!best) { var r0 = xy[0][0]; best = [r0[0][0], r0[0][1]]; }
    var ll = R.toLL(best[0], best[1]); A.inside = [ll[1], ll[0]]; A.insideXY = [best[0], best[1]];
    A.hash = A.osm ? 'o.' + A.osm : nv <= 1000 ? 'p.' + encode(mp) : null;
    return A;
  }
  // even-odd scanline over all rings: for each grid row (pixel size P, aligned to E0/N1) whose centres cross the
  // area, [row, [col0, col1, col0, col1, ...]] with inclusive column ranges of pixel centres inside; step skips rows and columns
  function spans(xy, P, step) {
    step = step || 1;
    var ex = [], i, k;
    xy.forEach(function (p) { p.forEach(function (r) { for (var j = 0; j + 1 < r.length; j++) ex.push(r[j][0], r[j][1], r[j + 1][0], r[j + 1][1]); }); });
    var n = ex.length / 4, r0 = new Int32Array(n), r1 = new Int32Array(n), ord = [], lo = Infinity, hi = -Infinity;
    for (i = 0; i < n; i++) {
      var ya = Math.min(ex[4 * i + 1], ex[4 * i + 3]), yb = Math.max(ex[4 * i + 1], ex[4 * i + 3]);
      r0[i] = Math.floor((N1 - yb) / P - 0.5) + 1; r1[i] = Math.floor((N1 - ya) / P - 0.5);
      if (r1[i] >= r0[i]) { ord.push(i); if (r0[i] < lo) lo = r0[i]; if (r1[i] > hi) hi = r1[i]; }
    }
    ord.sort(function (a, b) { return r0[a] - r0[b]; });
    var out = [], act = [], oi = 0;
    for (var py = Math.ceil(lo / step) * step; py <= hi; py += step) {
      while (oi < ord.length && r0[ord[oi]] <= py) act.push(ord[oi++]);
      act = act.filter(function (e) { return r1[e] >= py; });
      var y = N1 - (py + 0.5) * P, xs = [];
      for (k = 0; k < act.length; k++) { var e = act[k], x1 = ex[4 * e], y1 = ex[4 * e + 1], x2 = ex[4 * e + 2], y2 = ex[4 * e + 3]; if ((y1 > y) !== (y2 > y)) xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1)); }
      if (xs.length < 2) continue;
      xs.sort(function (a, b) { return a - b; });
      var seg = [];
      for (k = 0; k + 1 < xs.length; k += 2) {
        var a = Math.ceil(((xs[k] - E0) / P - 0.5) / step) * step, b = Math.floor((xs[k + 1] - E0) / P - 0.5);
        if (b >= a) seg.push(a, b);
      }
      if (seg.length) out.push(py, seg);
    }
    return out;
  }
  function inside(x, y, xy) {
    var c = false;
    xy.forEach(function (p) { p.forEach(function (r) { for (var i = 0, j = r.length - 1; i < r.length; j = i++) { var a = r[i], b = r[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } }); });
    return c;
  }
  function fmtA(a) { return a >= 10 ? Math.round(a).toLocaleString('en-NZ') + ' km²' : a >= 0.1 ? a.toFixed(1) + ' km²' : Math.max(0.01, a * 100).toFixed(a * 100 >= 1 ? 0 : 2) + ' ha'; }
  function geomArea(g) { try { var xy = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(function (p) { return p.map(function (r) { return r.map(function (q) { return R.toNZTM(q[0], q[1]); }); }); }); var a = 0; xy.forEach(function (p) { p.forEach(function (r, k) { a += (k ? -1 : 1) * Math.abs(ringArea(r)); }); }); return a / 1e6; } catch (e) { return NaN; } }

  // ---------- links: OSM ids, or polygons as polyline-style deltas in a URL-safe alphabet ----------
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function encNum(v, out) { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 0x20) { out.push(B64[0x20 | (v & 0x1f)]); v >>>= 5; } out.push(B64[v]); }
  function encode(mp) {
    return mp.map(function (p) { return p.map(function (r) { var o = [], la = 0, lo = 0; r.slice(0, -1).forEach(function (q) { var a = Math.round(q[1] * 1e5), b = Math.round(q[0] * 1e5); encNum(a - la, o); encNum(b - lo, o); la = a; lo = b; }); return o.join(''); }).join('.'); }).join('~');
  }
  function decode(s) {
    return s.split('~').map(function (ps) { return ps.split('.').map(function (rs) {
      var pts = [], i = 0, la = 0, lo = 0;
      function num() { var res = 0, sh = 0, b; do { b = B64.indexOf(rs[i++]); if (b < 0) throw new Error('bad area link'); res |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); return res & 1 ? ~(res >> 1) : res >> 1; }
      while (i < rs.length) { la += num(); lo += num(); pts.push([lo / 1e5, la / 1e5]); }
      return closeRing(pts);
    }); });
  }
  async function getJSON(url) {                      // Nominatim sometimes turns a request away when busy, so try once more after 2 s
    for (var i = 0; ; i++) {
      try { var r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
      catch (e) { if (i >= 1) throw e; await new Promise(function (res) { setTimeout(res, 2000); }); }
    }
  }
  async function lookup(osm, extra) {                 // geometry of an OSM object from Nominatim, e.g. R16793896
    var js = await getJSON(NOMINATIM + 'lookup?osm_ids=' + encodeURIComponent(osm) + '&format=jsonv2&polygon_geojson=1&polygon_threshold=0.00001&extratags=1');
    var r = js && js[0];
    if (!r || !r.geojson || !/Polygon/.test(r.geojson.type)) throw new Error('OpenStreetMap has no boundary for this feature');
    return make(r.geojson, Object.assign({ name: r.name || r.display_name.split(',')[0], kind: kindOf(Object.assign({}, r.extratags || {}, { type: r.type })), source: 'osm', osm: osm }, extra || {}));
  }
  async function fromHash(h) {
    if (/^o\.[NWR]\d+$/.test(h)) return lookup(h.slice(2));
    if (/^p\./.test(h)) return make({ type: 'MultiPolygon', coordinates: decode(h.slice(2)) }, { name: 'Shared area', source: 'link' });
    throw new Error('unrecognised area link');
  }

  // ---------- named areas ----------
  var SKIP = { boundary: /^(administrative|timezone|postal_code|census|statistical|political|maritime|local_authority|religious_administration|health|police|ceremonial|electoral)$/, place: /^(region|state|country|county|continent|archipelago|ocean|sea|province|district)$/, natural: /^(bay|strait|sea|coastline|cape)$/ };
  function kindOf(t) {
    if (t.protection_title) return t.protection_title;
    var v = t.leisure === 'nature_reserve' ? 'Nature reserve' : t.boundary === 'national_park' ? 'National park' : t.leisure || t.boundary || t.landuse || t.natural || t.place || t.amenity || t.type || 'area';
    return String(v).replace(/_/g, ' ').replace(/^./, function (c) { return c.toUpperCase(); });
  }
  async function overpass(q) {
    var last = null;
    for (var i = 0; i < OVERPASS.length; i++) {
      var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 12000);
      try {
        var r = await fetch(OVERPASS[i], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
        clearTimeout(timer);
        if (!r.ok) { last = 'HTTP ' + r.status; continue; }
        var js = await r.json().catch(function () { return null; });
        if (js && js.elements) return js;
        last = 'busy';
      } catch (e) { clearTimeout(timer); last = e.name === 'AbortError' ? 'timed out' : e.message; }
    }
    throw new Error(last || 'unavailable');
  }
  async function nearby(lat, lon) {                   // named areas containing the point or within 1.5 km
    var T = '[~"^(leisure|boundary|landuse|natural)$"~"^(park|nature_reserve|protected_area|national_park|forest|wood|wetland|recreation_ground|conservation|scrub|heath|grassland|mud|water|golf_course|farmland|meadow|orchard|vineyard|reservoir)$"]';
    var p = lat.toFixed(5) + ',' + lon.toFixed(5);
    var js;
    try { js = await overpass('[out:json][timeout:25];is_in(' + p + ')->.a;(way(pivot.a)[name];rel(pivot.a)[name];way(around:1500,' + p + ')[name]' + T + ';rel(around:1500,' + p + ')[name]' + T + ';);out tags bb;'); }
    catch (e) { return nearbyNominatim(lat, lon, e); }
    var seen = {}, out = [];
    js.elements.forEach(function (e) {
      var t = e.tags || {}, b = e.bounds, id = (e.type === 'relation' ? 'R' : e.type === 'way' ? 'W' : 'N') + e.id;
      if (seen[id] || !t.name || !b || e.type === 'node') return; seen[id] = 1;
      if (Object.keys(SKIP).some(function (k) { return t[k] && SKIP[k].test(t[k]); })) return;
      var bx = (b.maxlon - b.minlon) * 111 * Math.cos(lat * Math.PI / 180), by = (b.maxlat - b.minlat) * 111, ba = bx * by;
      if (ba > MAX_KM2 * 2) return;
      var within = lat >= b.minlat && lat <= b.maxlat && lon >= b.minlon && lon <= b.maxlon;
      out.push({ osm: id, name: t.name, kind: kindOf(t), within: within, ba: ba });
    });
    return out.sort(function (a, b) { return (b.within - a.within) || (a.ba - b.ba); }).slice(0, 14);
  }
  // fallback when no Overpass server answers: Nominatim tag searches in a box around the point, one request a second as its usage policy asks.
  // Nominatim matches on each area's centre, so large areas centred further away can be missed.
  async function nearbyNominatim(lat, lon, why) {
    var k = Math.cos(lat * Math.PI / 180), dy = 3 / 111, dx = 3 / (111 * k), vb = [lon - dx, lat + dy, lon + dx, lat - dy].map(function (v) { return v.toFixed(5); }).join(',');
    var tags = ['[leisure=park]', '[boundary=protected_area]', '[leisure=nature_reserve]', '[boundary=national_park]'], seen = {}, out = [], ok = 0;
    for (var i = 0; i < tags.length; i++) {
      if (i) await new Promise(function (r) { setTimeout(r, 1100); });
      var js = await getJSON(NOMINATIM + 'search?q=' + encodeURIComponent(tags[i]) + '&viewbox=' + vb + '&bounded=1&countrycodes=nz&format=jsonv2&extratags=1&limit=25').then(function (j) { ok++; return j; }, function () { return []; });
      js.forEach(function (r) {
        var id = (r.osm_type || '')[0].toUpperCase() + r.osm_id, b = (r.boundingbox || []).map(Number);
        if (r.osm_type === 'node' || !r.name || seen[id] || b.length !== 4) return; seen[id] = 1;
        var ex = Math.max(0, b[2] - lon, lon - b[3]) * 111 * k, ey = Math.max(0, b[0] - lat, lat - b[1]) * 111, d = Math.hypot(ex, ey);
        if (d > 1.5) return;
        var t = Object.assign({}, r.extratags || {}); t[r.category] = r.type;
        out.push({ osm: id, name: r.name, kind: kindOf(t), within: d === 0, ba: (b[3] - b[2]) * 111 * k * (b[1] - b[0]) * 111 });
      });
    }
    if (!ok) throw why || new Error('unavailable');
    out = out.sort(function (a, b) { return (b.within - a.within) || (a.ba - b.ba); }).slice(0, 14);
    out.via = 'nominatim';
    return out;
  }
  async function search(q) {
    var js = await getJSON(NOMINATIM + 'search?q=' + encodeURIComponent(q) + '&countrycodes=nz&format=jsonv2&polygon_geojson=1&polygon_threshold=0.00001&extratags=1&limit=15');
    return js.filter(function (r) { return r.geojson && /Polygon/.test(r.geojson.type); }).map(function (r) {
      return { osm: r.osm_type[0].toUpperCase() + r.osm_id, name: r.name || r.display_name.split(',')[0], kind: kindOf(Object.assign({}, r.extratags || {}, { type: r.type })), where: r.display_name.split(',').slice(1).map(function (x) { return x.trim(); }).filter(function (x) { return x && !/^\d/.test(x); }).slice(0, 2).join(', '), geojson: r.geojson, km2: geomArea(r.geojson) };
    });
  }

  // ---------- drawing ----------
  var drawing = null;
  function cancelDraw() { if (drawing) drawing.stop(); }
  function startDraw(onDone, say) {
    cancelDraw();
    var map = R.map, pts = [], g = L.layerGroup().addTo(map), line = L.polyline([], { color: COL, weight: 2, interactive: false }).addTo(g);
    var guide = L.polyline([], { color: COL, weight: 1.5, dashArray: '4 4', interactive: false }).addTo(g), marks = L.layerGroup().addTo(g);
    var narrow = window.innerWidth < 600, bar = L.control({ position: narrow ? 'bottomleft' : 'topright' });
    bar.onAdd = function () {
      var d = L.DomUtil.create('div', 'drawbar');
      d.innerHTML = '<b>Drawing an area</b><span id="drawHint">' + (narrow ? 'Tap' : 'Click') + ' the map to add corners.</span><span class="drawbtns"><button type="button" id="drawDone">Finish</button><button type="button" id="drawUndo">Undo</button><button type="button" id="drawCancel">Cancel</button></span>';
      L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d);
      return d;
    };
    bar.addTo(map);
    R.lockMap(true); map.doubleClickZoom.disable(); map.getContainer().classList.add('drawing');
    var mc = map.getContainer(), rr = mc.getBoundingClientRect(), moved = rr.top < 0 || rr.bottom > window.innerHeight + 2;   // phones: bring the map into view
    if (moved) mc.scrollIntoView({ behavior: 'smooth', block: 'start' });
    function redraw() {
      line.setLatLngs(pts.length > 2 ? pts.concat([pts[0]]) : pts);
      marks.clearLayers();
      pts.forEach(function (p, i) { marks.addLayer(L.circleMarker(p, { radius: i ? 4 : 7, color: COL, weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false })); });
      var h = $('drawHint'); if (h) h.textContent = pts.length < 3 ? (narrow ? 'Tap' : 'Click') + ' the map to add corners (' + pts.length + ' so far).' : pts.length + ' corners. ' + (narrow ? 'Tap the first corner or Finish to close.' : 'Click the first corner, double-click or press Finish to close.');
    }
    function px(a, b) { return map.latLngToContainerPoint(a).distanceTo(map.latLngToContainerPoint(b)); }
    function click(e) {
      if (pts.length >= 3 && px(e.latlng, pts[0]) < 12) return finish();
      if (pts.length && px(e.latlng, pts[pts.length - 1]) < 5) return;
      pts.push(e.latlng); redraw();
    }
    function move(e) { guide.setLatLngs(pts.length ? [pts[pts.length - 1], e.latlng] : []); }
    function key(e) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target || {}).tagName)) return;
      if (e.key === 'Escape') stop(); else if (e.key === 'Enter') finish(); else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); pts.pop(); redraw(); }
    }
    var stopped = false;
    function stop(back) {
      if (stopped) return; stopped = true;
      if (moved) { var t = $(back || 'areaPanel'); if (t && !t.hidden) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      map.off('click', click); map.off('mousemove', move); map.off('dblclick', finish); document.removeEventListener('keydown', key);
      map.removeLayer(g); bar.remove(); map.getContainer().classList.remove('drawing');
      setTimeout(function () { R.lockMap(false); map.doubleClickZoom.enable(); }, 300);   // let a closing double-click pass
      drawing = null;
    }
    function finish() {
      if (pts.length < 3) { var h = $('drawHint'); if (h) h.textContent = 'Add at least three corners first.'; return; }
      var ring = pts.map(function (p) { return [+p.lng.toFixed(6), +p.lat.toFixed(6)]; });
      onDone({ type: 'Polygon', coordinates: [closeRing(ring)] });
      stop('catchOut');
    }
    map.on('click', click); map.on('mousemove', move); map.on('dblclick', finish); document.addEventListener('keydown', key);
    $('drawDone').onclick = finish; $('drawUndo').onclick = function () { pts.pop(); redraw(); }; $('drawCancel').onclick = function () { stop(); say && say('Drawing cancelled.'); };
    drawing = { stop: stop };
    redraw();
  }

  // ---------- upload ----------
  function fromFile(file) {
    return file.text().then(function (txt) {
      var js = JSON.parse(txt), polys = [], name = null;
      (function walk(o) {
        if (!o) return;
        if (o.type === 'FeatureCollection') o.features.forEach(walk);
        else if (o.type === 'Feature') { if (!name && o.properties) name = o.properties.name || o.properties.Name || o.properties.NAME || null; walk(o.geometry); }
        else if (o.type === 'GeometryCollection') o.geometries.forEach(walk);
        else if (o.type === 'Polygon') polys.push(o.coordinates);
        else if (o.type === 'MultiPolygon') o.coordinates.forEach(function (p) { polys.push(p); });
      })(js);
      if (!polys.length) throw new Error('no polygons in this file');
      return make({ type: 'MultiPolygon', coordinates: polys }, { name: name || file.name.replace(/\.(geo)?json$/i, ''), source: 'file', file: file.name });
    });
  }

  // ---------- panel ----------
  function itemHTML(o, k) {
    return '<button type="button" class="areaitem" data-k="' + k + '"><b>' + esc(o.name) + '</b><span>' + esc(o.kind) + (o.where ? ' · ' + esc(o.where) : '') + (o.km2 > 0 ? ' · ' + fmtA(o.km2) : '') + (o.within === false ? ' · nearby' : '') + '</span></button>';
  }
  function panel(el, P, pick) {
    el.innerHTML = '<div class="areabox"><p>Summarise land cover and water quality for an area of your own instead of the catchment, for example a park, a reserve or a farm.</p>' +
      '<h4>Named areas at or near this point</h4><div class="arealist" id="areaNear"><p class="loadline">Looking for parks, reserves and other named areas in OpenStreetMap…</p></div>' +
      '<h4>Find a named area</h4><form id="areaSearch" class="areaform"><input type="search" id="areaQ" placeholder="e.g. Te Muri Regional Park" aria-label="Area name"><button class="btn ghost" type="submit">Search</button></form><div class="arealist" id="areaRes"></div>' +
      '<h4>Your own boundary</h4><p class="areaform"><button class="btn ghost" type="button" id="areaDraw">Draw an area on the map</button><label class="btn ghost filebtn">Upload a GeoJSON polygon<input type="file" id="areaFile" accept=".geojson,.json,application/geo+json,application/json"></label></p>' +
      '<p class="loadline" id="areaStatus" hidden></p>' +
      '<p class="note">Named areas and their boundaries come from OpenStreetMap (© OpenStreetMap contributors, ODbL) through Overpass and Nominatim. GeoJSON can be in longitude and latitude or NZTM2000.</p></div>';
    var say = function (t) { var s = $('areaStatus'); if (s) { s.hidden = !t; s.textContent = t || ''; } };
    var go = function (p) { say('Loading the boundary…'); p.then(function (A) { say(''); pick(A); }, function (e) { say('That area could not be used: ' + (e && e.message || e) + '.'); }); };
    var near = [], found = [];
    nearby(P.lat, P.lon).then(function (list) {
      near = list; var d = $('areaNear'); if (!d) return;
      d.innerHTML = (list.length ? list.map(itemHTML).join('') : '<p class="muted">No named parks, reserves or similar areas in OpenStreetMap within 1.5 km. Try a search or draw one.</p>') +
        (list.via ? '<p class="muted">OpenStreetMap’s Overpass service did not answer, so this list is from a simpler Nominatim search and may miss large areas.</p>' : '');
      [].forEach.call(d.querySelectorAll('.areaitem'), function (b) { b.onclick = function () { var o = near[+b.dataset.k]; go(lookup(o.osm, { kind: o.kind })); }; });
    }, function (e) { var d = $('areaNear'); if (d) d.innerHTML = '<p class="muted">The OpenStreetMap area service did not answer (' + esc(e.message) + '). Search by name or draw the area instead.</p>'; });
    $('areaSearch').onsubmit = function (ev) {
      ev.preventDefault(); var q = $('areaQ').value.trim(), d = $('areaRes'); if (!q) return;
      d.innerHTML = '<p class="loadline">Searching…</p>';
      search(q).then(function (list) {
        found = list;
        d.innerHTML = list.length ? list.map(itemHTML).join('') : '<p class="muted">No areas with a mapped boundary match “' + esc(q) + '”.</p>';
        [].forEach.call(d.querySelectorAll('.areaitem'), function (b) { b.onclick = function () { var o = found[+b.dataset.k]; go(Promise.resolve().then(function () { return make(o.geojson, { name: o.name, kind: o.kind, source: 'osm', osm: o.osm }); })); }; });
      }, function () { d.innerHTML = '<p class="muted">The OpenStreetMap search service did not answer. Try again in a moment, or draw the area instead.</p>'; });
    };
    $('areaDraw').onclick = function () { say('Click the map to add corners; click the first corner, double-click or press Finish to close the area.'); startDraw(function (g) { go(Promise.resolve().then(function () { return make(g, { name: 'Drawn area', source: 'drawn' }); })); }, say); };
    $('areaFile').onchange = function () { var f = this.files && this.files[0]; if (f) go(fromFile(f)); this.value = ''; };
  }

  window.NZArea = { panel: panel, make: make, spans: spans, inside: inside, fromHash: fromHash, lookup: lookup, cancelDraw: cancelDraw, encode: encode, decode: decode, COL: COL };
})();
