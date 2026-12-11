# Test OSM — PST vs. OpenStreetMap data comparison

Standalone tool. Compares the existing PST (Project Scoping Tool) app's bundled
datasets against OpenStreetMap data for 5 auto-fill questions:

| Code | Question | PST buffer | PST data source (Clark County) | PST data source (Washoe County) |
|---|---|---|---|---|
| S1 Q6 | Land Use Diversity | n/a (polygon-drawn) | EPA Smart Location Database jobs/housing entropy | same (statewide dataset) |
| S1 Q8 | Schools | 0.5 mi | CCSD campus footprints | Washoe County GIS Open Data "Schools" (points) |
| S1 Q9 | Public Parks | 0.5 mi | 6 city/county park layers | Washoe County GIS Open Data "Parks" |
| S1 Q10 | Bus Stops | 0.25 mi | RTC "HUB" bus stop points | RTC Washoe "bus stops" layer |
| S1 Q11 | Bicycle Lanes | 0.25 mi | RTC bike lane + shared-use path lines | RTC Washoe "Bicycle_Facilities" layer |

Does **not** modify the PST Flutter app's *UI* — the only change made there
was adding the same new Washoe datasets to `assets/data/` and making the 4
query services jurisdiction-aware (see "Washoe County data" below). Nothing
in this folder has been committed or pushed to git.

## Washoe County data

Schools, Parks, Bus Stops, and Bike Lanes were only ever localized for
Clark County (`data_processing/README.md`'s "Geographic scope" section
claimed otherwise, but only Land Use Diversity's dataset actually covered
both counties) — picking Washoe County for one of those 4 questions in the
real PST app silently ran the autofill button against Clark County data,
producing a meaningless (effectively always-zero) answer for a Washoe
address with no error or warning. That's a confirmed defect, not a
documentation gap.

Real Washoe datasets now exist for all 4, downloaded from the links each
question's own `*-washoe.toml` already pointed to (Washoe County GIS Open
Data and RTC Washoe's ArcGIS Hub), via
`data_processing/{Q8,Q9_public_parks,Q10_bus_stops,Q11_bike_lanes}/
download_*_data_washoe.py`. They were added to both this tool
(`data/pst/washoe_county_*.json`) and the main Flutter app
(`assets/data/washoe_county_*.json`), and the 4 Dart query services (plus
their "view on map" counterparts) now pick Clark vs. Washoe by jurisdiction
instead of hardcoding Clark County.

One real geometry difference survives into the data, not just a data
source change: Washoe's "Schools" layer is **points**, with no equivalent
campus-footprint polygon layer. `SchoolsQueryService` (and this tool's
`loadPstSchools`/`countPstAreaOrPointWithin`) now count a mix of ring
polygons (Clark) and points (Washoe) in the same buffer check, rather than
forcing Washoe's points into a fake polygon shape.

