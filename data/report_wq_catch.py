"""Upstream catchment and land-cover change for every water-quality monitoring site with trends.

Usage: python3 data/report_wq_catch.py report/data

Needs report/data/flow (data/flow.py), report/data/lcdb + lcdb_hist.json (data/report_lcdb.py) and
report/data/wq.json (data/report_wq.py). Uses the same rules as report/catchment.js: snap to the
strongest stream within 200 m, trace all cells that drain to it, sample LCDB at four points per 100 m cell.
Writes report/data/wq_catch.json: {"cols": [...], "rows": [[...], ...]} with one row per site, and the same for the
NIWA NRWQN sites in report/data/nrwqn_catch.json when report/data/nrwqn.json exists (data/report_nrwqn.py).
"""
import glob, json, os, sys, time, zlib
import numpy as np
import numba
from pyproj import Transformer

DATA = sys.argv[1]
E0, N1, FR, TS = 1_000_000, 6_250_000, 100, 256
W, H = (2_120_000 - E0) // FR, (N1 - 4_700_000) // FR
t0 = time.time(); log = lambda *a: print(f'[{time.time() - t0:5.0f}s]', *a, flush=True)

D = np.zeros((H, W), np.uint8); A = np.zeros((H, W), np.uint8)
for fn in glob.glob(os.path.join(DATA, 'flow', '*.bin')):
    tx, ty = map(int, os.path.basename(fn)[:-4].split('_'))
    b = zlib.decompress(open(fn, 'rb').read())
    d = np.frombuffer(b[:65536], np.uint8).reshape(TS, TS); a = np.frombuffer(b[65536:], np.uint8).reshape(TS, TS)
    h, w = min(TS, H - ty * TS), min(TS, W - tx * TS)
    D[ty * TS:ty * TS + h, tx * TS:tx * TS + w] = d[:h, :w]; A[ty * TS:ty * TS + h, tx * TS:tx * TS + w] = a[:h, :w]
log('flow loaded')

hist = json.load(open(os.path.join(DATA, 'lcdb_hist.json')))
GROUPS = [('native', [69]), ('regen', [50, 52, 54, 55, 58, 70]), ('exotic', [71]), ('harv', [64]), ('exshrub', [51, 56, 68]),
          ('pasture', [40, 41]), ('crop', [30, 33]), ('natgrass', [43, 44, 15, 14, 16, 10, 12]), ('wet', [45, 46, 47]),
          ('urban', [1, 2, 5, 6]), ('water', [20, 21, 22]), ('none', [0])]
G = len(GROUPS); GI = {g: i for i, (g, _) in enumerate(GROUPS)}
code2g = np.full(256, G - 1, np.uint8)
for i, (_, cs) in enumerate(GROUPS):
    for c in cs: code2g[c] = i
EPI = [0, 3, 4, 5]                                     # LCDB epochs 1996, 2012, 2018, 2023
hg = np.zeros((len(hist) + 1, 4), np.uint8); hg[0] = G - 1
for k, h in enumerate(hist):
    hg[k + 1] = [code2g[h[e]] for e in EPI]
# group index per epoch at four sample points per 100 m cell
SG = np.full((4, 4, H, W), G - 1, np.uint8)            # [sample, epoch, row, col]
for fn in glob.glob(os.path.join(DATA, 'lcdb', '*.bin')):
    tx, ty = map(int, os.path.basename(fn)[:-4].split('_'))
    b = zlib.decompress(open(fn, 'rb').read()); n = int.from_bytes(b[:2], 'little')
    pal = np.frombuffer(b[2:2 + 2 * n], '<u2'); idx = np.frombuffer(b[2 + 2 * n:], np.uint8 if n <= 255 else '<u2').reshape(256, 256)
    hid = pal[idx]
    r0, c0 = ty * 64, tx * 64
    if r0 + 64 > H or c0 + 64 > W: continue
    for s, (ox, oy) in enumerate(((1, 1), (3, 1), (1, 3), (3, 3))):
        SG[s, :, r0:r0 + 64, c0:c0 + 64] = hg[hid[oy::4, ox::4]].transpose(2, 0, 1)
