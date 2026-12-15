# NZ_land_use

Animated cellular-automaton model of Aotearoa New Zealand land-use change, 1840–2025, on the LINZ-derived DEM and anchored to LCDB land cover from 1996.

**Live page:** https://uoa-eresearch.github.io/NZ_land_use/ (a single self-contained HTML file, `index.html`)

![Modelled land use in 1840, 1900 and 1950, and observed LCDB land cover in 2025](previews/anchored_1840_1900_1950_2025.png)

It is a prototype for a crowdsourced, decade-by-decade historical land-use map of New Zealand.

## Land-use history report for a place

**Live tool:** https://uoa-eresearch.github.io/NZ_land_use/report/

Enter an address or coordinates, or click the map, to get a printable report on what national open datasets record about that spot. It is meant as a starting point for a site history, for example before establishing a community garden or planning soil tests. It is not a site investigation. The report includes:

- **Worth a closer look:** past uses from the Hazardous Activities and Industries List (HAIL, Ministry for the Environment, October 2011) recorded at the point or nearby, quoting the HAIL activity:
  - a surface mine or dump in LCDB (E7, G3, G5)
  - LINZ Topo50 landfills, mines and quarries (G3, E7, H)
  - orchards (A10), cropping, transport land and parkland
  - for built-up land, the Ministry of Health advice to assume lead paint on houses built or repainted before about 1970
  - for farmland, sheep dips (A8)

  The wording is deliberately cautious: a past HAIL use does not mean land is contaminated.
- **Aerial photos through time:** one image per decade (1930s–2020s) of about 400 m around the point. Images are read straight from LINZ's public `nz-imagery` bucket (orthorectified historical surveys and recent regional surveys) by a small built-in COG reader, which fetches only the WebP tiles it needs. The report also lists every Crown Aerial Film Library survey (1936–2008) that photographed the surrounding 1 km square, for follow-up on Retrolens.
- **Land use decade by decade:** the modelled class of the surrounding 1 km cell for 1840–1990 (labelled modelled, low confidence), then the LCDB class at the point for each survey from 1996/97 to 2023/24.
- **Around this point:** LCDB land cover within 250 m in 1996 and 2023, and Topo50 landfills, quarries and mines within 2 km.
- **Next steps:** Retrolens, the council LIM, regional council HAIL registers and MfE guidance.
- **Map:** an optional LCDB overlay for any survey year, plus Topo50 landfills, quarries and mines. There is a "Print or save PDF" button, and a shareable link that holds only the coordinates.

### Catchments, restoration and water quality

The report can also trace the river catchment above any point; clicking a water-quality site on the map does this automatically. For that catchment it shows:

- **Outline and area:** from national 100 m flow directions. If a much larger river runs within 600 m of the point, the report offers to use it instead.
- **LiDAR outline:** for catchments up to about 300 km², one click re-traces the catchment on the LINZ national 1 m LiDAR DEM, read in the browser at 2, 4, 8 or 16 m depending on size (usually 1 to 6 MB). Where there is no LiDAR yet (parts of Fiordland and Stewart Island) it uses the 8 m contour DEM. Flow is routed with a priority-flood, the outlet is the cell within 150 m of the 100 m outlet whose upstream area matches best, and land cover is then summarised from the 25 m LCDB pixels inside the new outline. Adding `,l` to a link (`#lat,lon,c,l`) runs it automatically.
- **Custom areas:** instead of a catchment, the same land-cover, water-quality, NIWA and vegetation-index summary can be run for an area of your own: pick a park, reserve or other named area at or near the point (OpenStreetMap via Overpass), search for one by name (Nominatim, e.g. Te Muri Regional Park), draw a polygon on the map, or upload a GeoJSON polygon (longitude/latitude or NZTM2000). Land cover comes from the 25 m LCDB pixels whose centres fall inside; monitoring sites count when they lie inside, otherwise the report follows the river network from where the area's largest stream leaves it. Links carry the area as `,a=o.R16793896` (an OpenStreetMap relation) or `,a=p.…` (an encoded polygon, up to 1,000 corners). Code in `report/area.js`.
- **Land-cover change:** LCDB cover in 1996, 2012, 2018 and 2023, and how much land since 2012 became plantation forest, native forest or regenerating bush, was harvested or was cleared. It also shows woody cover along streams.
- **Water quality:** state (2016–2020) and trends (2011–2020, 2001–2020) at monitoring sites inside the catchment, or at the nearest site downstream, with rolling 10-year trends.
- **Long-term record:** for NIWA's 77 National River Water Quality Network sites in or downstream of the catchment, annual medians of the monthly samples since 1989 (nitrogen, phosphorus, E. coli, clarity), with the 2012–2023 land-cover change window marked and trends for 2011–2020 and 2015–2024. When the site is downstream, the report says what share of its catchment this one makes up.
- **Satellite vegetation index:** an optional Sentinel-2 summer NDVI series from 2018/19 to 2025/26, sampled across the catchment directly from the Earth Search archive. Clouds and shadows are masked with the scene classification layer, and a map shows where vegetation got greener or less green.
- **Downloads for analysis:** the catchment outline (GeoJSON), land cover and transitions (CSV), water-quality trends (CSV), NIWA annual medians and trends (CSV), NDVI (CSV) and a ready Sentinel-2 STAC query for image classification work.

