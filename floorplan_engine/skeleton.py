from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

import numpy as np

from .rdp import rdp_simplify


@dataclass(frozen=True)
class SkeletonResult:
    theta_deg: float
    strokes_simplified: list[np.ndarray]
    strokes_snapped: list[np.ndarray]
    points: np.ndarray  # Mx2 node coordinates
    edges: list[tuple[int, int]]  # indices into points


def _segment_angles(points: np.ndarray) -> np.ndarray:
    d = np.diff(points, axis=0)
    angles = np.arctan2(d[:, 1], d[:, 0])  # [-pi, pi]
    # Convert to [0, pi)
    angles = np.mod(angles, np.pi)
    return angles


def estimate_manhattan_theta_deg(strokes: Iterable[np.ndarray]) -> float:
    """Estimate dominant orientation theta for Manhattan snapping.

    Returns theta in degrees in [0, 90).

    Uses the fact that Manhattan structure is periodic with 90 degrees.
    """
    angles: list[float] = []
    for s in strokes:
        if len(s) < 2:
            continue
        a = _segment_angles(s)
        if a.size:
            angles.extend(a.tolist())

    if not angles:
        return 0.0

    a = np.asarray(angles, dtype=np.float64)
    # Fold into [0, pi/2)
    a = np.mod(a, np.pi / 2)

    # Circular mean for period pi/2: use exp(i*4*a)
    c = np.exp(1j * 4.0 * a).mean()
    theta = 0.25 * np.arctan2(c.imag, c.real)
    theta = float(np.mod(theta, np.pi / 2))
    return float(np.degrees(theta))


def _rot(points: np.ndarray, theta_rad: float) -> np.ndarray:
    c = float(np.cos(theta_rad))
    s = float(np.sin(theta_rad))
    R = np.array([[c, -s], [s, c]], dtype=np.float32)
    return (points @ R.T).astype(np.float32)


def snap_stroke_to_manhattan(
    stroke: np.ndarray,
    theta_deg: float,
    keep_angled: bool = True,
    angle_tol_deg: float = 15.0,
) -> np.ndarray:
    """Snap a stroke to {theta, theta+90} in a deterministic way.

    Key behavior: produces a *compressed* polyline made of long straight segments
    (avoids pixel-step / stair-case artifacts).

    Works by rotating by -theta, snapping segments to axis-aligned, compressing
    collinear runs, then rotating back.
    """
    theta = np.deg2rad(theta_deg)
    pts = stroke.astype(np.float32)
    pr = _rot(pts, -theta)

    out_pts: list[np.ndarray] = [pr[0]]

    for i in range(1, pr.shape[0]):
        prev = out_pts[-1]
        target = pr[i]
        delta = target - prev

        ang = float(np.degrees(np.arctan2(delta[1], delta[0])))
        # In rotated space, Manhattan is 0/90.
        # Decide if this segment is close enough to snap; otherwise keep original if allowed.
        ang_abs = abs(((ang + 180) % 360) - 180)  # [-180,180] -> abs
        # Distance to 0 or 90 in degrees
        d0 = min(ang_abs, abs(ang_abs - 180))
        d90 = abs(ang_abs - 90)
        d = min(d0, d90)

        if keep_angled and d > angle_tol_deg:
            out_pts.append(target)
            continue

        if abs(delta[0]) >= abs(delta[1]):
            # horizontal in rotated space
            nxt = np.array([target[0], prev[1]], dtype=np.float32)
        else:
            # vertical in rotated space
            nxt = np.array([prev[0], target[1]], dtype=np.float32)

        if float(np.linalg.norm(nxt - prev)) < 1e-3:
            continue
        out_pts.append(nxt)

    out = np.asarray(out_pts, dtype=np.float32)

    # Compress collinear runs (axis-aligned in rotated space)
    if out.shape[0] >= 3:
        keep = [0]
        for i in range(1, out.shape[0] - 1):
            a = out[keep[-1]]
            b = out[i]
            c = out[i + 1]
            # If a->b->c is collinear (same x or same y), drop b
            if (abs(a[0] - b[0]) < 1e-4 and abs(b[0] - c[0]) < 1e-4) or (
                abs(a[1] - b[1]) < 1e-4 and abs(b[1] - c[1]) < 1e-4
            ):
                continue
            keep.append(i)
        keep.append(out.shape[0] - 1)
        out = out[np.asarray(keep, dtype=np.int32)]

    snapped = _rot(out, theta)
    return snapped


