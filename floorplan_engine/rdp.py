from __future__ import annotations

import numpy as np


def _perpendicular_distance(point: np.ndarray, start: np.ndarray, end: np.ndarray) -> float:
    # Distance from point to the line segment (start->end)
    seg = end - start
    seg_len2 = float(np.dot(seg, seg))
    if seg_len2 <= 1e-12:
        return float(np.linalg.norm(point - start))

    t = float(np.dot(point - start, seg) / seg_len2)
    t = max(0.0, min(1.0, t))
    proj = start + t * seg
    return float(np.linalg.norm(point - proj))


def rdp_simplify(points: np.ndarray, epsilon: float) -> np.ndarray:
    """Ramer–Douglas–Peucker polyline simplification.

    points: Nx2 float array
    epsilon: max deviation in pixels
    """
    if points.shape[0] <= 2:
        return points

    start = points[0]
    end = points[-1]

    dmax = -1.0
    index = -1
    for i in range(1, points.shape[0] - 1):
        d = _perpendicular_distance(points[i], start, end)
        if d > dmax:
            dmax = d
            index = i

    if dmax > epsilon and index != -1:
        left = rdp_simplify(points[: index + 1], epsilon)
        right = rdp_simplify(points[index:], epsilon)
        return np.vstack([left[:-1], right])

    return np.vstack([start, end])
