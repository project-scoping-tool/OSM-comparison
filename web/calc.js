// Pure calculators: given already-loaded feature arrays plus a geocoded
// point, reproduce the counting/bucketing methodology of the matching PST
// query service (lib/services/*_query_service.dart) for the PST side, and
// the closest equivalent for the OSM side. Kept side-effect free so the UI
// layer (app.js) just calls these and renders the result.
//
// Every counter returns { matched, nearby }: `matched` is the authoritative
// count (within the question's real buffer, same threshold as the Dart
// service) and `nearby` is a distance-capped, closest-first subset (always
// including every matched item) used only so the map has some unmatched
// features to show for visual context, without drawing every feature of a
// multi-MB dataset on every compare.

function selectMatchedAndNearby(withDistance, bufferMiles, contextMiles, cap = 200) {
  const ctx = contextMiles ?? Math.max(bufferMiles * 6, 1.0);
  const matched = withDistance.filter((w) => w.distance <= bufferMiles).map((w) => w.item);
  const nearby = withDistance
    .filter((w) => w.distance <= ctx)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, cap)
    .map((w) => w.item);
  return { matched, nearby };
}

// ---- generic point/polygon/polyline counters (PST-side shapes) -----------

function countPolygonsWithin(rings, lon, lat, bufferMiles) {
  const withDistance = rings
    .filter((r) => r.ring && r.ring.length >= 3)
    .map((r) => ({ item: r, distance: GeoUtils.distanceMilesToPolygon(lon, lat, r.ring) }));
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

function countPointsWithin(points, lon, lat, bufferMiles) {
  const withDistance = points.map((p) => ({ item: p, distance: GeoUtils.distanceMilesHaversine(lon, lat, p.lon, p.lat) }));
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

// PST schools can be a mix of ring polygons (Clark County campus
// footprints) and lon/lat points (Washoe County's point-only Schools
// layer) within the same loaded array -- mirrors
// SchoolsQueryService's own ring-or-point counting on the Dart side.
function countPstAreaOrPointWithin(items, lon, lat, bufferMiles) {
  const withDistance = items.map((item) => {
    if (item.ring && item.ring.length >= 3) {
      return { item, distance: GeoUtils.distanceMilesToPolygon(lon, lat, item.ring) };
    }
    if (item.lon != null && item.lat != null) {
      return { item, distance: GeoUtils.distanceMilesHaversine(lon, lat, item.lon, item.lat) };
    }
    return { item, distance: Infinity };
  });
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

function countLinesWithin(lines, lon, lat, bufferMiles) {
  const withDistance = lines
    .filter((l) => l.path && l.path.length >= 2)
    .map((l) => ({ item: l, distance: GeoUtils.distanceMilesToPolyline(lon, lat, l.path) }));
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

// ---- GeoJSON counters (OSM-side shapes) -----------------------------------

// OSM schools/parks come back as a geometry mix (Point centroid nodes,
// Polygon building/area footprints) in one file -- PST's own local
// datasets are polygon-only, so this is the one place the two sides use
// slightly different per-feature geometry tests, not a different buffer
// or methodology.
function countGeoJsonAreaOrPointWithin(features, lon, lat, bufferMiles) {
  const withDistance = [];
  for (const f of features) {
    const g = f.geometry;
    if (g.type === "Point") {
      withDistance.push({ item: f, distance: GeoUtils.distanceMilesHaversine(lon, lat, g.coordinates[0], g.coordinates[1]) });
    } else if (g.type === "Polygon") {
      withDistance.push({ item: f, distance: GeoUtils.distanceMilesToPolygon(lon, lat, g.coordinates[0]) });
    }
  }
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

function countGeoJsonPointsWithin(features, lon, lat, bufferMiles) {
  const withDistance = features
    .filter((f) => f.geometry.type === "Point")
    .map((f) => ({ item: f, distance: GeoUtils.distanceMilesHaversine(lon, lat, f.geometry.coordinates[0], f.geometry.coordinates[1]) }));
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

function countGeoJsonLinesWithin(features, lon, lat, bufferMiles) {
  const withDistance = features
    .filter((f) => f.geometry.type === "LineString")
    .map((f) => ({ item: f, distance: GeoUtils.distanceMilesToPolyline(lon, lat, f.geometry.coordinates) }));
  return selectMatchedAndNearby(withDistance, bufferMiles);
}

// ---- land use diversity ----------------------------------------------------
// PST side mirrors LandUseDiversityDrawingService.calculateFromPolygon
// exactly, using a real hand-drawn project-area polygon (see app.js's
// drawing-mode flow) -- same as the real app, not a fixed-radius stand-in.
// OSM side has no equivalent index (OSM landuse tags don't carry EPA's
// jobs/housing entropy value) -- it reports a Shannon diversity of
// landuse-category area shares instead, clearly as a different, rougher
// metric, not a number on the same 0-10 scale as the PST answer.
//
// `drawnPolygon` is a closed ring ([lon,lat] pairs, first === last) --
// possibly non-convex, since it's hand-drawn. clipPolygon assumes a convex
// clip polygon, so every area here is cross-checked against a grid-sampled
// estimate and the saner of the two is kept, exactly mirroring the Dart
// service's own clipped-vs-sampled heuristic.
function clippedAreaSqMiles(subjectRing, drawnPolygon) {
  const clipped = GeoUtils.clipPolygon(subjectRing, drawnPolygon);
  const sampledArea = GeoUtils.estimateIntersectionAreaSqMiles(subjectRing, drawnPolygon);
  if (clipped.length >= 3) {
    const shArea = GeoUtils.polygonAreaSqMiles(clipped);
    const areaSqMiles = sampledArea > 0 && shArea > sampledArea * 2.5 ? sampledArea : shArea;
    return { areaSqMiles, clipped };
  }
  return { areaSqMiles: sampledArea, clipped: null };
}

function calcPstLandUseDiversity(regions, drawnPolygon) {
  let weightedSum = 0;
  let totalArea = 0;
  const matched = [];
  for (const region of regions) {
    if (!region.ring || region.ring.length < 3) continue;
    if (!GeoUtils.polygonsIntersect(region.ring, drawnPolygon)) continue;
    const { areaSqMiles, clipped } = clippedAreaSqMiles(region.ring, drawnPolygon);
    if (areaSqMiles <= 0) continue;
    const value = region.value;
    if (value == null || value < 0) continue;
    const index = value * 10.0;
    weightedSum += index * areaSqMiles;
    totalArea += areaSqMiles;
    matched.push({ ...region, clipped: clipped || region.ring, index, areaSqMiles });
  }
  if (totalArea === 0) return { regionCount: 0, weightedAverage: null, answer: null, matched: [] };
  const weightedAverage = weightedSum / totalArea;
  return { regionCount: matched.length, weightedAverage, answer: bucketLandUse(weightedAverage), matched };
}

function bucketLandUse(index) {
  if (index <= 2.0) return "0-2";
  if (index <= 3.0) return "2-3";
  if (index <= 4.0) return "3-4";
  if (index <= 5.0) return "4-5";
  if (index <= 6.0) return "5-6";
  if (index <= 7.0) return "6-7";
  if (index <= 8.0) return "7-8";
  if (index <= 9.0) return "8-9";
  return "9-10";
}

// Mirrors `_colorForIndex` in lib/ui/land_use_diversity_map_widget.dart: the
// EPA class-break ramp is defined on the raw 0-1 EPA scale, so `index`
// (already *10 for display, like the rest of this file) is divided back
// down before matching against each break's `max`.
function colorForClassBreak(index, classBreaks) {
  if (!classBreaks || classBreaks.length === 0) return null;
  const value01 = index / 10;
  for (const b of classBreaks) {
    if (value01 <= b.max) return b.color;
  }
  return classBreaks[classBreaks.length - 1].color;
}

function rgba(color, alpha) {
  const [r, g, b, a] = color;
  return `rgba(${r}, ${g}, ${b}, ${alpha != null ? alpha : a / 255})`;
}

// Same luminance threshold rule of thumb used to decide white-vs-black text
// on an arbitrary fill color (no PST equivalent -- PST's own result dialog
// text is plain black on white, this is only needed because we're now
// painting the answer badge itself with the class-break color).
function readableTextColor(color) {
  const [r, g, b] = color;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#1a1a1a" : "#ffffff";
}

function calcOsmLandUseMix(features, drawnPolygon) {
  const areaByCategory = new Map();
  const matched = [];
  for (const f of features) {
    const g = f.geometry;
    if (g.type !== "Polygon") continue;
    const ring = g.coordinates[0];
    if (!ring || ring.length < 3) continue;
    if (!GeoUtils.polygonsIntersect(ring, drawnPolygon)) continue;
    const { areaSqMiles, clipped } = clippedAreaSqMiles(ring, drawnPolygon);
    if (areaSqMiles <= 0) continue;
    const category = f.properties.landuse || "unknown";
    areaByCategory.set(category, (areaByCategory.get(category) || 0) + areaSqMiles);
    matched.push({ ...f, clipped: clipped || ring, areaSqMiles, category });
  }
  const totalArea = [...areaByCategory.values()].reduce((a, b) => a + b, 0);
  if (totalArea === 0) {
    return { totalAreaSqMiles: 0, categories: [], entropyNats: null, matched: [] };
  }
  const categories = [...areaByCategory.entries()]
    .map(([category, area]) => ({ category, areaSqMiles: area, share: area / totalArea }))
    .sort((a, b) => b.areaSqMiles - a.areaSqMiles);
  const entropyNats = -categories.reduce((sum, c) => sum + c.share * Math.log(c.share), 0);
  return { totalAreaSqMiles: totalArea, categories, entropyNats, matched };
}
