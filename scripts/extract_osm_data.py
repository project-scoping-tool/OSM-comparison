#!/usr/bin/env python3
"""Extracts the 5 PST-comparable feature categories from the Nevada OSM
extract (raw/nevada-latest.osm.pbf, downloaded from Geofabrik) for two
regions, and writes one GeoJSON FeatureCollection per (region, category)
into data/osm/.

Overpass API itself was unreachable from this environment (permanently
banned from the main instance, and every public mirror tried returned
errors or an empty/broken database at the time of writing) -- this reads
the same underlying OpenStreetMap data from a local file instead, via
pyosmium. Re-download raw/nevada-latest.osm.pbf from
https://download.geofabrik.de/north-america/us/nevada-latest.osm.pbf for
a fresher extract; everything below is deterministic given that file.

Regions (bounding boxes as south, west, north, east):
  - south_las_vegas: a southern Las Vegas Valley test area within Clark
    County (Enterprise / Spring Valley / Southern Highlands / Mountain's
    Edge) -- not an official boundary, chosen to keep the OSM-side extract
    small and demo-focused. The existing PST datasets this is compared
    against (assets/data/clark_county_*.json) cover all of Clark County
    regardless, so any Clark County address works against the PST side.
  - washoe_county: the full official Washoe County extent, matching the
    bounding box of the geoid=32031* block groups already in
    nevada_land_use_diversity.json (the one PST dataset that actually
    covers Washoe).

Categories and their OSM tag mapping (see each PST query service for the
methodology this mirrors):
  - schools      -> amenity=school               (Q8,  0.5 mi radius)
  - parks        -> leisure=park                 (Q9,  0.5 mi radius)
  - bus_stops    -> highway=bus_stop OR public_transport=platform (Q10, 0.25 mi)
  - bike_lanes   -> highway=cycleway, or any way tagged cycleway=lane/
                    track/shared_lane/opposite_lane (or cycleway:left/
                    right/both=same), or highway=path/footway with
                    bicycle=designated (shared-use path equivalent) (Q11, 0.25 mi)
  - landuse      -> landuse=*                    (Q6 proxy -- see README:
                    this is NOT the same metric as the EPA jobs/housing
                    entropy index PST actually uses for Q6, just the
                    closest thing OSM has)
"""
import json
import os
import sys

import osmium

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PBF_PATH = os.path.join(SCRIPT_DIR, "raw", "nevada-latest.osm.pbf")
OUT_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "data", "osm"))

REGIONS = {
    # Widened east to -114.90 (from an initial -115.05) after the smoke
    # test showed the PST placeholder example address itself (1250
    # American Pacific Dr, Henderson) at lon -115.041 fell just outside
    # the original box -- Henderson needed to be in-bounds, not just
    # Enterprise/Spring Valley/Southern Highlands/Mountain's Edge.
    "south_las_vegas": (35.95, -115.35, 36.20, -114.90),
    "washoe_county": (39.165514, -120.006486, 41.997482, -119.170565),
}

BIKE_CYCLEWAY_VALUES = {"lane", "track", "shared_lane", "opposite_lane", "opposite_track", "separate"}


def in_bbox(lat, lon, bbox):
    south, west, north, east = bbox
    return south <= lat <= north and west <= lon <= east


def way_is_bike_lane(tags):
    if tags.get("highway") == "cycleway":
        return True
    if tags.get("cycleway") in BIKE_CYCLEWAY_VALUES:
        return True
    for key in ("cycleway:left", "cycleway:right", "cycleway:both"):
        if tags.get(key) in BIKE_CYCLEWAY_VALUES:
            return True
    if tags.get("highway") in ("path", "footway") and tags.get("bicycle") == "designated":
        return True
    return False


