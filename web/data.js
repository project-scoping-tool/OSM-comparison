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

// `pstAvailable` reflects a real, surprising gap in the existing app: only
// Land Use Diversity's local dataset (nevada_land_use_diversity.json)
// covers both Clark and Washoe counties. Schools/Parks/Bus Stops/Bike
// Lanes were only ever localized for Clark County
// (data_processing/README.md "Geographic scope") — picking Washoe County
// for one of those in the real PST app still runs the autofill button
// against the Clark County dataset today. This tool does NOT reproduce
// that bug; it shows "no PST data" honestly for that combination instead.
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
    pstAvailable: { south_las_vegas: true, washoe_county: false },
  },
  parks: {
    code: "S1 Q9",
    label: "Public Parks",
    kind: "area_or_point",
    bufferMiles: 0.5,
    bucket: (n) => (n === 0 ? "0" : n === 1 ? "1" : ">1"),
    pstAvailable: { south_las_vegas: true, washoe_county: false },
  },
  bus_stops: {
    code: "S1 Q10",
    label: "Bus Stops",
    kind: "point",
    bufferMiles: 0.25,
    bucket: (n) => (n === 0 ? "0" : "1 or more"),
    pstAvailable: { south_las_vegas: true, washoe_county: false },
  },
  bike_lanes: {
    code: "S1 Q11",
    label: "Bicycle Lanes",
    kind: "line",
    bufferMiles: 0.25,
    bucket: (n) => (n === 0 ? "0" : "1 or more"),
    pstAvailable: { south_las_vegas: true, washoe_county: false },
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

async function loadPstSchools() {
  const d = await fetchJsonCached("../data/pst/clark_county_schools.json");
  return d.features.map((f) => ({ name: f.name, ring: f.rings[0] }));
}

async function loadPstParks() {
  const d = await fetchJsonCached("../data/pst/clark_county_parks.json");
  return d.features.map((f) => ({ name: f.name, ring: f.rings[0] }));
}

async function loadPstBusStops() {
  const d = await fetchJsonCached("../data/pst/clark_county_bus_stops.json");
  return d.features.map((f) => ({ name: f.name, lon: f.lon, lat: f.lat }));
}

async function loadPstBikeLanes() {
  const d = await fetchJsonCached("../data/pst/clark_county_bike_lanes.json");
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
