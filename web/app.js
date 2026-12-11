// UI wiring: populates the controls, runs the compare flow on submit,
// and renders both maps + the results panel. See data.js for the
// jurisdiction/question registry and loaders, calc.js for the actual
// counting/bucketing logic.
//
// Land Use Diversity (S1 Q6) is the one PST question that works from a
// hand-drawn project-area polygon instead of an address + fixed-radius
// buffer (see LandUseDiversityDrawingWidget) -- this mirrors that exactly:
// after geocoding, drawing mode opens on both maps (click either one to
// add a vertex, since they share one project-area polygon), with the same
// Undo/Finish/Calculate/Clear state machine as the real dialog.

const jurisdictionSelect = document.getElementById("jurisdiction");
const questionSelect = document.getElementById("question");
const addressInput = document.getElementById("address");
const form = document.getElementById("controls");
const compareBtn = document.getElementById("compare-btn");
const statusEl = document.getElementById("status");
const resultsEl = document.getElementById("results");

const drawControlsEl = document.getElementById("draw-controls");
const drawInstructionsEl = document.getElementById("draw-instructions");
const drawPointCountEl = document.getElementById("draw-point-count");
const drawUndoBtn = document.getElementById("draw-undo");
const drawFinishBtn = document.getElementById("draw-finish");
const drawCalculateBtn = document.getElementById("draw-calculate");
const drawClearBtn = document.getElementById("draw-clear");

// Declared here (not down by the rest of the drawing-mode code) because
// applyControlDefaults(), called further down during initial setup, calls
// resetDrawing(), which reads this -- a `let` lower in the file would
// still be in its temporal dead zone at that point and throw.
let drawState = null; // { points: [[lon,lat],...], active, lon, lat, matchedAddress, jurisdiction, question }

for (const [key, j] of Object.entries(JURISDICTIONS)) {
  jurisdictionSelect.add(new Option(j.label, key));
}
for (const [key, q] of Object.entries(QUESTIONS)) {
  questionSelect.add(new Option(`${q.code} – ${q.label}`, key));
}

const defaultJurisdiction = JURISDICTIONS[jurisdictionSelect.value];
const mapPst = createMap("map-pst", defaultJurisdiction.center, defaultJurisdiction.zoom);
const mapOsm = createMap("map-osm", defaultJurisdiction.center, defaultJurisdiction.zoom);
syncMaps(mapPst, mapOsm);
const layerPst = L.layerGroup().addTo(mapPst);
const layerOsm = L.layerGroup().addTo(mapOsm);

function isLandUse() {
  return QUESTIONS[questionSelect.value].kind === "land_use";
}

function applyControlDefaults() {
  const j = JURISDICTIONS[jurisdictionSelect.value];
  addressInput.placeholder = `e.g. ${j.exampleAddress}`;
  mapPst.setView([j.center[1], j.center[0]], j.zoom);
  compareBtn.textContent = isLandUse() ? "Geocode & Start Drawing" : "Compare";
  resetDrawing();
}
jurisdictionSelect.addEventListener("change", applyControlDefaults);
questionSelect.addEventListener("change", applyControlDefaults);
applyControlDefaults();

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmt(n, digits = 2) {
  return n == null ? "–" : Number(n).toFixed(digits);
}

// -- normalizing loaded items into map.js's renderable shape ---------------

function normalizePstPolygon(item, matchedSet) {
  return { geomType: "polygon", coords: item.ring, matched: matchedSet.has(item), name: item.name };
}
function normalizePstPoint(item, matchedSet) {
  return { geomType: "point", coords: [item.lon, item.lat], matched: matchedSet.has(item), name: item.name };
}
function normalizePstLine(item, matchedSet) {
  return { geomType: "line", coords: item.path, matched: matchedSet.has(item), name: item.kind };
}
function normalizeOsmFeature(item, matchedSet) {
  const g = item.geometry;
  const name = (item.properties && (item.properties.name || item.properties.landuse)) || "";
  if (g.type === "Point") return { geomType: "point", coords: g.coordinates, matched: matchedSet.has(item), name };
  if (g.type === "Polygon") return { geomType: "polygon", coords: g.coordinates[0], matched: matchedSet.has(item), name };
  if (g.type === "LineString") return { geomType: "line", coords: g.coordinates, matched: matchedSet.has(item), name };
  return null;
}

// -- results panel builders --------------------------------------------------

function unavailableCard(question, jurisdiction) {
  return `<p class="unavailable">No PST dataset covers ${escapeHtml(jurisdiction.label)} for ${question.code} – ${escapeHtml(
    question.label
  )}. The real PST app only localized this question's data for Clark County (see data_processing/README.md's "Geographic scope").</p>`;
}

