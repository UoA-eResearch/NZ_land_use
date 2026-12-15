"""Annual medians and trends from the NIWA / ESNZ National River Water Quality Network (NRWQN), 1989-2025.

Usage: python3 data/report_nrwqn.py NRWQN_xxx.xlsx report/data

Input: the "National River Water Chemistry Data" workbook from the ESNZ DataHub (CC BY; ordered free of charge).
Only derived summaries are written, not the monthly results:
  report/data/nrwqn.json
    sites:  [[id, name, status, lat, lon, first year, last year, samples], ...]
    meas:   {code: [name, units]}
    annual: {code: {site index: [[year, median, samples], ...]}}
    trends: {"2011-2020" | "2015-2024": {code: {site index: [score, % change per year, median, n]}}}
Values reported below a detection limit ("<x") count as x/2. Trends are seasonal Mann-Kendall tests (monthly
seasons) with seasonal Sen slopes as a percentage of the window median, classified like the MfE / Stats NZ
indicators: probability of the stated direction above 90% "very likely", above 66% "likely", else indeterminate.
score: +2 very likely improving ... -2 very likely worsening (improving = falling, except clarity, which rises).
"""
import collections, datetime, json, math, os, sys
import numpy as np
import openpyxl

SRC, OUT = sys.argv[1], sys.argv[2]
MEAS = {  # code: (column, name, units, factor to output units, higher is better)
    'NNN': ('NO3+NO2 as N.NRWQN', 'Nitrate-nitrite nitrogen', 'g/m3', 0.001, False),
    'NH4N': ('NH4-N (Dis).NRWQN', 'Ammoniacal nitrogen', 'g/m3', 0.001, False),
    'TN': ('N (Tot).NRWQN', 'Total nitrogen', 'g/m3', 0.001, False),
    'DRP': ('DRP-P.NRWQN', 'Dissolved reactive phosphorus', 'g/m3', 0.001, False),
    'TP': ('P (Tot).NRWQN', 'Total phosphorus', 'g/m3', 0.001, False),
    'ECOLI': ('E Coli.NRWQN', 'E. coli', 'MPN/100ml', 1, False),
    'CLAR': ('Visual Water Clarity.Black Disc.NRWQN', 'Visual clarity', 'm', 1, True),
    'TEMP': ('Water Temp.NRWQN', 'Water temperature', 'degC', 1, None),
    'FLOW': ('Discharge Value.NRWQN', 'Discharge at sampling', 'm3/s', 1, None),
}
WINDOWS = {'2011-2020': (2011, 2020), '2015-2024': (2015, 2024)}

wb = openpyxl.load_workbook(SRC, read_only=True)
rows = list(wb['Results'].iter_rows(values_only=True))
hdr, data = rows[0], rows[2:]
col = {h: i for i, h in enumerate(hdr)}
locs = [r for r in list(wb['Locations'].iter_rows(values_only=True))[1:] if r and r[0]]


def val(v):
    if v is None or v == '':
        return None
    if isinstance(v, str):
        s = v.strip()
        if s.startswith('<'):
            try: return float(s[1:]) / 2
            except ValueError: return None
        if s.startswith('>'):
            try: return float(s[1:])
            except ValueError: return None
        try: return float(s)
        except ValueError: return None
    return float(v)


obs = collections.defaultdict(lambda: collections.defaultdict(list))   # site -> code -> [(date, value)]
for r in data:
    s, d = r[0], r[1]
    if not s or not isinstance(d, datetime.datetime):
        continue
    for k, (c, _, _, f, _) in MEAS.items():
        v = val(r[col[c]])
        if v is not None:
            obs[s][k].append((d, v * f))

sites, sidx = [], {}
for L in locs:
    sid = L[0]
    dates = [d for k in obs[sid] for d, _ in obs[sid][k]]
    if not dates:
        continue
    sidx[sid] = len(sites)
    sites.append([sid, L[1].replace(' (NRWQN)', ''), L[2], round(float(L[3]), 5), round(float(L[4]), 5), min(dates).year, max(dates).year,
                  len({d for d in dates})])


def norm_cdf(z): return 0.5 * (1 + math.erf(z / math.sqrt(2)))


def seasonal_kendall(pts, y0, y1):
    """pts: [(date, value)]; monthly seasons, one value per month (median). Returns (S, var, slope, median, n)."""
    by = collections.defaultdict(list)
    for d, v in pts:
        if y0 <= d.year <= y1: by[(d.month, d.year)].append(v)
    if not by: return None
    S = var = 0.0; slopes = []; vals = []
    for m in range(1, 13):
        series = sorted((y, float(np.median(v))) for (mm, y), v in by.items() if mm == m)
        n = len(series); vals += [v for _, v in series]
        if n < 2: continue
        x = [v for _, v in series]; t = [y for y, _ in series]
        for i in range(n):
            for j in range(i + 1, n):
                S += np.sign(x[j] - x[i]); slopes.append((x[j] - x[i]) / (t[j] - t[i]))
        ties = collections.Counter(x).values()
        var += (n * (n - 1) * (2 * n + 5) - sum(c * (c - 1) * (2 * c + 5) for c in ties)) / 18
    if var <= 0 or not slopes: return None
    return S, var, float(np.median(slopes)), float(np.median(vals)), len(vals)


trends = {w: collections.defaultdict(dict) for w in WINDOWS}
for w, (y0, y1) in WINDOWS.items():
    for sid, si in sidx.items():
        for k, (_, _, _, _, up_good) in MEAS.items():
            if up_good is None: continue
            pts = obs[sid].get(k, [])
            yrs = {d.year for d, _ in pts if y0 <= d.year <= y1}
            if len(yrs) < 8: continue
            r = seasonal_kendall(pts, y0, y1)
            if not r or r[4] < 0.6 * 12 * (y1 - y0 + 1): continue
            S, var, slope, med, n = r
            z = (S - np.sign(S)) / math.sqrt(var)
            p_dir = norm_cdf(abs(z))                 # probability of the observed direction
            pct = 100 * slope / med if med else 0.0
            if S == 0 or p_dir < 0.66:
                score = 0
            else:
                improving = (S > 0) == bool(up_good)
                score = (2 if p_dir >= 0.9 else 1) * (1 if improving else -1)
            trends[w][k][str(si)] = [score, round(pct, 2), round(med, 5), n]

annual = collections.defaultdict(dict)
for sid, si in sidx.items():
    for k in MEAS:
        by = collections.defaultdict(list)
        for d, v in obs[sid].get(k, []): by[d.year].append(v)
        if by:
            annual[k][str(si)] = [[y, round(float(np.median(v)), 5), len(v)] for y, v in sorted(by.items())]

out = {'sites': sites, 'meas': {k: [v[1], v[2]] for k, v in MEAS.items()}, 'annual': annual, 'trends': trends,
       'source': 'National River Water Quality Network (NRWQN), NIWA / Earth Sciences New Zealand, via the ESNZ DataHub, CC BY; annual medians and trends derived for this project'}
fn = os.path.join(OUT, 'nrwqn.json')
json.dump(out, open(fn, 'w'), separators=(',', ':'))
print(len(sites), 'sites;', {w: {k: len(v) for k, v in trends[w].items()} for w in trends}, os.path.getsize(fn) // 1000, 'kB')
