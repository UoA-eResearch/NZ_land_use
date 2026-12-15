#!/bin/sh
# Download MfE / Stats NZ river water quality tables (monitored sites; CC BY 4.0) from the MfE Data Service.
# Trends 1991-2020: 109659 nitrogen, 109655 phosphorus, 109662 E. coli, 109660 clarity & turbidity, 109669 MCI.
# State 2016-2020:  109656 nitrogen, 109653 phosphorus, 109661 E. coli, 109665 clarity & turbidity, 109666 MCI.
# Needs an MfE Data Service API key, sent as "Authorization: key <KEY>" (or set MFE_KEY to add it here).
set -e
OUT=${1:-cache/mfe}
mkdir -p "$OUT"
AUTH=${MFE_KEY:+-H "Authorization: key $MFE_KEY"}
for t in 109659 109655 109662 109660 109669 109656 109653 109661 109665 109666; do
  [ -s "$OUT/$t.json" ] && continue
  eval curl -sS -f $AUTH -o "$OUT/$t.json" "'https://data.mfe.govt.nz/services/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=table-$t&outputFormat=json'"
  echo "$t $(wc -c < "$OUT/$t.json")"
done
