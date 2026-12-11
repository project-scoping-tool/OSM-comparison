// Geometry helpers, ported 1:1 from the PST Flutter app's
// lib/services/geo_utils.dart, so distances/areas are computed exactly the
// same way on both the PST-data and OSM-data sides of the comparison.
// Coordinates are always [lon, lat] degree pairs; distances are in miles.
const GeoUtils = (() => {
  function milesPerDegree(latDeg) {
    return [69.0 * Math.cos((latDeg * Math.PI) / 180.0), 69.0];
  }

  function deg2rad(deg) {
    return deg * (Math.PI / 180.0);
  }

  function distanceMilesHaversine(lon1, lat1, lon2, lat2) {
    const earthRadiusMiles = 3958.8;
    const dLat = deg2rad(lat2 - lat1);
    const dLon = deg2rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusMiles * c;
  }

  // ring: array of [lon, lat]; does not need to be explicitly closed.
  function pointInPolygon(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function distanceMilesToSegment(px, py, ax, ay, bx, by, lonToMiles, latToMiles) {
    const pxM = px * lonToMiles, pyM = py * latToMiles;
    const axM = ax * lonToMiles, ayM = ay * latToMiles;
    const bxM = bx * lonToMiles, byM = by * latToMiles;
    const dx = bxM - axM, dy = byM - ayM;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) {
      const ex = pxM - axM, ey = pyM - ayM;
      return Math.sqrt(ex * ex + ey * ey);
    }
    let t = ((pxM - axM) * dx + (pyM - ayM) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const cx = axM + t * dx, cy = ayM + t * dy;
    const ex = pxM - cx, ey = pyM - cy;
    return Math.sqrt(ex * ex + ey * ey);
  }

  function distanceMilesToPolyline(lon, lat, pts) {
    if (pts.length < 2) return Infinity;
    const avgLat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const [lonToMiles, latToMiles] = milesPerDegree(avgLat);
    let minDist = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = distanceMilesToSegment(lon, lat, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], lonToMiles, latToMiles);
      if (d < minDist) minDist = d;
    }
    return minDist;
  }

  // 0 if the point is inside the ring, otherwise distance to nearest edge.
  function distanceMilesToPolygon(lon, lat, ring) {
    if (ring.length < 3) return Infinity;
    if (pointInPolygon(lon, lat, ring)) return 0.0;
    const closed = [...ring, ring[0]];
    return distanceMilesToPolyline(lon, lat, closed);
  }

  // Shoelace formula -> sq miles, same equirectangular approximation as the
  // Dart implementation (valid at ~36N).
  function polygonAreaSqMiles(poly) {
    if (poly.length < 3) return 0.0;
    let sum = 0.0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      sum += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1];
    }
    return (Math.abs(sum) / 2.0) * 69.0 * 55.0;
  }

  function side(p, a, b) {
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0;
  }

  function intersect(a, b, c, d) {
    const a1 = b[1] - a[1], b1 = a[0] - b[0], c1 = a1 * a[0] + b1 * a[1];
    const a2 = d[1] - c[1], b2 = c[0] - d[0], c2 = a2 * c[0] + b2 * c[1];
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-10) return a;
    return [(b2 * c1 - b1 * c2) / det, (a1 * c2 - a2 * c1) / det];
  }

  // Sutherland-Hodgman clip of `subject` (any simple polygon) by convex
  // polygon `clip`. `clip` must be closed (first point === last point).
  function clipPolygon(subject, clip) {
    if (subject.length === 0 || clip.length === 0) return subject;
    let output = subject.slice();
    const n = clip.length;
    for (let i = 0; i < n - 1; i++) {
      if (output.length === 0) return [];
      const a = clip[i], b = clip[i + 1];
      const input = output;
      output = [];
      for (let j = 0; j < input.length; j++) {
        const cur = input[j];
        const prev = input[(j + input.length - 1) % input.length];
        const curIn = side(cur, a, b);
        const prevIn = side(prev, a, b);
        if (curIn) {
          if (!prevIn) output.push(intersect(prev, cur, a, b));
          output.push(cur);
        } else if (prevIn) {
          output.push(intersect(prev, cur, a, b));
        }
      }
    }
    return output;
  }

  // Grid-sampling fallback for estimating the intersection area of two
  // polygons when Sutherland-Hodgman clipping is unreliable (clipPolygon
  // assumes a convex clip polygon; a hand-drawn one often isn't).
  function estimateIntersectionAreaSqMiles(polyA, polyB) {
    if (polyA.length < 3 || polyB.length < 3) return 0.0;

    const bounds = (poly) => {
      let minX = poly[0][0], maxX = poly[0][0], minY = poly[0][1], maxY = poly[0][1];
      for (const p of poly) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      return [minX, maxX, minY, maxY];
    };
    const [aMinX, aMaxX, aMinY, aMaxY] = bounds(polyA);
    const [bMinX, bMaxX, bMinY, bMaxY] = bounds(polyB);
    const minX = Math.max(aMinX, bMinX), maxX = Math.min(aMaxX, bMaxX);
    const minY = Math.max(aMinY, bMinY), maxY = Math.min(aMaxY, bMaxY);
    if (minX >= maxX || minY >= maxY) return 0.0;

    const gridN = 50;
    let inside = 0;
    const dx = (maxX - minX) / gridN;
    const dy = (maxY - minY) / gridN;
    for (let ix = 0; ix < gridN; ix++) {
      for (let iy = 0; iy < gridN; iy++) {
        const x = minX + (ix + 0.5) * dx;
        const y = minY + (iy + 0.5) * dy;
        if (pointInPolygon(x, y, polyA) && pointInPolygon(x, y, polyB)) inside++;
      }
    }
    return inside * (dx * 69.0) * (dy * 55.0);
  }

  // True if any vertex of `a` falls inside `b` or vice versa, or any edge
  // of one crosses any edge of the other -- a robust intersection test
  // that (unlike clipPolygon) doesn't assume either polygon is convex.
  function polygonsIntersect(a, b) {
    for (const p of a) if (pointInPolygon(p[0], p[1], b)) return true;
    for (const p of b) if (pointInPolygon(p[0], p[1], a)) return true;
    for (let i = 0; i < a.length - 1; i++) {
      for (let j = 0; j < b.length - 1; j++) {
        if (segmentsIntersect(a[i], a[i + 1], b[j], b[j + 1])) return true;
      }
    }
    return false;
  }

  function segmentsIntersect(p1, p2, p3, p4) {
    const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const d1 = cross(p3, p4, p1);
    const d2 = cross(p3, p4, p2);
    const d3 = cross(p1, p2, p3);
    const d4 = cross(p1, p2, p4);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }

  // Regular n-gon approximating a circle of `radiusMiles` around
  // (lon, lat), closed (first point repeated at the end) -- stands in for
  // the hand-drawn "project area" polygon the real app lets you draw, since
  // this tool only takes an address.
  function circlePolygon(lon, lat, radiusMiles, segments = 48) {
    const [lonToMiles, latToMiles] = milesPerDegree(lat);
    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const theta = (2 * Math.PI * i) / segments;
      const dx = radiusMiles * Math.cos(theta);
      const dy = radiusMiles * Math.sin(theta);
      pts.push([lon + dx / lonToMiles, lat + dy / latToMiles]);
    }
    return pts;
  }

  return {
    distanceMilesHaversine,
    pointInPolygon,
    distanceMilesToPolyline,
    distanceMilesToPolygon,
    polygonAreaSqMiles,
    clipPolygon,
    circlePolygon,
    estimateIntersectionAreaSqMiles,
    polygonsIntersect,
    segmentsIntersect,
    milesPerDegree,
  };
})();
