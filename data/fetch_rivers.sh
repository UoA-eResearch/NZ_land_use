#!/bin/sh
# Download LINZ Topo50 river centrelines (layer 50327) and river polygons (50328) in NZTM2000,
# CC BY 4.0, for stream burning in data/flow.py.   LINZ_KEY=... sh data/fetch_rivers.sh [outdir]
set -e
OUT=${1:-cache/rivers}
: "${LINZ_KEY:?set LINZ_KEY}"
mkdir -p "$OUT"
seq 0 50000 ${TOTAL:-711574} | xargs -P 4 -I{} sh -c '
  f="'"$OUT"'/c_$(printf %07d {}).json"; [ -s "$f" ] && exit 0
  for try in 1 2 3 4; do
    curl -sS -f -o "$f.part" "https://data.linz.govt.nz/services;key='"$LINZ_KEY"'/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=layer-50327&srsName=EPSG:2193&outputFormat=json&sortBy=t50_fid&count=50000&startIndex={}" && mv "$f.part" "$f" && exit 0
    sleep $((try * 3))
  done; echo "failed page {}" >&2; exit 1'
[ -s "$OUT/polys.json" ] || curl -sS -f -o "$OUT/polys.json" "https://data.linz.govt.nz/services;key=$LINZ_KEY/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=layer-50328&srsName=EPSG:2193&outputFormat=json"
ls "$OUT"