function countCard(question, jurisdiction, lon, lat, matchedAddress, pst, osm) {
  const pstBlock = !jurisdiction.pstHasQuestion
    ? unavailableCard(question, jurisdiction)
    : `<div class="answer">${escapeHtml(pst.answer)}</div><p>${pst.matched.length} feature(s) within ${question.bufferMiles} mi.</p>`;

  const osmBlock = `<div class="answer">${escapeHtml(osm.answer)}</div><p>${osm.matched.length} feature(s) within ${question.bufferMiles} mi.</p>`;

  return `
    <div class="result-card">
      <h3>${question.code} – ${question.label}</h3>
      <p>Matched address: <strong>${escapeHtml(matchedAddress)}</strong> (${lat.toFixed(5)}, ${lon.toFixed(5)}) &mdash; buffer ${question.bufferMiles} mi</p>
      <div class="result-columns">
        <div><h4>PST answer</h4>${pstBlock}</div>
        <div><h4>OSM-derived answer</h4>${osmBlock}</div>
      </div>
      <div class="legend"><span class="matched">within buffer</span><span class="unmatched">nearby, outside buffer</span></div>
    </div>`;
}

function landUseLegend(classBreaks) {
  if (!classBreaks || classBreaks.length === 0) return "";
  const swatches = classBreaks
    .map(
      (b) =>
        `<span class="swatch"><i style="background:${rgba(b.color)}"></i>${escapeHtml(b.label.trim())}</span>`
    )
    .join("");
  return `<div class="land-use-legend"><strong>EPA diversity index scale (0 = single-use, 10 = balanced jobs/housing mix):</strong><div class="swatches">${swatches}</div></div>`;
}

function landUseRegionTable(matched, classBreaks) {
  if (!matched || matched.length === 0) return "";
  const rows = matched
    .slice()
    .sort((a, b) => b.areaSqMiles - a.areaSqMiles)
    .map((m) => {
      const color = colorForClassBreak(m.index, classBreaks);
      return `<tr style="background:${color ? rgba(color, 0.25) : "transparent"}"><td>${escapeHtml(m.geoid)}</td><td>${fmt(
        m.index
      )}</td><td>${fmt(m.areaSqMiles, 4)} sq mi</td></tr>`;
    })
    .join("");
  return `<table class="breakdown"><thead><tr><th>Block group</th><th>Index (0-10)</th><th>Area in project area</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function landUseCard(question, jurisdiction, lon, lat, matchedAddress, pst, osm, pointCount, classBreaks) {
  const answerColor = pst.weightedAverage == null ? null : colorForClassBreak(pst.weightedAverage, classBreaks);
  const answerStyle = answerColor
    ? ` style="background:${rgba(answerColor)};color:${readableTextColor(answerColor)};padding:4px 10px;border-radius:6px;display:inline-block;"`
    : "";
  const pstBlock = !jurisdiction.pstHasQuestion
    ? unavailableCard(question, jurisdiction)
    : pst.weightedAverage == null
    ? `<p class="unavailable">No EPA block group intersects the drawn project area.</p>`
    : `<div class="answer"${answerStyle}>${escapeHtml(pst.answer)}</div>
       <p>Weighted average index: <strong>${fmt(pst.weightedAverage)} / 10</strong>. Each block group below is weighted by
       how much of its area falls inside the drawn project area, then averaged across all ${pst.regionCount} intersecting
       block group(s). Source: <a href="https://epa.maps.arcgis.com/home/webmap/viewer.html?webmap=137d4e512249480c980e00807562da10" target="_blank" rel="noopener">EPA Smart Location Database / Layer 7 — Land Use Diversity (D2B_E8MIXA)</a>, jobs-to-housing
       entropy.</p>
       ${landUseRegionTable(pst.matched, classBreaks)}
       ${landUseLegend(classBreaks)}`;

  const osmRows = osm.categories
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.category)}</td><td>${fmt(c.areaSqMiles, 4)} sq mi</td><td>${fmt(c.share * 100, 1)}%</td></tr>`
    )
    .join("");
  const osmBlock =
    osm.entropyNats == null
      ? `<p class="unavailable">No OSM landuse polygon intersects the drawn project area.</p>`
      : `<p>Shannon entropy of landuse-category area: <strong>${fmt(osm.entropyNats, 3)} nats</strong> across ${osm.categories.length} categor${
          osm.categories.length === 1 ? "y" : "ies"
        }.</p>
         <table class="breakdown"><thead><tr><th>Landuse</th><th>Area</th><th>Share</th></tr></thead><tbody>${osmRows}</tbody></table>`;

  return `
    <div class="result-card">
      <h3>${question.code} – ${question.label}</h3>
      <p>Matched address: <strong>${escapeHtml(matchedAddress)}</strong> (${lat.toFixed(5)}, ${lon.toFixed(5)}) &mdash; hand-drawn project area, ${pointCount} point(s)</p>
      <div class="result-columns">
        <div><h4>PST answer (EPA jobs/housing entropy)</h4>${pstBlock}</div>
        <div><h4>OSM-derived (landuse-category mix)</h4>${osmBlock}</div>
      </div>
    </div>`;
}

