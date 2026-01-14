from __future__ import annotations

import cv2
import numpy as np


def _geom_to_polygons(geom):
    if geom is None:
        return []
    # Shapely Polygon has .exterior; MultiPolygon has .geoms
    if hasattr(geom, "geoms"):
        return list(geom.geoms)
    return [geom]


def wall_polygon_to_mask(shape_hw: tuple[int, int], wall_polygon) -> np.ndarray:
    """Rasterize a (Multi)Polygon into a uint8 mask (0/255)."""
    h, w = int(shape_hw[0]), int(shape_hw[1])
    mask = np.zeros((h, w), dtype=np.uint8)

    polys = _geom_to_polygons(wall_polygon)
    for poly in polys:
        if poly is None or getattr(poly, "is_empty", True):
            continue

        ext = np.asarray(list(poly.exterior.coords), dtype=np.float32)
        if ext.shape[0] < 3:
            continue
        ext_i = np.round(ext).astype(np.int32).reshape((-1, 1, 2))
        cv2.fillPoly(mask, [ext_i], 255)

        # Punch holes
        for ring in getattr(poly, "interiors", []):
            hole = np.asarray(list(ring.coords), dtype=np.float32)
            if hole.shape[0] < 3:
                continue
            hole_i = np.round(hole).astype(np.int32).reshape((-1, 1, 2))
            cv2.fillPoly(mask, [hole_i], 0)

    return mask


def draw_wall_polygon_overlay(image_bgr: np.ndarray, wall_polygon, *, alpha: float = 0.35) -> np.ndarray:
    """Overlay filled wall polygon on top of the image for debugging."""
    out = image_bgr.copy()
    mask = wall_polygon_to_mask(out.shape[:2], wall_polygon)
    color = np.zeros_like(out)
    color[:, :] = (0, 255, 255)  # yellow
    # Blend only where mask is on
    on = mask > 0
    out[on] = (out[on].astype(np.float32) * (1.0 - alpha) + color[on].astype(np.float32) * alpha).astype(np.uint8)
    return out


def draw_centerlines(image_bgr: np.ndarray, points_xy: np.ndarray, edges: list[tuple[int, int]]):
    out = image_bgr.copy()
    for a, b in edges:
        p0 = points_xy[int(a)]
        p1 = points_xy[int(b)]
        cv2.line(
            out,
            (int(round(p0[0])), int(round(p0[1]))),
            (int(round(p1[0])), int(round(p1[1]))),
            (0, 255, 255),
            2,
            lineType=cv2.LINE_AA,
        )
    return out


def draw_segments(image_bgr: np.ndarray, segments_xy: list[tuple[float, float, float, float]]):
    out = image_bgr.copy()
    for x0, y0, x1, y1 in segments_xy:
        cv2.line(
            out,
            (int(round(x0)), int(round(y0))),
            (int(round(x1)), int(round(y1))),
            (0, 255, 255),
            2,
            lineType=cv2.LINE_AA,
        )
    return out
