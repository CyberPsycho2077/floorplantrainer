from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class SegmentsWithThickness:
    segments_xy: list[tuple[float, float, float, float]]
    half_thickness_px: list[float]


def _project_point_to_segment(p: np.ndarray, a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, float]:
    """Return (closest_point, t) where closest_point = a + t*(b-a), t clamped to [0,1]."""
    v = b - a
    denom = float(v[0] * v[0] + v[1] * v[1])
    if denom <= 1e-12:
        return a.copy(), 0.0
    t = float(((p - a) @ v) / denom)
    t = float(max(0.0, min(1.0, t)))
    q = a + t * v
    return q, t


def split_segments_at_nodes(
    segments_xy: list[tuple[float, float, float, float]],
    nodes_xy: np.ndarray,
    *,
    tol_px: float,
) -> list[tuple[float, float, float, float]]:
    """Split any segment when a node lands on its interior (T-junction determinism).

    - A node that is already an endpoint of the segment will not cause a split.
    - Deterministic: processes nodes in given order.
    """
    tol = float(max(0.0, tol_px))
    if tol <= 0.0 or len(segments_xy) == 0 or nodes_xy.size == 0:
        return list(segments_xy)

    out: list[tuple[float, float, float, float]] = list(segments_xy)

    for p in nodes_xy.astype(np.float32):
        px, py = float(p[0]), float(p[1])
        new_out: list[tuple[float, float, float, float]] = []

        for (x0, y0, x1, y1) in out:
            a = np.asarray([x0, y0], dtype=np.float32)
            b = np.asarray([x1, y1], dtype=np.float32)
            pt = np.asarray([px, py], dtype=np.float32)

            # Skip if node already matches an endpoint closely.
            if float(np.linalg.norm(pt - a)) <= tol or float(np.linalg.norm(pt - b)) <= tol:
                new_out.append((x0, y0, x1, y1))
                continue

            q, t = _project_point_to_segment(pt, a, b)
            dist = float(np.linalg.norm(pt - q))
            if dist > tol:
                new_out.append((x0, y0, x1, y1))
                continue

            # Only split if projection is clearly interior.
            if t <= 1e-3 or t >= 1.0 - 1e-3:
                new_out.append((x0, y0, x1, y1))
                continue

            qx, qy = float(q[0]), float(q[1])
            new_out.append((x0, y0, qx, qy))
            new_out.append((qx, qy, x1, y1))

        out = new_out

    # Drop degenerate segments
    cleaned: list[tuple[float, float, float, float]] = []
    for x0, y0, x1, y1 in out:
        if abs(x0 - x1) < 1e-6 and abs(y0 - y1) < 1e-6:
            continue
        cleaned.append((x0, y0, x1, y1))
    return cleaned


def split_segment_by_thickness_profile(
    segment_xy: tuple[float, float, float, float],
    sample_pts_xy: np.ndarray,
    thickness_px: np.ndarray,
    *,
    delta_px: float,
    min_run: int,
) -> list[tuple[int, int]]:
    """Return index ranges [i0,i1] over samples for piecewise-constant thickness.

    Heuristic: start a new piece when thickness departs the current piece median by > delta_px
    for at least min_run consecutive samples.

    Returns list of (start_idx, end_idx) inclusive.
    """
    n = int(sample_pts_xy.shape[0])
    if n <= 1:
        return [(0, max(0, n - 1))]

    vals = thickness_px.astype(np.float32).copy()
    valid = vals > 0
    if int(valid.sum()) < 5:
        return [(0, n - 1)]

    # Fill invalid samples deterministically (forward then backward fill).
    for i in range(1, n):
        if vals[i] <= 0 and vals[i - 1] > 0:
            vals[i] = vals[i - 1]
    for i in range(n - 2, -1, -1):
        if vals[i] <= 0 and vals[i + 1] > 0:
            vals[i] = vals[i + 1]

    # Any remaining invalids get global median.
    med_all = float(np.median(vals[vals > 0]))
    vals[vals <= 0] = med_all

    delta = float(max(0.0, delta_px))
    if delta <= 0.0:
        return [(0, n - 1)]

    pieces: list[tuple[int, int]] = []
    start = 0
    while start < n - 1:
        # Initial reference thickness for this piece.
        ref_end = min(n, start + 8)
        ref = float(np.median(vals[start:ref_end]))

        i = start + 1
        split_at: int | None = None
        while i < n:
            if abs(float(vals[i]) - ref) > delta:
                # Check sustained deviation.
                j = i
                while j < n and abs(float(vals[j]) - ref) > delta:
                    j += 1
                if (j - i) >= int(min_run):
                    split_at = i
                    break
                i = j
                continue
            i += 1

        if split_at is None:
            pieces.append((start, n - 1))
            break

        # Split at split_at: previous piece ends at split_at-1
        end = max(start, split_at - 1)
        pieces.append((start, end))
        start = split_at

    # Ensure coverage
    if not pieces:
        return [(0, n - 1)]

    # Merge tiny pieces (degenerate due to sampling)
    merged: list[tuple[int, int]] = []
    for a, b in pieces:
        if merged and (b - a) <= 1:
            pa, pb = merged[-1]
            merged[-1] = (pa, max(pb, b))
        else:
            merged.append((a, b))

    return merged


def split_by_step_changes(
    values: np.ndarray,
    *,
    jump_px: float,
    min_run: int = 3,
    ref_window: int = 8,
) -> list[int]:
    """Return split indices where a 1D signal exhibits a sustained step change.

    Deterministic, simple change-point heuristic:
    - Maintain a reference median over the last ref_window samples.
    - When |v[i] - ref| > jump_px for at least min_run consecutive samples, emit split at i.

    Returns a sorted list of split indices in [1, n-2].
    """
    v = values.astype(np.float32)
    n = int(v.size)
    if n < 4:
        return []

    jump = float(max(0.0, jump_px))
    if jump <= 0.0:
        return []

    mrun = int(max(1, min_run))
    w = int(max(2, ref_window))

    splits: list[int] = []
    i = 1
    while i < n - 1:
        a = max(0, i - w)
        ref = float(np.median(v[a:i]))

        if abs(float(v[i]) - ref) <= jump:
            i += 1
            continue

        # Check sustained deviation
        j = i
        while j < n and abs(float(v[j]) - ref) > jump:
            j += 1
        if (j - i) >= mrun:
            splits.append(int(i))
            i = j
        else:
            i = j

    # Clamp valid split positions
    splits = [s for s in splits if 1 <= int(s) <= n - 2]
    # De-dup and sort
    return sorted(set(int(s) for s in splits))