**Restoration and water quality, nationally:** https://uoa-eresearch.github.io/NZ_land_use/report/restoration.html

This page compares, for all 1,164 monitoring sites with trends, the change in their catchments' woody, plantation, native or streamside cover with their 2011–2020 water-quality trends. It can switch to NIWA's 77 long-term sites with 2015–2024 trends, which line up with the 2012–2023 land-cover change. It offers a scatter plot, Spearman correlation, groups of catchments that gained or lost cover, a map, the largest gains and a CSV of everything. These are associations, not effects of restoration; the page lists the main confounders and caveats.

Privacy: everything runs in the browser on static files. The only outside requests are OpenStreetMap map tiles and, for address search, OpenStreetMap Nominatim. Nothing is stored.

Data built for the report (`report/data/`, about 50 MB):

| Script | Output |
| --- | --- |
| `data/report_lcdb.py` | LCDB v6.0 six-survey class history at 25 m in NZTM: 7,325 compressed 6.4 km tiles plus a table of 3,873 distinct histories |
| `data/report_imagery.py` | Index of 536 LINZ imagery collections (361 flown before 2000) and the Topo50-grid tiles each holds |
| `data/fetch_footprints.sh`, `data/report_footprints.py` | Crown Aerial Film Library footprints (431,633 with geometry, 4,097 surveys) indexed by 1 km square |
| `data/report_features.py` | LINZ Topo50 landfill, quarry and mine polygons and points |
| `data/report_model.js` | Decade snapshots (1840–1995) and clearance year from the default model run |
| `data/fetch_rivers.sh`, `data/flow.py` | LINZ Topo50 rivers burnt into the 100 m DEM, then a priority-flood (Barnes et al. 2014) giving D8 flow direction and accumulation tiles (564 tiles, 20 MB) |
| `data/fetch_wq.sh`, `data/report_wq.py` | MfE / Stats NZ river water-quality state 2016–2020 and trends 1991–2020 for 1,642 monitored sites (needs an MfE Data Service key) |
| `data/report_nrwqn.py` | Annual medians (1989–2025) and seasonal Mann–Kendall trends for 2011–2020 and 2015–2024 at the 77 NIWA National River Water Quality Network sites, from the ESNZ DataHub workbook. Only these summaries are published, not the monthly results. |
| `data/report_wq_catch.py` | Catchment and land-cover change (1996–2023) for every site with trends, and for the NIWA network sites |
| `data/report_lidar.py` | List of the Topo50 sheets in LINZ's national 1 m LiDAR and 8 m contour DEM mosaics, so the report's LiDAR tracing (`report/lidar.js`) only requests files that exist |

```bash
LRIS_KEY=... sh data/fetch_lcdb.sh cache/lcdb
```

```bash
python3 data/report_lcdb.py cache/lcdb report/data
```

```bash
python3 data/report_imagery.py report/data/imagery.json
```

```bash
LINZ_KEY=... sh data/fetch_footprints.sh cache/footprints
```

```bash
python3 data/report_footprints.py cache/footprints report/data
```

```bash
LINZ_KEY=... python3 data/report_features.py report/data/features.json
```

```bash
node data/report_model.js grid.json report/data/model.bin
```

Catchments and water quality (the MfE tables need an MfE Data Service key; the NIWA workbook is a free order from the ESNZ DataHub):

```bash
LINZ_KEY=... sh data/fetch_rivers.sh cache/rivers
```

```bash
python3 data/flow.py cache/hgt cache/rivers report/data
```

```bash
MFE_KEY=... sh data/fetch_wq.sh cache/mfe
```

```bash
python3 data/report_wq.py cache/mfe report/data
```

```bash
python3 data/report_nrwqn.py cache/NRWQN_8Apr2026.xlsx report/data
```

```bash
python3 data/report_wq_catch.py report/data
```

