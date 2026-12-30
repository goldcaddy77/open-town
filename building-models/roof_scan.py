#!/usr/bin/env python3
"""Read each roof from the laser scan and write the roof-scan pack's data file. No AI.

  python roof_scan.py buildings.json points.npy out/roofs.geojson

buildings.json: a list of {"id", "ring": [[x, y], ...], "lonlat": [lon, lat]}, the ring in the same metre frame as
the points and lonlat a point inside the building. points.npy: rows of x, y, z, class (6 = building, 2 = ground).

Claims only what is clear. A roof is `gable` when two big planes slope away from one ridge, `flat` when one big plane
is level. Hip, gambrel, mansard and anything unclear get no shape and no ridge, so the engine keeps its estimate and
the page says estimated. Heights come from the scan when there are enough roof points and enough ground points
just around the footprint to read them from, since statewide outlines have none. The output belongs in a private pack, never in this repository.
"""

import json, sys
import numpy as np
from shapely.geometry import Polygon
import shapely
from survey import planes

LEVEL = 0.06  # rise over run below which a plane is flat (about 3.5 degrees)
STEEP = 0.2  # a gable plane rises at least this much (about 11 degrees)
SHARE = 0.7  # the planes named must hold this share of the points the planes explain
OPPOSED = 25  # degrees either side of straight opposite (the two falls must be this near 180 apart)
MIN_POINTS = 60  # fewer roof points than this and nothing is read
END_SHARE = 0.05  # any other steep plane this big (a hip's end) rules a gable out
FOOT = 0.3048  # survey.planes works in feet; the points here are metres
GROUND_RING = 4.0  # metres around the footprint where ground points set the base elevation
MIN_GROUND = 10  # fewer ground points than this and no base elevation is claimed
MIN_ROOF_AREA = 20  # square metres of footprint under which an outbuilding is left alone


def roof_height(roof, ground):
    """(eave, top, base) as metres above sea level: the low and high ends of the roof points, and the median
    height of the ground points around the building (None when there are too few of them)."""
    if len(roof) < MIN_POINTS:
        return None
    eave, top = np.percentile(roof[:, 2], [5, 99])
    base = None
    if ground is not None and len(ground) >= MIN_GROUND:
        base = round(float(np.median(ground[:, 2])), 2)
    return round(float(eave), 2), round(float(top), 2), base


def read_shape(roof):
    """('gable', bearing) or ('flat', None) when the scan is clear; None otherwise."""
    if len(roof) < MIN_POINTS:
        return None
    pl, free = planes(roof / FOOT)  # feet, as the fitter's thresholds are
    explained = sum(len(j) for _, j in pl)
    if not pl or explained < 0.5 * len(roof):
        return None
    big = [(c, len(j)) for c, j in pl if len(j) >= 0.15 * explained]
    slope = lambda c: float(np.hypot(c[0], c[1]))
    if all(slope(c) < LEVEL for c, _ in big):
        return ("flat", None) if sum(n for _, n in big) >= SHARE * explained else None
    steep = [(c, len(j)) for c, j in pl if slope(c) >= STEEP and len(j) >= END_SHARE * explained]
    if len(steep) != 2 or len(big) > 3:
        return None  # three or four slopes is a hip (small end planes count); leave it
    (a, na), (b, nb) = steep
    if min(na, nb) < 0.15 * explained:
        return None
    if na + nb < SHARE * explained:
        return None
    # each plane falls away from its gradient; a gable's two fall in opposite directions
    ua, ub = -a[:2] / slope(a), -b[:2] / slope(b)
    if float(ua @ ub) > -np.cos(np.radians(OPPOSED)):
        return None
    axis = ua - ub  # along the fall, so the ridge is square to it
    bearing = np.degrees(np.arctan2(-axis[1], axis[0])) % 180  # clockwise from north, 0 to 180
    return "gable", round(float(bearing), 1)


def read_building(b, P):
    g = Polygon(b["ring"])
    if g.area < MIN_ROOF_AREA:
        return None
    inside = shapely.contains_xy(g.buffer(-0.3), P[:, 0], P[:, 1])
    roof = P[inside & (P[:, 3] == 6)][:, :3]
    props = {"building": b["id"]}
    xy = P[:, :2]
    near = shapely.contains_xy(g.buffer(GROUND_RING), xy[:, 0], xy[:, 1]) & ~shapely.contains_xy(g, xy[:, 0], xy[:, 1])
    h = roof_height(roof, P[near & (P[:, 3] == 2)][:, :3])
    if h and h[2] is not None:  # elevations above sea level mean nothing without a ground level to read them from
        props["eave_elevation_m"], props["top_elevation_m"], props["base_elevation_m"] = h
    s = read_shape(roof)
    if s:
        props["form"] = s[0]
        if s[1] is not None:
            props["ridge_bearing_deg"] = s[1]
    if len(props) == 1:
        return None
    return {"type": "Feature", "properties": props, "geometry": {"type": "Point", "coordinates": b["lonlat"]}}


def main(buildings, points, out):
    with open(buildings) as f:
        B = json.load(f)
    P = np.load(points)
    feats = [f for f in (read_building(b, P) for b in B) if f]
    with open(out, "w") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f)
    print(f"{len(feats)} of {len(B)} buildings read; {sum('form' in f['properties'] for f in feats)} with a shape")


if __name__ == "__main__":
    main(*sys.argv[1:4])
