from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class RefineResult:
    points_xy: np.ndarray  # Nx2
    edges: list[tuple[int, int]]
    mean_edge_offset_px: float


def _dt_inside_walls(wall_mask_u8: np.ndarray) -> np.ndarray:
    wall = (wall_mask_u8 > 0).astype(np.uint8)
    return cv2.distanceTransform(wall, distanceType=cv2.DIST_L2, maskSize=3)


def _sample_segment(p0: np.ndarray, p1: np.ndarray, *, step_px: float = 6.0) -> np.ndarray:
    v = p1 - p0
    length = float(np.linalg.norm(v))
    if not np.isfinite(length) or length < 1.0:
        return p0.reshape(1, 2).astype(np.float32)
    n = int(max(2, np.floor(length / max(1e-3, step_px)) + 1))
    t = np.linspace(0.0, 1.0, num=n, dtype=np.float32)
    pts = (p0[None, :] * (1.0 - t)[:, None]) + (p1[None, :] * t[:, None])
    return pts.astype(np.float32)


def refine_centerlines_by_normal_offset(
    points_xy: np.ndarray,
    edges: list[tuple[int, int]],
    wall_mask_u8: np.ndarray,
    *,
    search_radius: int = 8,
    sample_step_px: float = 6.0,
    min_inside_frac: float = 0.6,
) -> RefineResult:
    """Refine each edge by shifting it along its normal to better center on wall pixels.

    Deterministic:
    - integer offsets in [-r, +r]
    - score = mean dt_inside_walls at sampled points, with a hard penalty if too many samples are outside walls

    Important: edges are refined independently, then node positions are reconciled by
    taking medians of suggested node x/y coordinates.
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    dt = _dt_inside_walls(wall_mask_u8)
    wall = (wall_mask_u8 > 0)
    h, w = wall_mask_u8.shape

    pts = points_xy.astype(np.float32)

    # Rotate-free reconciliation: compute per-edge shifted endpoints, then solve node positions by medians.
    node_x: dict[int, list[float]] = {}
    node_y: dict[int, list[float]] = {}
    offsets: list[float] = []

    for a, b in edges:
        i0, i1 = int(a), int(b)
        p0 = pts[i0]
        p1 = pts[i1]
        v = p1 - p0
        length = float(np.linalg.norm(v))
        if not np.isfinite(length) or length < 1.0:
            continue

        d = v / length
        nrm = np.array([-d[1], d[0]], dtype=np.float32)  # left normal

        # Pre-sample along base segment in param space, then just add offsets
        base_samples = _sample_segment(p0, p1, step_px=sample_step_px)

        best_k = 0
        best_score = float("-inf")

        for k in range(-int(search_radius), int(search_radius) + 1):
            shift = nrm * float(k)
            q = base_samples + shift
            xi = np.clip(np.round(q[:, 0]).astype(np.int32), 0, w - 1)
            yi = np.clip(np.round(q[:, 1]).astype(np.int32), 0, h - 1)

            inside = wall[yi, xi]
            inside_frac = float(inside.mean())
            score = float(dt[yi, xi].mean())

            # Penalize offsets that move the segment mostly off-wall
            if inside_frac < min_inside_frac:
                score -= 1000.0

            if score > best_score + 1e-9:
                best_score = score
                best_k = k
            elif abs(score - best_score) <= 1e-9:
                if abs(k) < abs(best_k):
                    best_k = k

        offsets.append(float(abs(best_k)))
        shift = nrm * float(best_k)
        p0s = p0 + shift
        p1s = p1 + shift

        node_x.setdefault(i0, []).append(float(p0s[0]))
        node_y.setdefault(i0, []).append(float(p0s[1]))
        node_x.setdefault(i1, []).append(float(p1s[0]))
        node_y.setdefault(i1, []).append(float(p1s[1]))

    # Solve node positions by median of suggested positions.
    pts2 = pts.copy()
    for i in range(pts2.shape[0]):
        xs = node_x.get(i)
        ys = node_y.get(i)
        if xs:
            pts2[i, 0] = float(np.median(np.asarray(xs, dtype=np.float32)))
        if ys:
            pts2[i, 1] = float(np.median(np.asarray(ys, dtype=np.float32)))

    mean_off = float(np.mean(np.asarray(offsets, dtype=np.float32))) if offsets else 0.0
    return RefineResult(points_xy=pts2, edges=edges, mean_edge_offset_px=mean_off)
