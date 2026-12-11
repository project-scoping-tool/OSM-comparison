// Leaflet wiring: map creation, two-way pan/zoom sync, and rendering
// normalized features (see app.js for how PST/OSM data gets normalized).
// All our stored coordinates are [lon, lat]; Leaflet wants [lat, lon], so
// every draw call here flips them right before handing off to Leaflet.

function createMap(divId, center, zoom) {
  const map = L.map(divId, { center: [center[1], center[0]], zoom, zoomControl: true });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  return map;
}

// Bidirectional view sync, guarded against feedback loops.
function syncMaps(mapA, mapB) {
  let syncing = false;
  function mirror(src, dst) {
    src.on("move zoom", () => {
      if (syncing) return;
      syncing = true;
      dst.setView(src.getCenter(), src.getZoom(), { animate: false });
      syncing = false;
    });
  }
  mirror(mapA, mapB);
  mirror(mapB, mapA);
}

function flip(ring) {
  return ring.map(([lon, lat]) => [lat, lon]);
}

const MATCHED_STYLE = { color: "#d7263d", weight: 3, fillColor: "#d7263d", fillOpacity: 0.35 };
const UNMATCHED_STYLE = { color: "#2b6cb0", weight: 1, fillColor: "#2b6cb0", fillOpacity: 0.12 };
const BUFFER_STYLE = { color: "#333", weight: 2, dashArray: "6 4", fill: false };

// `features`: array of { geomType: 'point'|'polygon'|'line', coords, matched, name }
function renderFeatures(group, features) {
  for (const f of features) {
    const style = f.matched ? MATCHED_STYLE : UNMATCHED_STYLE;
    let layer;
    if (f.geomType === "point") {
      const [lon, lat] = f.coords;
      layer = L.circleMarker([lat, lon], { radius: f.matched ? 7 : 4, ...style });
    } else if (f.geomType === "polygon") {
      layer = L.polygon(flip(f.coords), style);
    } else if (f.geomType === "line") {
      layer = L.polyline(flip(f.coords), { color: style.color, weight: f.matched ? 4 : 2 });
    } else {
      continue;
    }
    if (f.name) layer.bindTooltip(f.name);
    layer.addTo(group);
  }
}

// Land Use Diversity's PST regions, each tinted by its own diversity-index
// class-break color -- mirrors the real map widget's per-region polygon
// fill (0.70 opacity, same as `land_use_diversity_map_widget.dart`) instead
// of the flat matched/unmatched red-vs-blue scheme `renderFeatures` uses
// for the other 4 questions.
// `polys`: array of { coords, fillColor: 'rgba(...)', name }.
function renderColoredPolygons(group, polys) {
  for (const p of polys) {
    const layer = L.polygon(flip(p.coords), { color: "#333", weight: 1, fillColor: p.fillColor, fillOpacity: 0.7 });
    if (p.name) layer.bindTooltip(p.name);
    layer.addTo(group);
  }
}

// The finished project-area outline on the PST map, once Calculate has run.
// Matches lib/ui/land_use_diversity_map_widget.dart's own "Drawn polygon
// outline" layer exactly: fillColor Colors.blue.withOpacity(0.10),
// borderColor Colors.blue, borderStrokeWidth 3.0 (Material blue = #2196f3).
// That widget renders region fills first, then this outline on top, with
// no per-vertex numbering (vertex numbers are only shown in the separate
// drawing dialog, which uses red) -- call this after renderColoredPolygons
// so the border isn't covered by the region fills.
function renderSelectedProjectArea(group, points, addressLonLat) {
  if (points.length >= 2) {
    L.polygon(flip([...points, points[0]]), { color: "#2196f3", weight: 3, fillColor: "#2196f3", fillOpacity: 0.1 }).addTo(
      group
    );
  }
  if (addressLonLat) {
    L.marker([addressLonLat[1], addressLonLat[0]]).addTo(group);
  }
}

function renderBuffer(group, bufferRing, lon, lat) {
  L.polygon(flip(bufferRing), BUFFER_STYLE).addTo(group);
  L.marker([lat, lon]).addTo(group);
}

// Live drawing-in-progress preview: numbered vertex markers + connecting
// line + (once there are >=2 points) a filled polygon -- mirrors
// LandUseDiversityDrawingWidget's own PolygonLayer/PolylineLayer/MarkerLayer.
// `points`: array of [lon, lat].
function renderDrawPreview(group, points, addressLonLat) {
  if (points.length >= 2) {
    L.polygon(flip(points), { color: "#b91c1c", weight: 2.5, fillColor: "#b91c1c", fillOpacity: 0.15 }).addTo(group);
  }
  if (points.length >= 1) {
    L.polyline(flip(points), { color: "#7f1d1d", weight: 3 }).addTo(group);
  }
  points.forEach(([lon, lat], i) => {
    L.marker([lat, lon], {
      icon: L.divIcon({
        className: "vertex-marker",
        html: `<div>${i + 1}</div>`,
        iconSize: [22, 22],
      }),
    }).addTo(group);
  });
  if (addressLonLat) {
    L.marker([addressLonLat[1], addressLonLat[0]]).addTo(group);
  }
}
