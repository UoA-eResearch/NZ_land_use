"""Flow directions and flow accumulation at 100 m (NZTM2000) for catchment delineation in the report.

Usage: python3 data/flow.py hgt_dir rivers_dir report/data

hgt_dir:    NZDEM-HGT-30 tiles (data/fetch_hgt.sh; LINZ contours, CC BY 4.0)
rivers_dir: LINZ Topo50 river centrelines and polygons (data/fetch_rivers.sh; CC BY 4.0)
report/data must already hold the LCDB tiles (data/report_lcdb.py): they give the land mask
(LCDB 2023 class other than "not land" or estuarine open water).

Steps, per main island (cells are assigned to the North or South Island by a line through Cook Strait):
  mean elevation at 100 m -> Topo50 rivers burnt 15 m into the surface -> priority-flood from the coast
  (Barnes et al. 2014): cells are visited in order of (filled) elevation and each takes as its receiver the
  neighbour it was reached from, so every land cell drains to the sea with no flats or sinks -> flow
  accumulation in reverse visiting order.
Writes report/data/flow/{tx}_{ty}.bin: 256 x 256 tiles (25.6 km), same origin as the LCDB tiles
(E 1,000,000 / N 6,250,000), = zlib( u8[65536] direction | u8[65536] accumulation ):
  direction 0 none (sea, sink), 1 N, 2 NE, 3 E, 4 SE, 5 S, 6 SW, 7 W, 8 NW;
  accumulation a = round(12 * log2(upstream cells incl. itself)), so area = 0.01 km2 * 2^(a/12).
"""
import glob, json, os, sys, time, zipfile, zlib
import numpy as np
from affine import Affine
from rasterio import features
from rasterio.crs import CRS
from rasterio.warp import reproject, Resampling
from shapely.geometry import shape, Polygon, box
import heapq
import numba

HGT, RIV, DATA = sys.argv[1], sys.argv[2], sys.argv[3]
RES, TS = 100, 256
E0, N1 = 1_000_000, 6_250_000
TILE = RES * TS
# direction codes 1..8 = N, NE, E, SE, S, SW, W, NW as (dx, dy) with y down
DX = np.array([0, 0, 1, 1, 1, 0, -1, -1, -1]); DY = np.array([0, -1, -1, 0, 1, 1, 1, 0, -1])


@numba.njit(cache=True)
def priority_flood(dem, land):
    H, W = dem.shape
    code = np.zeros((H, W), np.uint8)
    closed = np.zeros((H, W), np.bool_)
    order = np.empty(H * W, np.int64); no = 0
    pit = np.empty(H * W, np.int64); ph = 0; pt = 0
    heap = [(np.float32(0.0), np.int64(0))]; heap.pop()
    dx = np.array([0, 0, 1, 1, 1, 0, -1, -1, -1]); dy = np.array([0, -1, -1, 0, 1, 1, 1, 0, -1])
    for y in range(H):                      # seeds: land cells touching sea or the grid edge drain out of it
        for x in range(W):
            if not land[y, x]:
                continue
            for k in range(1, 9):
                nx = x + dx[k]; ny = y + dy[k]
                if nx < 0 or ny < 0 or nx >= W or ny >= H or not land[ny, nx]:
                    code[y, x] = k; closed[y, x] = True
                    heapq.heappush(heap, (dem[y, x], np.int64(y * W + x)))
                    break
    while len(heap) > 0 or ph < pt:
        if ph < pt:
            c = pit[ph]; ph += 1
        else:
            c = heapq.heappop(heap)[1]
        order[no] = c; no += 1
        cy = c // W; cx = c % W; ce = dem[cy, cx]
        for k in range(1, 9):
            nx = cx + dx[k]; ny = cy + dy[k]
            if nx < 0 or ny < 0 or nx >= W or ny >= H or closed[ny, nx] or not land[ny, nx]:
                continue
            closed[ny, nx] = True
            code[ny, nx] = ((k + 3) % 8) + 1          # the neighbour points back at c
            if dem[ny, nx] <= ce:
                dem[ny, nx] = ce; pit[pt] = ny * W + nx; pt += 1
            else:
                heapq.heappush(heap, (dem[ny, nx], np.int64(ny * W + nx)))
    acc = np.ones((H, W), np.float64)
    for i in range(no - 1, -1, -1):                   # donors before receivers
        c = order[i]; cy = c // W; cx = c % W; k = code[cy, cx]
        ny = cy + dy[k]; nx = cx + dx[k]
        if 0 <= nx < W and 0 <= ny < H and land[ny, nx]:
            acc[ny, nx] += acc[cy, cx]
    return code, acc
t0 = time.time()
log = lambda *a: print(f'[{time.time() - t0:6.0f}s]', *a, flush=True)