// -- land-use drawing mode ----------------------------------------------------
// Mirrors LandUseDiversityDrawingWidget's state machine: click to add
// points, Undo/Finish while drawing, Calculate/Clear once finished.

function resetDrawing() {
  drawState = null;
  drawControlsEl.hidden = true;
  layerPst.clearLayers();
  layerOsm.clearLayers();
  resultsEl.innerHTML = "";
}

function redrawDrawingPreview() {
  layerPst.clearLayers();
  layerOsm.clearLayers();
  renderDrawPreview(layerPst, drawState.points, [drawState.lon, drawState.lat]);
  renderDrawPreview(layerOsm, drawState.points, [drawState.lon, drawState.lat]);
  drawPointCountEl.textContent = String(drawState.points.length);
  drawUndoBtn.disabled = drawState.points.length === 0;
  drawFinishBtn.disabled = drawState.points.length < 2;
  drawCalculateBtn.disabled = drawState.points.length < 2;
  if (drawState.active) {
    drawInstructionsEl.textContent =
      'Click either map to add a point to the project-area outline. Press "Finish Drawing" once you have at least 2 points.';
    drawUndoBtn.hidden = false;
    drawFinishBtn.hidden = false;
    drawCalculateBtn.hidden = true;
  } else {
    drawInstructionsEl.textContent = 'Drawing finished. Press "Calculate Diversity Index", or "Clear & Restart" to redraw.';
    drawUndoBtn.hidden = true;
    drawFinishBtn.hidden = true;
    drawCalculateBtn.hidden = false;
  }
}

// How close (in miles) a new click must be to snap to an existing point --
// same threshold and purpose as the Dart widget's own snapping: lets the
// user visibly close the polygon without pixel-perfect clicking.
const SNAP_THRESHOLD_MILES = 0.01;

function addDrawPoint(lon, lat) {
  if (!drawState || !drawState.active) return;
  let snapped = [lon, lat];
  if (drawState.points.length > 0) {
    const [lonToMiles, latToMiles] = GeoUtils.milesPerDegree(lat);
    for (const existing of drawState.points) {
      const dx = (lon - existing[0]) * lonToMiles;
      const dy = (lat - existing[1]) * latToMiles;
      if (Math.sqrt(dx * dx + dy * dy) < SNAP_THRESHOLD_MILES) {
        snapped = existing;
        break;
      }
    }
  }
  drawState.points.push(snapped);
  redrawDrawingPreview();
}

mapPst.on("click", (e) => addDrawPoint(e.latlng.lng, e.latlng.lat));
mapOsm.on("click", (e) => addDrawPoint(e.latlng.lng, e.latlng.lat));

drawUndoBtn.addEventListener("click", () => {
  if (!drawState || drawState.points.length === 0) return;
  drawState.points.pop();
  redrawDrawingPreview();
});

drawFinishBtn.addEventListener("click", () => {
  if (!drawState || drawState.points.length < 2) return;
  drawState.active = false;
  redrawDrawingPreview();
});

drawClearBtn.addEventListener("click", () => {
  if (!drawState) return;
  drawState.points = [];
  drawState.active = true;
  resultsEl.innerHTML = "";
  redrawDrawingPreview();
});

