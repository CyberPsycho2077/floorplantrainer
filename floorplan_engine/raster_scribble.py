from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np
from skimage.morphology import skeletonize


@dataclass(frozen=True)
class RasterScribbleResult:
    mask_u8: np.ndarray  # 0/255
    skeleton_u8: np.ndarray  # 0/255


def load_scribble_mask(path: str) -> np.ndarray:
    img = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    if img is None:
        raise FileNotFoundError(f"Failed to read scribble mask: {path}")

    # Normalize to 0/255
    _, bw = cv2.threshold(img, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return bw


def preprocess_scribble_mask(
    mask_u8: np.ndarray,
    *,
    close_ksize: int = 5,
    open_ksize: int = 0,
) -> np.ndarray:
    out = mask_u8

    if close_ksize and close_ksize > 1:
        k = int(close_ksize)
        if k % 2 == 0:
            k += 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        out = cv2.morphologyEx(out, cv2.MORPH_CLOSE, kernel)

    if open_ksize and open_ksize > 1:
        k = int(open_ksize)
        if k % 2 == 0:
            k += 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        out = cv2.morphologyEx(out, cv2.MORPH_OPEN, kernel)

    return out


def skeletonize_mask(mask_u8: np.ndarray) -> np.ndarray:
    """Return a 0/255 skeleton mask."""
    # skimage expects boolean
    skel_bool = skeletonize(mask_u8 > 0)
    skel = (skel_bool.astype(np.uint8) * 255)
    return skel


def process_raster_scribble(
    mask_u8: np.ndarray,
    *,
    close_ksize: int = 5,
    open_ksize: int = 0,
) -> RasterScribbleResult:
    cleaned = preprocess_scribble_mask(mask_u8, close_ksize=close_ksize, open_ksize=open_ksize)
    skel = skeletonize_mask(cleaned)
    return RasterScribbleResult(mask_u8=cleaned, skeleton_u8=skel)