Bike Lanes also required a judgment call: Washoe's single
"Bicycle_Facilities" layer classifies each segment via a `Field` attribute
into `On-Road Bike Facility` (→ `bike_lane`), `Separated Bike Path` (→
`shared_use_path`), or `Planned Bike Facility` (excluded — not yet built,
so counting it wouldn't be a like-for-like answer to "how many bike lanes
ARE in the area").

Bus Stops' autofill button is still globally disabled in the real PST app
for an unrelated, pre-existing reason (its `switch` case in
`question_section_page.dart` is commented out, for every jurisdiction, not
just Washoe) — so this fix isn't visible there yet, though the data and
service are ready. This tool has no such restriction, so Bus Stops works
normally for both counties here.

## Regions

- **South Las Vegas** — a bounding box covering the southern Las Vegas
  Valley (Enterprise, Spring Valley, Southern Highlands, Mountain's Edge,
  Henderson): `35.95,-115.35` to `36.20,-114.90`. Not an official boundary —
  chosen to keep the OSM-side extract a manageable size while still
  covering the sample address the PST app itself uses as a placeholder
  (`1250 American Pacific Dr, Henderson, NV 89074`). The *PST* side always
  has full Clark County coverage regardless of this box, since that's how
  the app's existing datasets are already scoped.
- **Washoe County** — the real county extent, taken from the bounding box
  of the `32031*`-prefixed block groups already in
  `nevada_land_use_diversity.json`: `39.165514,-120.006486` to
  `41.997482,-119.170565`.

## How the OSM data was obtained

The task asked for the Overpass API, but every Overpass endpoint reachable
from this environment failed: the main instance
(`overpass-api.de`/`lz4.overpass-api.de`) returned a permanent IP ban, and
every public mirror tried (`overpass.kumi.systems`, `overpass.osm.ch`,
`overpass.private.coffee`, `overpass.monicz.dev`, `maps.mail.ru`,
`overpass.openstreetmap.ie`, `overpass-api.openstreetmap.fr`) was either
unreachable or returned a backend error (`open64: ... No such file or
directory /opt/osm/db/...` — looks like a bad week for several public
mirrors, not just this environment: `curl` to `httpbin.org`, `nominatim.
openstreetmap.org`, and `geocode.arcgis.com` all worked fine).

Instead, `scripts/extract_osm_data.py` reads the same underlying OSM data
from Geofabrik's Nevada `.osm.pbf` extract via `pyosmium`:

```bash
pip install osmium
curl -L -o scripts/raw/nevada-latest.osm.pbf \
  https://download.geofabrik.de/north-america/us/nevada-latest.osm.pbf
python3 scripts/extract_osm_data.py
```

This produces `data/osm/{south_las_vegas,washoe_county}_{schools,parks,
bus_stops,bike_lanes,landuse}.geojson`. It's the same OpenStreetMap data an
Overpass query would have returned for the same tags/bounding boxes — just
read from a local file instead of a live API. Re-run it any time for a
fresher extract (Geofabrik updates nevada-latest.osm.pbf roughly daily).

OSM tag mapping used:

- Schools → `amenity=school`
- Parks → `leisure=park`
- Bus stops → `highway=bus_stop` or `public_transport=platform`
- Bike lanes → `highway=cycleway`, or any way tagged `cycleway=lane/track/
  shared_lane/opposite_lane/opposite_track/separate` (or `cycleway:left`/
  `:right`/`:both`), or `highway=path`/`footway` with `bicycle=designated`
  (shared-use-path equivalent)
- Landuse (Q6 proxy only) → `landuse=*`

## Running the comparison tool

```bash
cd "Test OSM"
python3 -m http.server 8921
# open http://localhost:8921/web/index.html
```

Pick a jurisdiction and question, type an address (jurisdiction select
pre-fills a placeholder example), and click Compare/Geocode. Both maps
share one address geocode (the same ArcGIS World Geocoding Service
endpoint the real PST app uses — `lib/services/geocoding_service.dart`)
and pan/zoom in sync.

- **Schools / Parks / Bus Stops / Bike Lanes** (fixed-radius questions in
  the real app): clicking Compare immediately computes both sides against
  the question's real buffer. Matched features are highlighted in red;
  nearby-but-unmatched features are shown in blue for context (capped at
  200, closest-first, purely for the map — the count itself always uses
  every feature in the dataset, not just the ones drawn).
- **Land Use Diversity**: the real PST question works from a hand-drawn
  project-area polygon (`LandUseDiversityDrawingWidget`), not an address +
  buffer, so this tool does too. Clicking "Geocode & Start Drawing" opens
  drawing mode on both maps — click either one to add a vertex (they share
  one project-area polygon); Undo/Finish while drawing, then Calculate/Clear
  once finished, mirroring the real dialog's own button states exactly.
  The clip-vs-grid-sample area heuristic from
  `LandUseDiversityDrawingService.calculateFromPolygon` is ported as-is
  (`clippedAreaSqMiles` in `web/calc.js`), since a hand-drawn polygon isn't
  guaranteed convex.

`scripts/smoke_test.js` (`node scripts/smoke_test.js`) exercises the same
calculation code the browser runs, against both regions, without needing a
browser — useful for checking the counting logic after any edit.

## Methodology notes / known incompatibilities

- **Buffers, distance formulas, and answer buckets are ported directly**
  from `lib/services/geo_utils.dart` and each `*_query_service.dart` (see
  `web/geo_utils.js` / `web/calc.js`) — same half-mile/quarter-mile radii,
  same haversine/point-to-polygon/point-to-polyline math, same 0 / 1 / >1
  and 0 / "1 or more" bucketing. For Schools and Parks, OSM mixes Point
  (node-only features, e.g. small play areas) and Polygon (building/area
  footprint) geometry in one file; whichever applies is matched the
  corresponding way. This is the one place the OSM side's *geometry test*
  isn't identical to PST's (which is polygon-only) — the buffer and
  methodology are still the same.
- **Bike lane / bus stop counts are not perfectly apples-to-apples even
  when both sides have real data.** "Count of lines/points within the
  buffer" depends on how finely the source splits a street into separate
  way/point records — RTC's and OSM's segmentation don't match, so a
  real difference in count doesn't necessarily mean one dataset is "more
  correct," just differently segmented.
- **Land Use Diversity (S1 Q6) is NOT a real comparison.** PST's answer is the EPA
  Smart Location Database's jobs/housing entropy index for whichever block
  group(s) cover the project area (an actual employment/household
  balance statistic). OSM has no equivalent field. The OSM-side number
  shown is a Shannon diversity of `landuse=*` category area shares nearby
  — a completely different kind of metric, included only because the task
  asked to "clearly identify missing or incompatible OSM data," not as a
  substitute answer. The project-area polygon itself IS hand-drawn, same
  as the real app (see "Running the comparison tool" above) — only the
  resulting *index* differs in kind between the two sides, not how the
  project area is defined.
- **Washoe County's Schools data is geometrically different from Clark
  County's**, not just a different file — points instead of campus
  polygons, see "Washoe County data" above. Every other question uses the
  same geometry type and buffer logic in both counties.
