from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class ThicknessResult:
    thickness_px: float
    half_thickness_px: float
    samples_used: int


def _bw(mask_u8: np.ndarray) -> np.ndarray:
    _, bw = cv2.threshold(mask_u8, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return bw


def _sample_segment_points(p0: np.ndarray, p1: np.ndarray, *, step_px: float) -> np.ndarray:
    v = p1 - p0
    length = float(np.linalg.norm(v))
    if not np.isfinite(length) or length < 1.0:
        return p0.reshape(1, 2).astype(np.float32)
    n = int(max(2, np.floor(length / max(1e-3, float(step_px))) + 1))
    t = np.linspace(0.0, 1.0, num=n, dtype=np.float32)
    pts = (p0[None, :] * (1.0 - t)[:, None]) + (p1[None, :] * t[:, None])
    return pts.astype(np.float32)


def _ray_cast_half_thickness(
    wall_bw: np.ndarray,
    x: float,
    y: float,
    nx: float,
    ny: float,
    *,
    max_half: int,
) -> float:
    """Return half-thickness by ray casting both normal directions.

    Measures distance from (x,y) to first background pixel along +n and -n.
    If start is not inside wall, returns 0.
    """
    h, w = wall_bw.shape
    xi0 = int(round(x))
    yi0 = int(round(y))
    if xi0 < 0 or xi0 >= w or yi0 < 0 or yi0 >= h:
        return 0.0
    if wall_bw[yi0, xi0] == 0:
        return 0.0

    def walk(sign: float) -> int:
        for t in range(1, int(max_half) + 1):
            xx = x + sign * nx * t
            yy = y + sign * ny * t
            xi = int(round(xx))
            yi = int(round(yy))
            if xi < 0 or xi >= w or yi < 0 or yi >= h:
                return t
            if wall_bw[yi, xi] == 0:
                return t
        return int(max_half)

    dpos = walk(+1.0)
    dneg = walk(-1.0)
    # +1 pixel to account for the starting pixel lying within the wall band
    return float((dpos + dneg) / 2.0)


def _ray_cast_sides(
    wall_bw: np.ndarray,
    x: float,
    y: float,
    nx: float,
    ny: float,
    *,
    max_half: int,
) -> tuple[int, int]:
    """Return (dpos, dneg) distances to background along +n and -n.

    If start is not inside wall, returns (0,0).
    """
    h, w = wall_bw.shape
    xi0 = int(round(x))
    yi0 = int(round(y))
    if xi0 < 0 or xi0 >= w or yi0 < 0 or yi0 >= h:
        return (0, 0)
    if wall_bw[yi0, xi0] == 0:
        return (0, 0)

    def walk(sign: float) -> int:
        for t in range(1, int(max_half) + 1):
            xx = x + sign * nx * t
            yy = y + sign * ny * t
            xi = int(round(xx))
            yi = int(round(yy))
            if xi < 0 or xi >= w or yi < 0 or yi >= h:
                return t
            if wall_bw[yi, xi] == 0:
                return t
        return int(max_half)

    return (walk(+1.0), walk(-1.0))


def estimate_wall_thickness_px_raycast(
    wall_mask_u8: np.ndarray,
    points_xy: np.ndarray,
    edges: list[tuple[int, int]],
    *,
    sample_step_px: float = 10.0,
    min_samples: int = 50,
    clamp_min: float = 2.0,
    clamp_max: float = 128.0,
) -> ThicknessResult:
    """Estimate global wall thickness by sampling normals along centerline segments.

    This matches the doc1 approach more closely than DT-at-nodes:
    - sample points along each edge
    - cast rays along segment normal to find wall boundaries
    - use median thickness

    Assumes centerlines are reasonably centered on the wall band.
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    wall_bw = _bw(wall_mask_u8)

    pts = points_xy.astype(np.float32)
    values: list[float] = []

    max_half = int(max(1.0, clamp_max / 2.0))

    for a, b in edges:
        p0 = pts[int(a)]
        p1 = pts[int(b)]
        v = p1 - p0
        length = float(np.linalg.norm(v))
        if not np.isfinite(length) or length < 3.0:
            continue
        d = v / length
        nx, ny = float(-d[1]), float(d[0])

        samples = _sample_segment_points(p0, p1, step_px=float(sample_step_px))
        for s in samples:
            half = _ray_cast_half_thickness(wall_bw, float(s[0]), float(s[1]), nx, ny, max_half=max_half)
            if half > 0.0:
                values.append(2.0 * half)

    arr = np.asarray(values, dtype=np.float32)
    arr = arr[np.isfinite(arr)]
    # Clamp to safe range
    arr = arr[(arr >= clamp_min) & (arr <= clamp_max)]

    if arr.size < min_samples:
        # Fallback to DT method (existing) when we cannot collect enough valid samples.
        return estimate_wall_thickness_px(
            wall_mask_u8,
            points_xy,
            min_samples=min_samples,
            clamp_min=clamp_min,
            clamp_max=clamp_max,
        )

    thickness = float(np.median(arr))
    thickness = float(np.clip(thickness, clamp_min, clamp_max))
    return ThicknessResult(
        thickness_px=thickness,
        half_thickness_px=thickness / 2.0,
        samples_used=int(arr.size),
    )


def sample_segment_thickness_px_raycast(
    wall_mask_u8: np.ndarray,
    p0_xy: np.ndarray,
    p1_xy: np.ndarray,
    *,
    sample_step_px: float = 6.0,
    clamp_min: float = 2.0,
    clamp_max: float = 128.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Sample thickness along a single segment.

    Returns (sample_points_xy[N,2], thickness_px[N]). Thickness is 0 where raycast was invalid.
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    wall_bw = _bw(wall_mask_u8)

    p0 = p0_xy.astype(np.float32).reshape(2)
    p1 = p1_xy.astype(np.float32).reshape(2)
    v = p1 - p0
    length = float(np.linalg.norm(v))
    if not np.isfinite(length) or length < 3.0:
        pts = p0.reshape(1, 2).astype(np.float32)
        return pts, np.zeros((1,), dtype=np.float32)

    d = v / length
    nx, ny = float(-d[1]), float(d[0])

    pts = _sample_segment_points(p0, p1, step_px=float(sample_step_px))
    max_half = int(max(1.0, clamp_max / 2.0))
    out = np.zeros((pts.shape[0],), dtype=np.float32)
    for i in range(pts.shape[0]):
        s = pts[i]
        half = _ray_cast_half_thickness(wall_bw, float(s[0]), float(s[1]), nx, ny, max_half=max_half)
        if half > 0.0:
            out[i] = float(np.clip(2.0 * half, clamp_min, clamp_max))
    return pts.astype(np.float32), out


def sample_segment_profile_raycast(
    wall_mask_u8: np.ndarray,
    p0_xy: np.ndarray,
    p1_xy: np.ndarray,
    *,
    sample_step_px: float = 2.0,
    clamp_min: float = 2.0,
    clamp_max: float = 128.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Sample (thickness, offset) along a single segment.

    Returns (sample_points_xy[N,2], thickness_px[N], offset_px[N], valid[N]).

    - thickness_px: measured band width (0 if invalid)
    - offset_px: signed center offset along +normal: (dpos - dneg)/2
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    wall_bw = _bw(wall_mask_u8)

    p0 = p0_xy.astype(np.float32).reshape(2)
    p1 = p1_xy.astype(np.float32).reshape(2)
    v = p1 - p0
    length = float(np.linalg.norm(v))
    if not np.isfinite(length) or length < 3.0:
        pts = p0.reshape(1, 2).astype(np.float32)
        z = np.zeros((1,), dtype=np.float32)
        valid = np.zeros((1,), dtype=bool)
        return pts, z, z.copy(), valid

    d = v / length
    nx, ny = float(-d[1]), float(d[0])

    pts = _sample_segment_points(p0, p1, step_px=float(sample_step_px))
    max_half = int(max(1.0, clamp_max / 2.0))

    thick = np.zeros((pts.shape[0],), dtype=np.float32)
    off = np.zeros((pts.shape[0],), dtype=np.float32)
    valid = np.zeros((pts.shape[0],), dtype=bool)

    for i in range(pts.shape[0]):
        s = pts[i]
        dpos, dneg = _ray_cast_sides(wall_bw, float(s[0]), float(s[1]), nx, ny, max_half=max_half)
        if dpos <= 0 or dneg <= 0:
            continue
        # If either side never hit background within the search distance, the sample is unreliable.
        if dpos >= max_half or dneg >= max_half:
            continue
        tpx = float(dpos + dneg)
        tpx = float(np.clip(tpx, clamp_min, clamp_max))
        thick[i] = tpx
        off[i] = float(dpos - dneg) / 2.0
        valid[i] = True

    return pts.astype(np.float32), thick, off, valid


def estimate_wall_thickness_px(
    wall_mask_u8: np.ndarray,
    skeleton_points_xy: np.ndarray,
    *,
    min_samples: int = 50,
    clamp_min: float = 2.0,
    clamp_max: float = 128.0,
) -> ThicknessResult:
    """Estimate wall thickness from a wall mask.

    Strategy:
    - Compute distanceTransform on wall pixels (distance to background).
    - Sample at skeleton points that land on/near wall pixels.
    - Median of distances approximates half thickness if skeleton is centered.

    This assumes the provided wall mask is fairly clean and the skeleton is reasonably aligned.
    """
    if wall_mask_u8.ndim != 2:
        raise ValueError("wall_mask_u8 must be single-channel")

    wall = (wall_mask_u8 > 0).astype(np.uint8)
    # distance to nearest 0 (background). With wall=1, bg=0 => wall pixels get distance to bg.
    dt_wall = cv2.distanceTransform(wall, distanceType=cv2.DIST_L2, maskSize=3)

    h, w = dt_wall.shape
    pts = skeleton_points_xy.astype(np.float32)
    xi = np.clip(np.round(pts[:, 0]).astype(np.int32), 0, w - 1)
    yi = np.clip(np.round(pts[:, 1]).astype(np.int32), 0, h - 1)

    values = dt_wall[yi, xi]

    # Filter: keep points that are actually on wall (distance > 0)
    values = values[values > 0.0]

    if values.size < min_samples:
        # Fallback: include near-wall points by sampling a small neighborhood max
        # (still deterministic)
        vals2 = []
        for x, y in zip(xi.tolist(), yi.tolist(), strict=False):
            x0, x1 = max(0, x - 1), min(w, x + 2)
            y0, y1 = max(0, y - 1), min(h, y + 2)
            m = float(dt_wall[y0:y1, x0:x1].max())
            if m > 0.0:
                vals2.append(m)
        values = np.asarray(vals2, dtype=np.float32)

    if values.size == 0:
        # Give a safe default rather than crashing.
        half = 6.0
    else:
        half = float(np.median(values))

    half = float(np.clip(half, clamp_min / 2.0, clamp_max / 2.0))
    thickness = float(np.clip(2.0 * half, clamp_min, clamp_max))

    return ThicknessResult(
        thickness_px=thickness,
        half_thickness_px=thickness / 2.0,
        samples_used=int(values.size),
    )