def _merge_points(points: np.ndarray, merge_radius: float) -> tuple[np.ndarray, np.ndarray]:
    """Merge points within merge_radius.

    Returns (unique_points, index_map) where index_map maps old index -> new index.
    Deterministic via grid hashing.
    """
    if len(points) == 0:
        return points, np.empty((0,), dtype=np.int32)

    r = float(merge_radius)
    cell = max(1.0, r)

    buckets: dict[tuple[int, int], list[int]] = {}
    for i, (x, y) in enumerate(points):
        key = (int(np.floor(x / cell)), int(np.floor(y / cell)))
        buckets.setdefault(key, []).append(i)

    parent = np.arange(points.shape[0], dtype=np.int32)

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = int(parent[a])
        return a

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        if ra < rb:
            parent[rb] = ra
        else:
            parent[ra] = rb

    # Check within neighboring buckets
    for (cx, cy), idxs in buckets.items():
        neighbors = [
            (cx + dx, cy + dy)
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            if (cx + dx, cy + dy) in buckets
        ]
        cand = []
        for nk in neighbors:
            cand.extend(buckets[nk])
        cand = sorted(set(cand))

        for i in idxs:
            for j in cand:
                if j <= i:
                    continue
                if float(np.linalg.norm(points[i] - points[j])) <= r:
                    union(i, j)

    # Build representatives
    reps: dict[int, list[int]] = {}
    for i in range(points.shape[0]):
        reps.setdefault(find(i), []).append(i)

    # Deterministic ordering by smallest original index
    groups = sorted(reps.items(), key=lambda kv: kv[0])

    unique = []
    old_to_new = np.empty((points.shape[0],), dtype=np.int32)
    for new_i, (_, members) in enumerate(groups):
        m = points[np.asarray(members, dtype=np.int32)]
        centroid = m.mean(axis=0)
        unique.append(centroid)
        for idx in members:
            old_to_new[idx] = new_i

    return np.asarray(unique, dtype=np.float32), old_to_new


def build_skeleton(
    strokes: list[np.ndarray],
    *,
    rdp_epsilon: float = 2.0,
    merge_radius: float = 8.0,
    angle_tol_deg: float = 15.0,
    keep_angled: bool = True,
) -> SkeletonResult:
    simplified = [rdp_simplify(s, rdp_epsilon) for s in strokes]
    theta = estimate_manhattan_theta_deg(simplified)

    snapped = [
        snap_stroke_to_manhattan(s, theta, keep_angled=keep_angled, angle_tol_deg=angle_tol_deg)
        for s in simplified
    ]

    # Build nodes/edges from snapped strokes
    raw_points: list[np.ndarray] = []
    raw_edges: list[tuple[int, int]] = []

    for s in snapped:
        if len(s) < 2:
            continue
        base = len(raw_points)
        raw_points.extend([p for p in s])
        for i in range(len(s) - 1):
            raw_edges.append((base + i, base + i + 1))

    pts = np.asarray(raw_points, dtype=np.float32)
    unique_pts, idx_map = _merge_points(pts, merge_radius)

    edges_set: set[tuple[int, int]] = set()
    for a, b in raw_edges:
        na = int(idx_map[a])
        nb = int(idx_map[b])
        if na == nb:
            continue
        if na < nb:
            edges_set.add((na, nb))
        else:
            edges_set.add((nb, na))

    edges = sorted(edges_set)

    return SkeletonResult(
        theta_deg=float(theta),
        strokes_simplified=simplified,
        strokes_snapped=snapped,
        points=unique_pts,
        edges=edges,
    )