log('LCDB sampled')

DX = np.array([0, 0, 1, 1, 1, 0, -1, -1, -1]); DY = np.array([0, -1, -1, 0, 1, 1, 1, 0, -1])


@numba.njit(cache=True)
def upstream(D, c0, r0, mark, stamp, qc, qr):
    H, W = D.shape
    n = 1
    qc[0] = c0; qr[0] = r0; mark[r0, c0] = stamp; i = 0
    dx = np.array([0, 0, 1, 1, 1, 0, -1, -1, -1]); dy = np.array([0, -1, -1, 0, 1, 1, 1, 0, -1])
    while i < n:
        c = qc[i]; r = qr[i]; i += 1
        for k in range(1, 9):
            nc = c + dx[k]; nr = r + dy[k]
            if nc < 0 or nr < 0 or nc >= W or nr >= H or mark[nr, nc] == stamp:
                continue
            d = D[nr, nc]
            if d and nc + dx[d] == c and nr + dy[d] == r and n < qc.shape[0]:
                mark[nr, nc] = stamp; qc[n] = nc; qr[n] = nr; n += 1
    return qc[:n], qr[:n]


@numba.njit(cache=True)
def stats(SG, A, qc, qr, G, streamA):
    area = np.zeros((4, G)); rip = np.zeros((4, G)); tr = np.zeros((G, G)); tr18 = np.zeros((G, G))
    for j in range(qc.shape[0]):
        c = qc[j]; r = qr[j]; st = A[r, c] >= streamA
        for s in range(4):
            for e in range(4):
                g = SG[s, e, r, c]; area[e, g] += 0.0025
                if st: rip[e, g] += 0.0025
            tr[SG[s, 1, r, c], SG[s, 3, r, c]] += 0.0025; tr18[SG[s, 1, r, c], SG[s, 2, r, c]] += 0.0025
    return area, rip, tr, tr18


T = Transformer.from_crs(4326, 2193, always_xy=True)
mark = np.zeros((H, W), np.int32)
QC = np.empty(4_000_000, np.int32); QR = np.empty(4_000_000, np.int32)   # largest catchment (Clutha) is ~2.1 M cells
WOODY = [GI[g] for g in ('native', 'regen', 'exotic', 'exshrub')]
cols = ['site', 'area_km2', 'moved_m', 'woody1996', 'woody2012', 'woody2018', 'woody2023', 'native2012', 'native2023', 'regen2012', 'regen2023',
        'exotic2012', 'exotic2023', 'pasture2012', 'pasture2023', 'urban2023', 'planted_12_18', 'planted_12_23', 'nativegain_12_18', 'nativegain_12_23',
        'harvest_12_23', 'cleared_12_23', 'riparian_km2', 'ripwoody2012', 'ripwoody2023', 'outlet_lat', 'outlet_lon']
stamp = 0
TL = Transformer.from_crs(2193, 4326, always_xy=True)