drawCalculateBtn.addEventListener("click", async () => {
  if (!drawState || drawState.points.length < 2) return;
  drawCalculateBtn.disabled = true;
  setStatus("Calculating…");
  try {
    const ring = [...drawState.points, drawState.points[0]]; // close the ring, same as the Dart widget
    const { jurisdiction, question, lon, lat, matchedAddress } = drawState;

    const osmFeatures = await loadOsm(jurisdiction.osmPrefix, "landuse");
    const osm = calcOsmLandUseMix(osmFeatures, ring);

    let pst = { weightedAverage: null, regionCount: 0, answer: null, matched: [] };
    let classBreaks = [];
    if (jurisdiction.pstHasQuestion) {
      const regions = await loadPstLandUse(jurisdiction.geoidPrefix);
      pst = calcPstLandUseDiversity(regions, ring);
      classBreaks = await loadPstLandUseClassBreaks();
    }

    layerPst.clearLayers();
    layerOsm.clearLayers();
    // PST: region fills first, then the blue project-area outline on top --
    // same order and colors as land_use_diversity_map_widget.dart's result
    // map. OSM keeps the red drawing-preview style (no PST-side equivalent
    // to match there).
    renderColoredPolygons(
      layerPst,
      pst.matched.map((m) => ({
        coords: m.clipped,
        fillColor: rgba(colorForClassBreak(m.index, classBreaks)),
        name: `${m.geoid}: index ${fmt(m.index)} / 10`,
      }))
    );
    renderSelectedProjectArea(layerPst, drawState.points, [lon, lat]);
    renderDrawPreview(layerOsm, drawState.points, [lon, lat]);
    renderFeatures(
      layerOsm,
      osm.matched.map((m) => ({ geomType: "polygon", coords: m.clipped, matched: true, name: m.category }))
    );

    resultsEl.innerHTML = landUseCard(question, jurisdiction, lon, lat, matchedAddress, pst, osm, drawState.points.length, classBreaks);
    setStatus(`Done — matched "${matchedAddress}".`);
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  } finally {
    drawCalculateBtn.disabled = false;
  }
});

// -- main compare flow --------------------------------------------------------

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const jurisdictionKey = jurisdictionSelect.value;
  const questionKey = questionSelect.value;
  const jurisdiction = JURISDICTIONS[jurisdictionKey];
  const question = QUESTIONS[questionKey];
  const address = addressInput.value.trim();
  if (!address) {
    setStatus("Enter an address first.", true);
    return;
  }

  compareBtn.disabled = true;
  resetDrawing();
  setStatus("Geocoding address…");

  try {
    const { lon, lat, matchedAddress } = await geocodeAddress(address);
    mapPst.setView([lat, lon], 16);
    mapOsm.setView([lat, lon], 16);

    jurisdiction.pstHasQuestion = question.pstAvailable[jurisdictionKey];

    if (question.kind === "land_use") {
      drawState = { points: [], active: true, lon, lat, matchedAddress, jurisdiction, question };
      drawControlsEl.hidden = false;
      redrawDrawingPreview();
      setStatus(`Geocoded "${matchedAddress}" — now draw the project area.`);
      return;
    }

    setStatus("Loading datasets…");
    let pst = { matched: [], nearby: [] };
    let pstNormalize = () => [];
    if (jurisdiction.pstHasQuestion) {
      if (questionKey === "schools") {
        const rings = await loadPstSchools();
        pst = countPolygonsWithin(rings, lon, lat, question.bufferMiles);
        pstNormalize = normalizePstPolygon;
      } else if (questionKey === "parks") {
        const rings = await loadPstParks();
        pst = countPolygonsWithin(rings, lon, lat, question.bufferMiles);
        pstNormalize = normalizePstPolygon;
      } else if (questionKey === "bus_stops") {
        const points = await loadPstBusStops();
        pst = countPointsWithin(points, lon, lat, question.bufferMiles);
        pstNormalize = normalizePstPoint;
      } else if (questionKey === "bike_lanes") {
        const lines = await loadPstBikeLanes();
        pst = countLinesWithin(lines, lon, lat, question.bufferMiles);
        pstNormalize = normalizePstLine;
      }
    }
    pst.answer = jurisdiction.pstHasQuestion ? question.bucket(pst.matched.length) : null;

    const osmFeatures = await loadOsm(jurisdiction.osmPrefix, questionKey);
    let osm;
    if (question.kind === "area_or_point") osm = countGeoJsonAreaOrPointWithin(osmFeatures, lon, lat, question.bufferMiles);
    else if (question.kind === "point") osm = countGeoJsonPointsWithin(osmFeatures, lon, lat, question.bufferMiles);
    else osm = countGeoJsonLinesWithin(osmFeatures, lon, lat, question.bufferMiles);
    osm.answer = question.bucket(osm.matched.length);

    const buffer = GeoUtils.circlePolygon(lon, lat, question.bufferMiles);
    renderBuffer(layerPst, buffer, lon, lat);
    renderBuffer(layerOsm, buffer, lon, lat);
    if (jurisdiction.pstHasQuestion) {
      const matchedSet = new Set(pst.matched);
      renderFeatures(layerPst, pst.nearby.map((item) => pstNormalize(item, matchedSet)));
    }
    const osmMatchedSet = new Set(osm.matched);
    renderFeatures(layerOsm, osm.nearby.map((item) => normalizeOsmFeature(item, osmMatchedSet)).filter(Boolean));

    resultsEl.innerHTML = countCard(question, jurisdiction, lon, lat, matchedAddress, pst, osm);
    setStatus(`Done — matched "${matchedAddress}".`);
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  } finally {
    compareBtn.disabled = false;
  }
});
