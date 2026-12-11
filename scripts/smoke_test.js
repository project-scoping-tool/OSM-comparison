// Not part of the deliverable -- a one-off Node sanity check for
// web/geo_utils.js + web/calc.js before relying on manual browser testing.
// Loads both files into one scope via direct eval (so their top-level
// `const`/`function` declarations are visible to the test code below),
// then exercises each counter against the real copied/extracted datasets.
const fs = require("fs");
const path = require("path");

const WEB = path.join(__dirname, "..", "web");
const PST = path.join(__dirname, "..", "data", "pst");
const OSM = path.join(__dirname, "..", "data", "osm");

// Combine both browser-global scripts into one temp CommonJS module (they
// declare plain top-level `const`/`function`s with no module.exports) so
// require() can hand back everything we need, without eval's lexical-scope
// pitfalls (declarations made via direct eval don't leak to the caller).
const combinedSource =
  fs.readFileSync(path.join(WEB, "geo_utils.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(WEB, "calc.js"), "utf8") +
  "\nmodule.exports = { GeoUtils, countPolygonsWithin, countPointsWithin, countLinesWithin, " +
  "countPstAreaOrPointWithin, countGeoJsonAreaOrPointWithin, countGeoJsonPointsWithin, countGeoJsonLinesWithin, " +
  "calcPstLandUseDiversity, calcOsmLandUseMix, bucketLandUse };\n";
const combinedPath = path.join(require("os").tmpdir(), "pst_osm_lib_combined.js");
fs.writeFileSync(combinedPath, combinedSource);
const {
  GeoUtils,
  countPolygonsWithin,
  countPointsWithin,
  countLinesWithin,
  countPstAreaOrPointWithin,
  countGeoJsonAreaOrPointWithin,
  countGeoJsonPointsWithin,
  countGeoJsonLinesWithin,
  calcPstLandUseDiversity,
  calcOsmLandUseMix,
} = require(combinedPath);

function assertClose(actual, expected, tol, label) {
  if (Math.abs(actual - expected) > tol) throw new Error(`${label}: expected ~${expected}, got ${actual}`);
  console.log(`OK  ${label}: ${actual}`);
}

// 1 degree of latitude ~= 69 miles.
assertClose(GeoUtils.distanceMilesHaversine(0, 0, 0, 1), 69.0, 0.5, "haversine 1 deg lat");

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

async function geocode(address) {
  const url = new URL("https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates");
  url.search = new URLSearchParams({ f: "json", singleLine: address, outFields: "Match_addr", maxLocations: "1" }).toString();
  const res = await fetch(url);
  const data = await res.json();
  const best = data.candidates[0];
  return { lon: best.location.x, lat: best.location.y, matchedAddress: best.address };
}

async function testRegion(label, address, geoidPrefix, osmPrefix, pstPrefix) {
  console.log(`\n=== ${label}: "${address}" ===`);
  const { lon, lat, matchedAddress } = await geocode(address);
  console.log("geocoded:", matchedAddress, lon, lat);

  // Schools -- Washoe's PST file is points, not ring polygons (no campus
  // footprint layer there), so this uses the same ring-or-point counter
  // SchoolsQueryService's Dart loader and app.js's loadPstSchools() do.
  const schools = readJson(path.join(PST, `${pstPrefix}_schools.json`)).features.map((f) => ({
    name: f.name,
    ring: f.rings ? f.rings[0] : undefined,
    lon: f.lon,
    lat: f.lat,
  }));
  const pstSchools = countPstAreaOrPointWithin(schools, lon, lat, 0.5);
  console.log("PST schools within 0.5mi:", pstSchools.matched.length);

  const osmSchools = readJson(path.join(OSM, `${osmPrefix}_schools.geojson`)).features;
  const osmSchoolsResult = countGeoJsonAreaOrPointWithin(osmSchools, lon, lat, 0.5);
  console.log("OSM schools within 0.5mi:", osmSchoolsResult.matched.length, "(nearby context:", osmSchoolsResult.nearby.length, ")");

  // Parks
  const parks = readJson(path.join(PST, `${pstPrefix}_parks.json`)).features.map((f) => ({ name: f.name, ring: f.rings[0] }));
  const pstParks = countPolygonsWithin(parks, lon, lat, 0.5);
  console.log("PST parks within 0.5mi:", pstParks.matched.length);
  const osmParks = readJson(path.join(OSM, `${osmPrefix}_parks.geojson`)).features;
  console.log("OSM parks within 0.5mi:", countGeoJsonAreaOrPointWithin(osmParks, lon, lat, 0.5).matched.length);

  // Bus stops
  const stops = readJson(path.join(PST, `${pstPrefix}_bus_stops.json`)).features.map((f) => ({ name: f.name, lon: f.lon, lat: f.lat }));
  console.log("PST bus stops within 0.25mi:", countPointsWithin(stops, lon, lat, 0.25).matched.length);
  const osmStops = readJson(path.join(OSM, `${osmPrefix}_bus_stops.geojson`)).features;
  console.log("OSM bus stops within 0.25mi:", countGeoJsonPointsWithin(osmStops, lon, lat, 0.25).matched.length);

  // Bike lanes
  const bikeRaw = readJson(path.join(PST, `${pstPrefix}_bike_lanes.json`)).features;
  const bikePaths = [];
  for (const f of bikeRaw) for (const p of f.paths) bikePaths.push({ kind: f.kind, path: p });
  console.log("PST bike lanes within 0.25mi:", countLinesWithin(bikePaths, lon, lat, 0.25).matched.length);
  const osmBike = readJson(path.join(OSM, `${osmPrefix}_bike_lanes.geojson`)).features;
  console.log("OSM bike lanes within 0.25mi:", countGeoJsonLinesWithin(osmBike, lon, lat, 0.25).matched.length);

  // Land use diversity -- exercises a hand-drawn (non-convex) polygon, not
  // a fixed buffer, since that's how the real PST question actually works.
  // A 5-point star stands in for a messy hand-drawn outline and exercises
  // the clip-vs-grid-sample area heuristic (clipPolygon assumes convex).
  const star = [];
  const starRadiusMiles = 0.15;
  const [lonToMiles, latToMiles] = GeoUtils.milesPerDegree(lat);
  for (let i = 0; i <= 10; i++) {
    const r = starRadiusMiles * (i % 2 === 0 ? 1 : 0.4);
    const theta = (2 * Math.PI * i) / 10;
    star.push([lon + (r * Math.cos(theta)) / lonToMiles, lat + (r * Math.sin(theta)) / latToMiles]);
  }

  const regions = readJson(path.join(PST, "nevada_land_use_diversity.json"))
    .features.filter((f) => f.geoid && f.geoid.startsWith(geoidPrefix))
    .map((f) => ({ geoid: f.geoid, value: f.diversityIndex, ring: f.rings[0] }));
  const pstLanduse = calcPstLandUseDiversity(regions, star);
  console.log("PST land use diversity (star outline):", pstLanduse.answer, pstLanduse.weightedAverage, "regions:", pstLanduse.regionCount);

  const osmLanduse = readJson(path.join(OSM, `${osmPrefix}_landuse.geojson`)).features;
  const osmMix = calcOsmLandUseMix(osmLanduse, star);
  console.log(
    "OSM landuse mix (star outline): entropy=",
    osmMix.entropyNats,
    "categories=",
    osmMix.categories.map((c) => c.category)
  );
}

(async () => {
  await testRegion("South Las Vegas", "1250 American Pacific Dr, Henderson, NV 89074", "32003", "south_las_vegas", "clark_county");
  await testRegion("Washoe County", "1 E 1st St, Reno, NV 89501", "32031", "washoe_county", "washoe_county");
  console.log("\nAll smoke tests ran without throwing.");
})().catch((e) => {
  console.error("SMOKE TEST FAILED:", e);
  process.exit(1);
});
