// Jurisdiction/question registry, data-file loaders (with caching), and
// geocoding. Mirrors the PST Flutter app's per-question asset paths and its
// one external dependency (the ArcGIS World Geocoding Service) — see
// lib/services/geocoding_service.dart.

const JURISDICTIONS = {
  south_las_vegas: {
    label: "South Las Vegas (Clark County)",
    center: [36.05, -115.1],
    zoom: 11,
    geoidPrefix: "32003",
    osmPrefix: "south_las_vegas",
    exampleAddress: "1250 American Pacific Dr, Henderson, NV 89074",
  },
  washoe_county: {
    label: "Washoe County",
    center: [39.53, -119.8],
    zoom: 11,
    geoidPrefix: "32031",
    osmPrefix: "washoe_county",
    exampleAddress: "1 E 1st St, Reno, NV 89501",
  },
};

// Washoe County now has real local PST datasets for all 5 questions --
// downloaded from Washoe County GIS Open Data / RTC Washoe (see README.md
// "Washoe County data" section) and added to both this tool and the main
// Flutter app's assets/data/, with the 4 query services made jurisdiction-
// aware. Schools is the one case where the geometry type differs from
// Clark County: Washoe's "Schools" layer is points, not campus polygons.
const QUESTIONS = {
  land_use_diversity: {
    code: "S1 Q6",
    label: "Land Use Diversity",
    kind: "land_use",
    bufferMiles: 0.1, // stand-in "project area" radius -- see README
    pstAvailable: { south_las_vegas: true, washoe_county: true },
  },
  schools: {
    code: "S1 Q8",
    label: "Schools",
    kind: "area_or_point",
    bufferMiles: 0.5,
    bucket: (n) => (n === 0 ? "0" : n === 1 ? "1" : ">1"),
    pstAvailable: { south_las_vegas: true, washoe_county: true },
  },
  parks: {
    code: "S1 Q9",
    label: "Public Parks",
    kind: "area_or_point",
    bufferMiles: 0.5,
    bucket: (n) => (n === 0 ? "0" : n === 1 ? "1" : ">1"),
    pstAvailable: { south_las_vegas: true, washoe_county: true },
  },
  bus_stops: {
    code: "S1 Q10",
    label: "Bus Stops",
    kind: "point",
    bufferMiles: 0.25,
    bucket: (n) => (n === 0 ? "0" : "1 or more"),
    pstAvailable: { south_las_vegas: true, washoe_county: true },
  },
  bike_lanes: {
    code: "S1 Q11",
    label: "Bicycle Lanes",
    kind: "line",
    bufferMiles: 0.25,
    bucket: (n) => (n === 0 ? "0" : "1 or more"),
    pstAvailable: { south_las_vegas: true, washoe_county: true },
  },
};

const _cache = new Map();

async function fetchJsonCached(path) {
  if (_cache.has(path)) return _cache.get(path);
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Failed to load ${path}: HTTP ${res.status}`);
  const json = await res.json();
  _cache.set(path, json);
  return json;
}

// -- PST-side loaders (assets/data/*.json format, copied verbatim from the
// Flutter app's bundle) -----------------------------------------------------

// Jurisdiction-aware local-file selection -- mirrors each Dart query
// service's own `jurisdiction == 'Washoe County' ? washoe : clark` asset
// path switch (lib/services/schools_query_service.dart and siblings).
function pstAssetPath(jurisdictionKey, clarkFile, washoeFile) {
  return jurisdictionKey === "washoe_county" ? `../data/pst/${washoeFile}` : `../data/pst/${clarkFile}`;
}

// Washoe's "Schools" layer is points, not campus polygons (no equivalent
// building-footprint layer exists there) -- each feature here is either a
// `ring` (Clark campus polygons) or a `lon`/`lat` point (Washoe), same dual
// shape SchoolsQueryService's own loader now returns.
async function loadPstSchools(jurisdictionKey) {
  const d = await fetchJsonCached(pstAssetPath(jurisdictionKey, "clark_county_schools.json", "washoe_county_schools.json"));
  return d.features.map((f) => ({ name: f.name, ring: f.rings ? f.rings[0] : undefined, lon: f.lon, lat: f.lat }));
}

async function loadPstParks(jurisdictionKey) {
  const d = await fetchJsonCached(pstAssetPath(jurisdictionKey, "clark_county_parks.json", "washoe_county_parks.json"));
  return d.features.map((f) => ({ name: f.name, ring: f.rings[0] }));
}

async function loadPstBusStops(jurisdictionKey) {
  const d = await fetchJsonCached(pstAssetPath(jurisdictionKey, "clark_county_bus_stops.json", "washoe_county_bus_stops.json"));
  return d.features.map((f) => ({ name: f.name, lon: f.lon, lat: f.lat }));
}

async function loadPstBikeLanes(jurisdictionKey) {
  const d = await fetchJsonCached(pstAssetPath(jurisdictionKey, "clark_county_bike_lanes.json", "washoe_county_bike_lanes.json"));
  const paths = [];
  for (const f of d.features) {
    for (const p of f.paths) paths.push({ kind: f.kind, path: p });
  }
  return paths;
}

async function loadPstLandUse(geoidPrefix) {
  const d = await fetchJsonCached("../data/pst/nevada_land_use_diversity.json");
  return d.features
    .filter((f) => f.geoid && f.geoid.startsWith(geoidPrefix))
    .map((f) => ({ geoid: f.geoid, value: f.diversityIndex, ring: f.rings[0] }));
}

// Same EPA color ramp the real PST map widget reads from this file's
// `classBreaks` array (lib/ui/land_use_diversity_map_widget.dart,
// `_colorForIndex`/`_buildLegend` -- "no hardcoded colors or labels").
// Cached by fetchJsonCached, so this is a no-op fetch once loadPstLandUse
// has already loaded the same file.
async function loadPstLandUseClassBreaks() {
  const d = await fetchJsonCached("../data/pst/nevada_land_use_diversity.json");
  return d.classBreaks;
}

// -- OSM-side loader: one GeoJSON FeatureCollection per (region, category) --

async function loadOsm(osmPrefix, category) {
  const d = await fetchJsonCached(`../data/osm/${osmPrefix}_${category}.geojson`);
  return d.features;
}

// -- Geocoding: identical endpoint to lib/services/geocoding_service.dart --

async function geocodeAddress(address) {
  const url = new URL("https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates");
  url.search = new URLSearchParams({
    f: "json",
    singleLine: address,
    outFields: "Match_addr,Addr_type",
    maxLocations: "1",
  }).toString();

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Geocoding failed: HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Geocoding error: ${JSON.stringify(data.error)}`);

  const candidates = data.candidates;
  if (!candidates || candidates.length === 0) throw new Error(`No geocoding results for: ${address}`);

  const best = candidates[0];
  const lon = best.location && best.location.x;
  const lat = best.location && best.location.y;
  if (lon == null || lat == null) throw new Error("Geocoding returned no coordinates");

  const matchedAddress = best.address || (best.attributes && best.attributes.Match_addr) || address;
  return { lon, lat, matchedAddress };
}
