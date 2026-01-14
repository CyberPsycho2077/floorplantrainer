from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from shapely.geometry import GeometryCollection, LineString, MultiLineString, mapping
from shapely.ops import linemerge, unary_union


@dataclass(frozen=True)
class GeometryResult:
    wall_polygon: Any


def edges_to_lines(points_xy: np.ndarray, edges: list[tuple[int, int]]) -> list[LineString]:
    lines: list[LineString] = []
    for a, b in edges:
        p0 = points_xy[int(a)]
        p1 = points_xy[int(b)]
        lines.append(LineString([(float(p0[0]), float(p0[1])), (float(p1[0]), float(p1[1]))]))
    return lines


def _extract_lines(geom) -> list[LineString]:
    if geom is None:
        return []
    gt = getattr(geom, "geom_type", None)
    if gt == "LineString":
        return [geom]
    if gt == "MultiLineString":
        return [g for g in geom.geoms if not g.is_empty]
    if gt == "GeometryCollection":
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(_extract_lines(g))
        return out
    return []


def _rot_xy(xy: np.ndarray, theta_rad: float) -> np.ndarray:
    c = float(np.cos(theta_rad))
    s = float(np.sin(theta_rad))
    R = np.array([[c, -s], [s, c]], dtype=np.float32)
    return (xy.astype(np.float32) @ R.T).astype(np.float32)


def _cluster_1d(values: np.ndarray, tol: float) -> tuple[np.ndarray, np.ndarray]:
    """Cluster 1D values by single-linkage with max gap <= tol.

    Returns (centers, assignment_indices).
    - centers: K values
    - assignment_indices: len(values) ints mapping each input to a center index
    """
    v = values.astype(np.float32).copy()
    order = np.argsort(v)
    centers: list[float] = []
    assign = np.empty((v.shape[0],), dtype=np.int32)

    if v.size == 0:
        return np.asarray([], dtype=np.float32), assign

    cur = [int(order[0])]
    for oi in order[1:]:
        oi = int(oi)
        if abs(float(v[oi]) - float(v[cur[-1]])) <= tol:
            cur.append(oi)
        else:
            center = float(np.median(v[np.asarray(cur, dtype=np.int32)]))
            k = len(centers)
            centers.append(center)
            assign[np.asarray(cur, dtype=np.int32)] = k
            cur = [oi]

    center = float(np.median(v[np.asarray(cur, dtype=np.int32)]))
    k = len(centers)
    centers.append(center)
    assign[np.asarray(cur, dtype=np.int32)] = k

    return np.asarray(centers, dtype=np.float32), assign


def _snap_lines_manhattan(lines: list[LineString], *, theta_deg: float, tol: float) -> list[LineString]:
    """Snap line endpoints onto clustered x/y gridlines in Manhattan space."""
    if not lines:
        return []
    tol = float(max(0.0, tol))
    if tol <= 0.0:
        return lines

    # Extract endpoints
    pts = []
    idx = []  # (line_i, end_j)
    for li, ln in enumerate(lines):
        coords = list(ln.coords)
        if len(coords) < 2:
            continue
        a = coords[0]
        b = coords[-1]
        pts.append([float(a[0]), float(a[1])])
        idx.append((li, 0))
        pts.append([float(b[0]), float(b[1])])
        idx.append((li, 1))

    if not pts:
        return lines

    pts_xy = np.asarray(pts, dtype=np.float32)
    theta = float(np.deg2rad(theta_deg))
    pr = _rot_xy(pts_xy, -theta)

    xs, x_assign = _cluster_1d(pr[:, 0], tol)
    ys, y_assign = _cluster_1d(pr[:, 1], tol)

    pr2 = pr.copy()
    pr2[:, 0] = xs[x_assign]
    pr2[:, 1] = ys[y_assign]
    pts2 = _rot_xy(pr2, theta)

    # Rebuild lines with snapped endpoints
    out: list[LineString] = []
    ep_map: dict[tuple[int, int], tuple[float, float]] = {}
    for k, (li, ej) in enumerate(idx):
        ep_map[(int(li), int(ej))] = (float(pts2[k, 0]), float(pts2[k, 1]))

    for li, ln in enumerate(lines):
        coords = list(ln.coords)
        if len(coords) < 2:
            continue
        a = ep_map.get((li, 0), (float(coords[0][0]), float(coords[0][1])))
        b = ep_map.get((li, 1), (float(coords[-1][0]), float(coords[-1][1])))
        if abs(a[0] - b[0]) < 1e-6 and abs(a[1] - b[1]) < 1e-6:
            continue
        out.append(LineString([a, b]))

    return out


def buffer_walls(
    lines: list[LineString],
    half_thickness_px: float,
    *,
    snap_tol: float = 0.0,
    theta_deg: float = 0.0,
):
    """Buffer wall centerlines into a solid wall polygon.

    Key: treat the centerlines as a single geometric network.
    - Snap near-miss vertices (tolerance) so intended junctions meet.
    - Node the linework so intersections become explicit vertices.
    - Merge collinear runs.
    - Buffer once on the whole network.
    """
    src = [ln for ln in lines if ln is not None and not ln.is_empty]
    if not src:
        return None

    tol = float(max(0.0, snap_tol))

    # Manhattan-aware snapping of endpoints onto shared x/y gridlines.
    # This fixes many corner gaps that are not simple degree-1 endpoint problems.
    snapped_src = _snap_lines_manhattan(src, theta_deg=float(theta_deg), tol=tol)

    # Build network geometry and node intersections
    network = MultiLineString(snapped_src)
    geom = unary_union(network)

    # Merge collinear fragments to reduce tiny slivers at corners.
    try:
        merged = linemerge(geom)
    except Exception:
        merged = geom

    # Buffer once (treating walls as objects)
    wall_poly = merged.buffer(
        float(half_thickness_px),
        cap_style=2,  # flat/butt
        join_style=2,  # mitre
        mitre_limit=4.0,
    )

    # Clean topology / dissolve overlaps
    wall_poly = unary_union(wall_poly)
    try:
        wall_poly = wall_poly.buffer(0)
    except Exception:
        pass
    return wall_poly


def buffer_walls_per_segment(
    lines: list[LineString],
    half_thicknesses_px: list[float],
):
    """Buffer each wall segment independently, then dissolve overlaps.

    This is intentionally less aggressive than `buffer_walls`:
    - No endpoint clustering that can bridge small gaps.
    - No linemerge that can erase intended segmentation.

    Result still becomes a single polygon/multipolygon after union.
    """
    src = [ln for ln in lines if ln is not None and not ln.is_empty]
    if not src:
        return None

    if len(src) != len(half_thicknesses_px):
        raise ValueError("lines and half_thicknesses_px must be same length")

    polys = []
    for ln, half in zip(src, half_thicknesses_px, strict=False):
        half = float(max(0.0, half))
        if half <= 0.0:
            continue
        polys.append(
            ln.buffer(
                half,
                cap_style=2,  # flat/butt
                join_style=2,  # mitre
                mitre_limit=4.0,
            )
        )

    if not polys:
        return None

    wall_poly = unary_union(polys)
    try:
        wall_poly = wall_poly.buffer(0)
    except Exception:
        pass
    return wall_poly


def to_feature_collection(geom, *, properties: dict | None = None) -> dict:
    if geom is None:
        feats = []
    else:
        feats = [{"type": "Feature", "geometry": mapping(geom), "properties": properties or {}}]
    return {"type": "FeatureCollection", "features": feats}
