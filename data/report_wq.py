"""Compact river water-quality state and trends (monitored sites) for the report.

Usage: python3 data/report_wq.py mfe_dir report/data

mfe_dir: tables from data/fetch_wq.sh (Ministry for the Environment & Stats NZ, CC BY 4.0; data from
regional councils and NIWA; analyses by Whitehead et al. 2021 for MfE).
Writes report/data/wq.json:
  sites:  [[site id, lat, lon, REC2 nzsegment], ...]
  meas:   {code: [name, units]}
  t10 / t20 / t30: {code: [[site, score, % change per year, median], ...]} for 2011-2020, 2001-2020, 1991-2020
          score: +2 very likely improving, +1 likely improving, 0 indeterminate, -1 likely worsening, -2 very likely worsening
  roll:   {code: {site: [[end year, score, % change per year], ...]}} rolling 10-year trends ending 2001-2020
  state:  {code: [[site, median 2016-2020, NOF band or ""], ...]}
"""
import json, os, sys

SRC, OUT = sys.argv[1], sys.argv[2]
TRENDS = ['109659', '109655', '109662', '109660', '109669']
STATES = ['109656', '109653', '109661', '109665', '109666']
SCORE = {'Very likely improving': 2, 'Likely improving': 1, 'Indeterminate': 0, 'Likely worsening': -1, 'Very likely worsening': -2}
KEEP = ['NNN', 'NH4N', 'TN', 'DRP', 'TP', 'ECOLI', 'CLAR', 'TURB', 'MCI']

def rows(t):
    return [f['properties'] for f in json.load(open(os.path.join(SRC, t + '.json')))['features']]

def num(v):
    try:
        x = float(v)
        return None if x != x else x
    except (TypeError, ValueError):
        return None

sites, sidx, meas = [], {}, {}
def site(p):
    k = p['s_id']
    if k not in sidx:
        lat, lon = num(p['lat']), num(p['long'])
        if lat is None or lon is None:
            return None
        sidx[k] = len(sites); sites.append([k, round(lat, 5), round(lon, 5), int(p['nzsegment']) if (p.get('nzsegment') or 'NA') != 'NA' else 0])
    return sidx[k]

t10, t20, t30, roll, state = {}, {}, {}, {}, {}
for t in TRENDS:
    for p in rows(t):
        m = p['measure_ab']
        if m not in KEEP or p.get('trend_confidence') not in SCORE:
            continue
        s = site(p)
        if s is None:
            continue
        meas[m] = [p['measure'], p['units']]
        sc, pct, med = SCORE[p['trend_confidence']], num(p['percent_annual_change']), num(p['median'])
        pct = None if pct is None else round(pct, 2)
        rec = [s, sc, pct, None if med is None else round(med, 5)]
        per = p['period']
        if per == '2011-2020': t10.setdefault(m, []).append(rec)
        elif per == '2001-2020': t20.setdefault(m, []).append(rec)
        elif per == '1991-2020': t30.setdefault(m, []).append(rec)
        if per in ('NA', '2011-2020'):
            yr = int(p['end_year'])
            if per == 'NA' or yr == 2020:
                roll.setdefault(m, {}).setdefault(str(s), []).append([yr, sc, pct])
for m in roll:
    for s in roll[m]:
        roll[m][s] = sorted({r[0]: r for r in roll[m][s]}.values())
for t in STATES:
    for p in rows(t):
        m = p['measure_ab']
        if m not in KEEP or p.get('measurement') != 'Median':
            continue
        s = site(p)
        if s is None:
            continue
        v = num(p['value'])
        if v is None:
            continue
        meas.setdefault(m, [p['measure'], p['units']])
        band = p.get('nof_band') if p.get('nof_band') not in (None, 'NA') else ''
        state.setdefault(m, []).append([s, round(v, 5), band])
out = {'sites': sites, 'meas': meas, 't10': t10, 't20': t20, 't30': t30, 'roll': roll, 'state': state,
       'source': 'Ministry for the Environment & Stats NZ river water quality state (2016-2020) and trends (1991-2020); data from regional councils and NIWA; CC BY 4.0'}
fn = os.path.join(OUT, 'wq.json')
json.dump(out, open(fn, 'w'), separators=(',', ':'))
print(len(sites), 'sites;', {m: len(v) for m, v in t10.items()}, '10-year trends;', os.path.getsize(fn) // 1000, 'kB')
