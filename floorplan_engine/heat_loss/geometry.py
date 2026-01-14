from __future__ import annotations

from dataclasses import dataclass

from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union


def poly_from_ring(ring: list[tuple[float, float]]) -> Polygon:
    # Shapely tolerates repeated first point; but we normalize.
    if not ring or len(ring) < 3:
        raise ValueError("polygon ring must have >= 3 points")
    if ring[0] == ring[-1]:
        coords = ring
    else:
        coords = ring + [ring[0]]
    p = Polygon(coords)
    # Clean self intersections.
    try:
        p = p.buffer(0)
    except Exception:
        pass
    return p


def safe_union(polys: list[Polygon]):
    src = [p for p in polys if p is not None and not p.is_empty]
    if not src:
        return None
    u = unary_union(src)
    try:
        u = u.buffer(0)
    except Exception:
        pass
    return u


def exterior_boundary_lines(poly) -> LineString:
    # Return a LineString of the exterior ring. Courtyard holes are handled
    # separately by iterating interiors.
    if poly is None or poly.is_empty:
        return LineString([])
    return LineString(list(poly.exterior.coords))


def interiors_boundary_lines(poly) -> list[LineString]:
    if poly is None or poly.is_empty:
        return []
    out: list[LineString] = []
    for ring in getattr(poly, "interiors", []) or []:
        out.append(LineString(list(ring.coords)))
    return out


@dataclass(frozen=True)
class OverlapAreas:
    roof_area: float
    floor_internal_area: float
    exposed_floor_area: float


def classify_horizontal_exposure(
    footprint,
    above_footprint,
    below_footprint,
    *,
    sliver_area_m2: float,
    overlap_buffer_m: float,
):
    """Classify a storey's horizontal surfaces using overlap with above/below.

- roof exposure = footprint - above
- internal floor = footprint ∩ below
- exposed underside = footprint - below (unless ground contact says otherwise)

`overlap_buffer_m` is used to soften tiny misalignments.
"""
    if footprint is None or footprint.is_empty:
        return OverlapAreas(roof_area=0.0, floor_internal_area=0.0, exposed_floor_area=0.0)

    fp = footprint
    ab = above_footprint
    bl = below_footprint

    if overlap_buffer_m > 0:
        # Expand overlaps a touch so we don't create tiny false roof/exposed bands.
        if ab is not None and not ab.is_empty:
            ab = ab.buffer(overlap_buffer_m)
        if bl is not None and not bl.is_empty:
            bl = bl.buffer(overlap_buffer_m)

    # Roof: regions without a storey above
    if ab is None or ab.is_empty:
        roof = fp
    else:
        roof = fp.difference(ab)

    # Exposed underside: regions without a storey below
    if bl is None or bl.is_empty:
        exposed = fp
        internal_floor = fp.intersection(fp.buffer(0).difference(fp))  # empty
        internal_floor = internal_floor  # keep type
    else:
        exposed = fp.difference(bl)
        internal_floor = fp.intersection(bl)

    # Clean and ignore slivers
    out_roof = float(getattr(roof, "area", 0.0) or 0.0)
    out_exposed = float(getattr(exposed, "area", 0.0) or 0.0)
    out_internal = float(getattr(internal_floor, "area", 0.0) or 0.0)

    if out_roof < sliver_area_m2:
        out_roof = 0.0
    if out_exposed < sliver_area_m2:
        out_exposed = 0.0

    return OverlapAreas(roof_area=out_roof, floor_internal_area=out_internal, exposed_floor_area=out_exposed)
