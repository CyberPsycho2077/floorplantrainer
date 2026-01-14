from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class AlignResult:
    dx: int
    dy: int
    score: float


def _distance_inside_walls(mask_wall_u8: np.ndarray) -> np.ndarray:
    """Distance (px) from a wall pixel to nearest background pixel.

    This is the standard distance transform on a binary wall mask where walls=1, background=0.
    Higher values mean "deeper" inside the wall band (closer to the medial axis).
    """
    wall = (mask_wall_u8 > 0).astype(np.uint8)
    dt = cv2.distanceTransform(wall, distanceType=cv2.DIST_L2, maskSize=3)
    return dt


def _distance_to_walls(mask_wall_u8: np.ndarray) -> np.ndarray:
    """Distance (px) from any pixel to nearest wall pixel.

    mask_wall_u8: uint8, walls>0
    """
    wall = (mask_wall_u8 > 0).astype(np.uint8)
    # For distanceTransform, distance is to nearest 0.
    # We want distance to walls => set walls=0, background=1
    bg = (1 - wall).astype(np.uint8)
    dt = cv2.distanceTransform(bg, distanceType=cv2.DIST_L2, maskSize=3)
    return dt


def align_translation_grid(
    points_xy: np.ndarray,
    wall_mask_u8: np.ndarray,
    *,
    search_radius: int = 8,
) -> AlignResult:
    """Align skeleton points to a wall mask via small integer translation.

    Deterministic brute-force grid search over dx,dy in [-search_radius, +search_radius].
    Uses mean distance-to-wall (lower is better).
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    dt = _distance_to_walls(wall_mask_u8)
    h, w = dt.shape

    pts = points_xy.astype(np.float32)

    best = AlignResult(dx=0, dy=0, score=float("inf"))

    for dy in range(-search_radius, search_radius + 1):
        for dx in range(-search_radius, search_radius + 1):
            q = pts + np.array([dx, dy], dtype=np.float32)
            xi = np.clip(np.round(q[:, 0]).astype(np.int32), 0, w - 1)
            yi = np.clip(np.round(q[:, 1]).astype(np.int32), 0, h - 1)
            score = float(dt[yi, xi].mean())

            # Deterministic tie-break: prefer smaller |dx|+|dy| then dx then dy
            if score < best.score - 1e-9:
                best = AlignResult(dx=dx, dy=dy, score=score)
            elif abs(score - best.score) <= 1e-9:
                if (abs(dx) + abs(dy)) < (abs(best.dx) + abs(best.dy)):
                    best = AlignResult(dx=dx, dy=dy, score=score)
                elif (abs(dx) + abs(dy)) == (abs(best.dx) + abs(best.dy)):
                    if (dx, dy) < (best.dx, best.dy):
                        best = AlignResult(dx=dx, dy=dy, score=score)

    return best


def sample_points_along_edges(
    points_xy: np.ndarray,
    edges: list[tuple[int, int]],
    *,
    step_px: float = 6.0,
    max_points: int = 20000,
) -> np.ndarray:
    """Sample points along each skeleton edge at roughly fixed spacing.

    Returns an (N,2) float32 array.

    Deterministic ordering by iterating edges in provided order.
    """
    pts = points_xy.astype(np.float32)
    step = float(max(1e-3, step_px))

    samples: list[np.ndarray] = []
    total = 0
    for a, b in edges:
        p0 = pts[int(a)]
        p1 = pts[int(b)]
        v = p1 - p0
        length = float(np.linalg.norm(v))
        if not np.isfinite(length) or length <= 0.5:
            continue

        n = int(max(2, np.floor(length / step) + 1))
        t = np.linspace(0.0, 1.0, num=n, dtype=np.float32)
        seg = (p0[None, :] * (1.0 - t)[:, None]) + (p1[None, :] * t[:, None])
        samples.append(seg)
        total += int(seg.shape[0])
        if total >= max_points:
            break

    if not samples:
        return pts

    out = np.concatenate(samples, axis=0)
    if out.shape[0] > max_points:
        out = out[:max_points]
    return out.astype(np.float32)


def align_translation_grid_ridge(
    sample_points_xy: np.ndarray,
    wall_mask_u8: np.ndarray,
    *,
    search_radius: int = 8,
) -> AlignResult:
    """Align sample points to be centered on the wall mask.

    Uses a small integer translation grid search over dx,dy in [-r,+r].
    Scores translations by the mean wall distance-transform value (higher is better),
    which encourages points to land on the *medial axis* of the wall band.

    Returns AlignResult.score as the mean DT value (higher is better).
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    dt_wall = _distance_inside_walls(wall_mask_u8)
    h, w = dt_wall.shape

    pts = sample_points_xy.astype(np.float32)

    best = AlignResult(dx=0, dy=0, score=float("-inf"))

    for dy in range(-search_radius, search_radius + 1):
        for dx in range(-search_radius, search_radius + 1):
            q = pts + np.array([dx, dy], dtype=np.float32)
            xi = np.clip(np.round(q[:, 0]).astype(np.int32), 0, w - 1)
            yi = np.clip(np.round(q[:, 1]).astype(np.int32), 0, h - 1)

            score = float(dt_wall[yi, xi].mean())

            # Deterministic tie-break: prefer smaller |dx|+|dy| then dx then dy
            if score > best.score + 1e-9:
                best = AlignResult(dx=dx, dy=dy, score=score)
            elif abs(score - best.score) <= 1e-9:
                if (abs(dx) + abs(dy)) < (abs(best.dx) + abs(best.dy)):
                    best = AlignResult(dx=dx, dy=dy, score=score)
                elif (abs(dx) + abs(dy)) == (abs(best.dx) + abs(best.dy)):
                    if (dx, dy) < (best.dx, best.dy):
                        best = AlignResult(dx=dx, dy=dy, score=score)

    return best
