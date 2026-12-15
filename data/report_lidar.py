"""Index of the LINZ national elevation mosaics for LiDAR catchment tracing in the report.

The report (report/lidar.js) reads the national 1 m LiDAR DEM, and the 8 m
contour-interpolated DEM where there is no LiDAR, straight from the public
nz-elevation bucket as cloud-optimised GeoTIFFs, one file per Topo50 sheet.
This lists which sheets exist so the browser only requests files that are there.

    python data/report_lidar.py   ->  report/data/lidar_sheets.json
"""
import json
import os
import urllib.request

BASE = 'https://nz-elevation.s3.ap-southeast-2.amazonaws.com/new-zealand/'
COLL = {
    'dem1': 'new-zealand/dem_1m/2193/collection.json',
    'dem8': 'new-zealand-contour/dem_8m/2193/collection.json',
}
OUT = os.path.join(os.path.dirname(__file__), '..', 'report', 'data', 'lidar_sheets.json')


def main():
    out = {}
    for key, path in COLL.items():
        with urllib.request.urlopen(BASE + path, timeout=60) as r:
            c = json.load(r)
        names = sorted(l['href'].split('/')[-1].replace('.json', '') for l in c['links'] if l.get('rel') == 'item')
        out[key] = names
        out[key + '_title'] = c.get('title')
        out[key + '_updated'] = c.get('updated')
        print(key, c.get('title'), len(names), 'sheets')
    out['base'] = BASE
    with open(OUT, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    print('wrote', os.path.relpath(OUT), os.path.getsize(OUT), 'bytes')


if __name__ == '__main__':
    main()