class Extractor(osmium.SimpleHandler):
    """Collects raw (lat, lon) geometry for every tag of interest, in one
    pass over the file, without yet splitting by region -- region
    filtering happens afterward against each element's own geometry."""

    def __init__(self):
        super().__init__()
        self.schools = []       # (geom_type, coords, name)
        self.parks = []
        self.bus_stops = []     # points only
        self.bike_lanes = []    # lines only
        self.landuse = []       # polygons, tagged with landuse value

    def node(self, n):
        if not n.location.valid():
            return
        tags = n.tags
        lon, lat = n.location.lon, n.location.lat
        name = tags.get("name", "")
        if tags.get("amenity") == "school":
            self.schools.append(("Point", [[lon, lat]], name))
        if tags.get("leisure") == "park":
            self.parks.append(("Point", [[lon, lat]], name))
        if tags.get("highway") == "bus_stop" or tags.get("public_transport") == "platform":
            self.bus_stops.append((lon, lat, name))

    def way(self, w):
        tags = w.tags
        if not (tags.get("amenity") == "school" or tags.get("leisure") == "park" or way_is_bike_lane(tags) or "landuse" in tags):
            return
        coords = []
        for nref in w.nodes:
            if not nref.location.valid():
                return  # incomplete way (node outside this extract) -- skip
            coords.append([nref.location.lon, nref.location.lat])
        if len(coords) < 2:
            return
        name = tags.get("name", "")

        if tags.get("amenity") == "school":
            self.schools.append(("Polygon", coords, name))
        if tags.get("leisure") == "park":
            self.parks.append(("Polygon", coords, name))
        if way_is_bike_lane(tags):
            self.bike_lanes.append((coords, name))
        if "landuse" in tags:
            self.landuse.append((coords, tags.get("landuse"), name))


def centroid(coords):
    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    return sum(xs) / len(xs), sum(ys) / len(ys)


def write_geojson(path, features):
    with open(path, "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f)


def main():
    if not os.path.exists(PBF_PATH):
        sys.exit(f"Missing {PBF_PATH} -- download it first (see module docstring).")

    os.makedirs(OUT_DIR, exist_ok=True)

    print("Reading", PBF_PATH, "(one pass, this takes a minute)...")
    ex = Extractor()
    ex.apply_file(PBF_PATH, locations=True)
    print(
        f"Parsed: {len(ex.schools)} school features, {len(ex.parks)} park features, "
        f"{len(ex.bus_stops)} bus stop nodes, {len(ex.bike_lanes)} bike-lane ways, "
        f"{len(ex.landuse)} landuse ways (whole state, before region filtering)"
    )

    for region, bbox in REGIONS.items():
        print(f"-- {region} {bbox} --")

        schools = []
        for geom_type, coords, name in ex.schools:
            lon, lat = centroid(coords) if geom_type == "Polygon" else coords[0]
            if not in_bbox(lat, lon, bbox):
                continue
            geometry = (
                {"type": "Point", "coordinates": coords[0]}
                if geom_type == "Point"
                else {"type": "Polygon", "coordinates": [coords]}
            )
            schools.append({"type": "Feature", "properties": {"name": name}, "geometry": geometry})
        write_geojson(os.path.join(OUT_DIR, f"{region}_schools.geojson"), schools)

        parks = []
        for geom_type, coords, name in ex.parks:
            lon, lat = centroid(coords) if geom_type == "Polygon" else coords[0]
            if not in_bbox(lat, lon, bbox):
                continue
            geometry = (
                {"type": "Point", "coordinates": coords[0]}
                if geom_type == "Point"
                else {"type": "Polygon", "coordinates": [coords]}
            )
            parks.append({"type": "Feature", "properties": {"name": name}, "geometry": geometry})
        write_geojson(os.path.join(OUT_DIR, f"{region}_parks.geojson"), parks)

        bus_stops = []
        for lon, lat, name in ex.bus_stops:
            if not in_bbox(lat, lon, bbox):
                continue
            bus_stops.append(
                {
                    "type": "Feature",
                    "properties": {"name": name},
                    "geometry": {"type": "Point", "coordinates": [lon, lat]},
                }
            )
        write_geojson(os.path.join(OUT_DIR, f"{region}_bus_stops.geojson"), bus_stops)

        bike_lanes = []
        for coords, name in ex.bike_lanes:
            lon, lat = centroid(coords)
            if not in_bbox(lat, lon, bbox):
                continue
            bike_lanes.append(
                {
                    "type": "Feature",
                    "properties": {"name": name},
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )
        write_geojson(os.path.join(OUT_DIR, f"{region}_bike_lanes.geojson"), bike_lanes)

        landuse = []
        for coords, value, name in ex.landuse:
            lon, lat = centroid(coords)
            if not in_bbox(lat, lon, bbox):
                continue
            landuse.append(
                {
                    "type": "Feature",
                    "properties": {"landuse": value, "name": name},
                    "geometry": {"type": "Polygon", "coordinates": [coords]},
                }
            )
        write_geojson(os.path.join(OUT_DIR, f"{region}_landuse.geojson"), landuse)

        print(
            f"   schools={len(schools)} parks={len(parks)} bus_stops={len(bus_stops)} "
            f"bike_lanes={len(bike_lanes)} landuse={len(landuse)}"
        )

    print("Done ->", OUT_DIR)


if __name__ == "__main__":
    main()