```bash
python3 data/report_lidar.py
```

## What the page shows

- A 1 km grid (269,475 land cells) with play and scrub through 1840–2025 at 6, 12 or 25 years per second, played once, looped, or as a boomerang (forward then backward), plus three views: land use, changed since 1840, and when forest or wetland was cleared.
- Zoom and pan: wheel, pinch, drag, double-click, +/− and reset buttons. Pixels stay crisp, the coastline keeps a constant width, labels declutter, and more towns appear as you zoom in.
- Hover or tap a cell for its class history, elevation, slope and LCDB class.
- Every year is labelled **observed** (an LCDB survey year), **interpolated** (between surveys) or **modelled** (before 1996, and 2024–25).
- Model settings: seed, contagion, noise and access to towns. A switch runs the model **unanchored**, and the page then reports its agreement with LCDB (percent of cells and Cohen's kappa).

## How the model works (`model.js`)

National class totals follow keyframe curves, and the CA decides where and when change happens. Each year it ranks candidate cells by:

- suitability: slope, altitude, rain shadow and access to towns active that year
- neighbourhood contagion
- spatially correlated and per-step noise

It then takes the top N cells with an O(n) bucketed selection. The order each year is urban → plantation → forest clearance → wetland drainage → tussock improvement → Māori gardens alienated (1850–1900) → fernland clearance → scrub reversion → dairy → cropping.

**Anchored mode (default).**

- LCDB v6.0 gives each cell's observed class in 1996/97, 2001/02, 2008/09, 2012/13, 2018/19 and 2023/24.
- **1840 map:** natural cover still present in 1996 (indigenous forest, tussock, wetland, alpine) is assumed present in 1840. Cells developed by 1996 are filled with wetland, tussock, fernland, Māori gardens or forest, using rain shadow, wetland zones, Māori settlement and neighbouring 1996 cover. The 1840 targets are forest 53%, wetland ≈10× today's mapped extent and tussock 26%.
- **1840–1996:** each cell may only move towards its 1996 class, and the curves are rescaled to meet the observed 1996 totals. The CA chooses the timing and the route, for example forest → pasture → scrub. In the default run only 98 cells (0.04%) still have to be forced into line at 1996.
- **1996–2023:** the cells that change between two surveys switch during the interval, those next to their new class first.
- Dairy vs sheep & beef is not observed. Dairy is allocated inside LCDB high-producing grassland to follow national dairy area.

**Free mode** builds the 1840 map from terrain rules only and runs unconstrained. National totals still match LCDB. With seed 1 it agrees with LCDB in about 51% of cells (κ ≈ 0.34) at every survey.

## Files

| File | Purpose |
| --- | --- |
| `template.html` | Page UI with `/*MODEL*/` and `/*GRID*/` placeholders |
| `model.js` | The cellular automaton (`NZModel.build(grid)`, `NZModel.run(S, params, onDone, onProgress)`) |
| `grid.json` | Mask, coastline path, elevation, slope and LCDB codes for the 1 km grid |
| `build.py` | `python3 build.py` writes `aotearoa-land-use.html` and `index.html` |
| `test.js` | `node test.js [grid.json] [anchored\|free] [outdir] [seed]`: shares by decade, LCDB agreement, preview PNGs |
| `data/` | Scripts that rebuild `grid.json` from the source data |

## Rebuilding the grid

```bash
pip install numpy rasterio shapely pyproj
```

```bash
LINZ_KEY=... LRIS_KEY=... sh data/make_grid.sh 1.0
```

```bash
python3 build.py
```

`make_grid.sh` runs these steps (about 10 minutes and roughly 2.5 GB of downloads into `cache/`):

1. `data/fetch_linz.sh` and `data/coast.py`: LINZ 1:50k coastline polygons → land mask (cell ≥ 50% land at 125 m) and a simplified coastline path.
2. `data/fetch_hgt.sh` and `data/dem.py`: 65 NZDEM-HGT-30 tiles → 10-arcsec mosaic → mean elevation and mean slope (computed at ~300 m) per cell.
3. `data/fetch_lcdb.sh` and `data/lcdb.py`: LCDB v6.0 via WFS → 125 m polygon raster → majority class per cell for each epoch.

API keys come from free accounts on the [LINZ Data Service](https://data.linz.govt.nz/) and [LRIS](https://lris.scinfo.org.nz/). They are read from the environment and never stored in the repo. Any cell size that is a multiple of 125 m works; 2.5 km gives a much lighter page.

### LCDB → model classes

| Model class | LCDB classes |
| --- | --- |
| Native forest | Indigenous forest |
| Scrub & fernland | Fernland, gorse/broom, mānuka/kānuka, broadleaved indigenous hardwoods, mixed exotic shrubland, matagouri/grey scrub, deciduous hardwoods |
| Tussock grassland | Tall tussock, depleted grassland |
| Wetland | Herbaceous freshwater and saline vegetation, flaxland, mangrove |
| Alpine & bare ground | Snow/ice, alpine grass/herbfield, gravel/rock, sand/gravel, landslide, sub-alpine shrubland |
| Sheep & beef / dairy | Low-producing grassland → sheep & beef; high-producing exotic grassland → sheep & beef or dairy (modelled) |
| Plantation forest | Exotic forest, forest – harvested |
| Crops & horticulture | Short-rotation cropland; orchard, vineyard or other perennial crop |
| Urban | Built-up area, urban parkland/open space, transport infrastructure, surface mine or dump |
| Lake or river | Lake or pond, river, estuarine open water |

## Caveats

- The years before 1996 are a reconstruction. Totals between 1840 and 1996 follow rough historical estimates, and cell-level timing is often wrong.
- Majority-class aggregation undercounts small or narrow features such as wetlands, towns and shelterbelts.
- Lakes, including hydro lakes formed later, are shown from 1840.
- 2024–2025 repeats the 2023/24 map.

## Data and attribution

- Land cover: [LCDB v6.0](https://lris.scinfo.org.nz/layer/123148-lcdb-v60-land-cover-database-version-60-mainland-new-zealand/), Manaaki Whenua – Landcare Research, CC BY 4.0.
- Elevation: [NZDEM-HGT-30](https://github.com/JohnLeber/NZDEM-HGT-30), interpolated from LINZ topographic contours, CC BY 4.0, data © Toitū Te Whenua LINZ.
- Coastline: [NZ Coastlines and Islands Polygons (Topo 1:50k)](https://data.linz.govt.nz/layer/51153-nz-coastlines-and-islands-polygons-topo-150k/), Toitū Te Whenua LINZ, CC BY 4.0.
- Aerial imagery: [LINZ nz-imagery](https://registry.opendata.aws/nz-imagery/) (orthorectified historical and recent surveys) and [NZ Aerial Photo Footprints 1936–2008](https://data.linz.govt.nz/layer/51002-nz-aerial-photo-footprints-mainland-nz-1936-2008-polygons/), Toitū Te Whenua LINZ, CC BY 4.0.
- Landfills, quarries and mines: LINZ Topo50 layers 50294, 50314, 50301 and 50300, CC BY 4.0.
- Hazardous Activities and Industries List (HAIL), Ministry for the Environment, October 2011.
- River water quality: Ministry for the Environment and Stats NZ, river water quality state (2016–2020) and trends (1991–2020) for monitored sites, data from regional councils and NIWA (Whitehead et al. 2021), CC BY 4.0.
- National River Water Quality Network (NRWQN): NIWA / Earth Sciences New Zealand, via the [ESNZ DataHub](https://data.niwa.co.nz/), CC BY. Annual medians and trends were derived for this project.
- Rivers: LINZ NZ River Centrelines and River Polygons (Topo 1:50k), CC BY 4.0.
- Custom areas: names and boundaries © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), looked up through the Overpass API and Nominatim.
- LiDAR catchments: [New Zealand LiDAR 1m DEM](https://registry.opendata.aws/nz-elevation/) and New Zealand Contour-Interpolated 8m DEM (Geographx), Toitū Te Whenua LINZ, CC BY 4.0, read from the public nz-elevation bucket. Tiles are decoded with Esri's [LERC](https://github.com/Esri/lerc) library (Apache 2.0).
- Sentinel-2 L2A: Copernicus Sentinel data, via the Earth Search STAC catalogue (Element 84) on AWS Open Data.
- Address search: [OpenStreetMap Nominatim](https://nominatim.org/); map tiles © OpenStreetMap contributors.
- Historical context: [Te Ara 1840 vegetation map](https://teara.govt.nz/en/map/17881/new-zealand-vegetation-cover-around-1840), Mike Pole, [Estimating a vanished landscape: mapping New Zealand's 1840 forest cover](https://web.archive.org/web/20260713064811/https://www.mikepole.com/2026/06/18/estimating-a-vanished-landscape-mapping-new-zealands-1840-forest-cover/) (archived copy; the original post is no longer online), [MfE LUCAS](https://environment.govt.nz/facts-and-science/science-and-data/new-zealand-land-use-map), [MapsPast](https://mapspast.org.nz/).