def snap(x, y, rad, square):
    """strongest stream cell within rad cells (a square for the 200 m search, as in report/catchment.js, else a circle)"""
    c0, r0 = int((x - E0) // FR), int((N1 - y) // FR)
    best = None
    for i in range(-rad, rad + 1):
        for j in range(-rad, rad + 1):
            c, r = c0 + i, r0 + j
            if 0 <= c < W and 0 <= r < H and D[r, c] and (square or np.hypot(i, j) <= rad + 0.01):
                sc = A[r, c] - np.hypot(i, j) * 0.5
                if best is None or sc > best[0]: best = (sc, c, r)
    return best


def catch_rows(points, rad=2, square=True, check=None):
    """points: [(key, lat, lon)] -> one row per point (see cols). check(key, km2, rad) may ask for a wider search."""
    global stamp
    rows = []
    for k, (key, lat, lon) in enumerate(points):
        x, y = T.transform(lon, lat)
        best = snap(x, y, rad, square)
        while best is not None and check and check(key, 0.01 * 2 ** (A[best[2], best[1]] / 12), rad):
            rad += 2; best = snap(x, y, rad, False)
        if best is None:
            continue
        _, c, r = best
        stamp += 1
        qc, qr = upstream(D, c, r, mark, stamp, QC, QR)
        qc, qr = qc.copy(), qr.copy()
        area, rip, tr, tr18 = stats(SG, A, qc, qr, G, 68)
        tot = len(qc) * 0.01
        pct = lambda e, gs: round(100 * sum(area[e, g] for g in gs) / tot, 2)
        flow = lambda M, fr, to: round(sum(M[GI[a], GI[b]] for a in fr for b in to), 3)
        srcP = ['pasture', 'crop', 'natgrass', 'exshrub', 'regen', 'harv']; srcN = ['pasture', 'crop', 'natgrass', 'exshrub', 'exotic', 'harv', 'urban']
        ripA = rip[1].sum()
        mx, my = E0 + (c + 0.5) * FR, N1 - (r + 0.5) * FR
        olon, olat = TL.transform(mx, my)
        rows.append([key, round(tot, 2), round(float(np.hypot(mx - x, my - y))), pct(0, WOODY), pct(1, WOODY), pct(2, WOODY), pct(3, WOODY),
                     pct(1, [GI['native']]), pct(3, [GI['native']]), pct(1, [GI['regen']]), pct(3, [GI['regen']]), pct(1, [GI['exotic']]), pct(3, [GI['exotic']]),
                     pct(1, [GI['pasture']]), pct(3, [GI['pasture']]), pct(3, [GI['urban']]),
                     flow(tr18, srcP, ['exotic']), flow(tr, srcP, ['exotic']), flow(tr18, srcN, ['native', 'regen']), flow(tr, srcN, ['native', 'regen']),
                     flow(tr, ['exotic'], ['harv']), flow(tr, ['native', 'regen', 'exotic', 'exshrub', 'harv'], ['pasture', 'crop', 'urban']),
                     round(float(ripA), 3), round(100 * sum(rip[1, g] for g in WOODY) / ripA, 2) if ripA else None, round(100 * sum(rip[3, g] for g in WOODY) / ripA, 2) if ripA else None,
                     round(olat, 6), round(olon, 6)])
        if k % 100 == 0:
            log(k, 'sites')
    return rows


NOTE = 'Catchments from 100 m flow directions (data/flow.py); land cover LCDB v6.0 sampled at 4 points per cell; areas km2, shares percent'
wq = json.load(open(os.path.join(DATA, 'wq.json')))
have = set()
for m in wq['t10']:
    for rec in wq['t10'][m]: have.add(rec[0])
rows = catch_rows([(si, wq['sites'][si][1], wq['sites'][si][2]) for si in sorted(have)])
json.dump({'cols': cols, 'rows': rows, 'note': NOTE}, open(os.path.join(DATA, 'wq_catch.json'), 'w'), separators=(',', ':'))
log(len(rows), 'site catchments;', os.path.getsize(os.path.join(DATA, 'wq_catch.json')) // 1000, 'kB')

# NIWA National River Water Quality Network sites (data/report_nrwqn.py). They sit on larger rivers, so search 300 m;
# where the median discharge at sampling implies more than 300 L/s per km2 (an implausible yield), search further.
fn = os.path.join(DATA, 'nrwqn.json')
if os.path.exists(fn):
    nr = json.load(open(fn))
    qmed = {int(k): float(np.median([a[1] for a in v])) for k, v in nr['annual'].get('FLOW', {}).items()}
    def check(si, km2, rad):
        if rad < 7 and qmed.get(si, 0) * 1000 / km2 > 300:
            log(nr['sites'][si][0], nr['sites'][si][1], f'{km2:.1f} km2 for {qmed[si]:.1f} m3/s: searching {(rad + 2) * FR} m'); return True
        return False
    rows = catch_rows([(si, s[3], s[4]) for si, s in enumerate(nr['sites'])], rad=3, square=False, check=check)
    json.dump({'cols': cols, 'rows': rows, 'note': NOTE}, open(os.path.join(DATA, 'nrwqn_catch.json'), 'w'), separators=(',', ':'))
    log(len(rows), 'NRWQN site catchments')