# ---- national land mask at 100 m from the LCDB 25 m tiles ----
W, H = (2_120_000 - E0) // RES, (N1 - 4_700_000) // RES
land = np.zeros((H, W), bool)
hist = json.load(open(os.path.join(DATA, 'lcdb_hist.json')))
c2023 = np.array([0] + [h[5] for h in hist], np.uint8)
for fn in glob.glob(os.path.join(DATA, 'lcdb', '*.bin')):
    tx, ty = map(int, os.path.basename(fn)[:-4].split('_'))
    b = zlib.decompress(open(fn, 'rb').read()); n = int.from_bytes(b[:2], 'little')
    pal = np.frombuffer(b[2:2 + 2 * n], '<u2')
    idx = np.frombuffer(b[2 + 2 * n:], np.uint8 if n <= 255 else '<u2').reshape(256, 256)
    cls = c2023[pal[idx]]
    m = ((cls != 0) & (cls != 22)).reshape(64, 4, 64, 4).mean(axis=(1, 3)) >= 0.5
    x0, y0 = tx * 64, ty * 64                     # 25 m tile = 6.4 km = 64 cells of 100 m
    if y0 + 64 <= H and x0 + 64 <= W:
        land[y0:y0 + 64, x0:x0 + 64] |= m
log('land mask', land.sum(), 'cells')

# North Island = land north-east of a line through Cook Strait
cut = Polygon([(1_560_000, 5_560_000), (1_700_000, 5_500_000), (1_740_000, 5_440_000), (1_760_000, 5_380_000),
               (2_300_000, 5_380_000), (2_300_000, 6_400_000), (1_560_000, 6_400_000)])
ni = features.rasterize([(cut, 1)], out_shape=(H, W), transform=Affine(RES, 0, E0, 0, -RES, N1), dtype=np.uint8).astype(bool)

# river lines and polygons for burning
rivers = []
for fn in sorted(glob.glob(os.path.join(RIV, 'c_*.json'))) + [os.path.join(RIV, 'polys.json')]:
    for f in json.load(open(fn))['features']:
        if f['geometry']:
            rivers.append(shape(f['geometry']))
log(len(rivers), 'river features')

out_dir = os.path.join(DATA, 'flow'); os.makedirs(out_dir, exist_ok=True)
DIRS = np.zeros((H, W), np.uint8); ACC = np.zeros((H, W), np.uint8)
hgts = sorted(glob.glob(os.path.join(HGT, '*.zip')))
for name, sel in (('north', land & ni), ('south', land & ~ni)):
    ys, xs = np.nonzero(sel)
    r0, r1, c0, c1 = max(0, ys.min() - 2), min(H, ys.max() + 3), max(0, xs.min() - 2), min(W, xs.max() + 3)
    h, w = r1 - r0, c1 - c0
    aff = Affine(RES, 0, E0 + c0 * RES, 0, -RES, N1 - r0 * RES)
    mask = sel[r0:r1, c0:c1]
    log(name, f'{w}x{h} grid, {mask.sum()} land cells')
    dem = np.full((h, w), np.nan, np.float32)
    for fn in hgts:
        tmp = np.full((h, w), np.nan, np.float32)
        nm = os.path.basename(fn)[:-4]
        with zipfile.ZipFile(fn) as z:
            a = np.frombuffer(z.read(z.namelist()[0]), '>i2').reshape(3601, 3601).astype(np.float32)
        a[a < -1000] = np.nan
        la, lo = int(nm[1:3]), int(nm[4:7])
        src_aff = Affine(1 / 3600, 0, lo - 0.5 / 3600, 0, -1 / 3600, -la + 1 + 0.5 / 3600)
        reproject(a, tmp, src_transform=src_aff, src_crs=CRS.from_epsg(4326), dst_transform=aff, dst_crs=CRS.from_epsg(2193),
                  src_nodata=np.nan, dst_nodata=np.nan, resampling=Resampling.average)
        ok = np.isfinite(tmp); dem[ok] = tmp[ok]
    dem[~mask] = np.nan
    gap = mask & ~np.isfinite(dem)
    dem[gap] = 1.0                                   # land cells the DEM misses (tiny islets): low but land
    log(name, 'DEM done; gaps filled:', gap.sum())
    win = box(aff.c, aff.f - h * RES, aff.c + w * RES, aff.f)
    burn = features.rasterize(((g, 1) for g in rivers if g.intersects(win)), out_shape=(h, w), transform=aff, all_touched=True, dtype=np.uint8).astype(bool)
    dem[burn & mask] -= 15.0
    log(name, 'burnt', (burn & mask).sum(), 'river cells')
    code, a = priority_flood(dem.astype(np.float32), mask)
    log(name, 'priority-flood done')
    code[~mask] = 0
    a[~mask] = 0
    aq = np.where(a >= 1, np.clip(np.round(12 * np.log2(np.maximum(a, 1))), 0, 255), 0).astype(np.uint8)
    DIRS[r0:r1, c0:c1][mask] = code[mask]; ACC[r0:r1, c0:c1][mask] = aq[mask]
    log(name, 'flow done; max upstream area', round(a.max() * 0.01), 'km2')
    del dem, a, code, aq, tmp

n = size = 0
for ty in range(H // TS + 1):
    for tx in range(W // TS + 1):
        d = DIRS[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS]; a = ACC[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS]
        if not d.any():
            continue
        dd = np.zeros((TS, TS), np.uint8); aa = np.zeros((TS, TS), np.uint8)
        dd[:d.shape[0], :d.shape[1]] = d; aa[:a.shape[0], :a.shape[1]] = a
        blob = zlib.compress(dd.tobytes() + aa.tobytes(), 9)
        open(os.path.join(out_dir, f'{tx}_{ty}.bin'), 'wb').write(blob); n += 1; size += len(blob)
log(f'{n} flow tiles, {size / 1e6:.1f} MB')
