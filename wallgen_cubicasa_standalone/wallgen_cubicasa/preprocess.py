from __future__ import annotations

import numpy as np


def preprocess_floorplan_rgb(src_rgb: np.ndarray) -> np.ndarray:
    """Conservative deterministic preprocessing.

    Goals:
    - preserve pixel geometry exactly (no scaling/cropping)
    - reduce scanner noise / compression artifacts
    - normalize contrast so CubiCasa sees cleaner edges

    Returns uint8 RGB (H,W,3).
    """

    if src_rgb.dtype != np.uint8:
        src_rgb = np.clip(src_rgb, 0, 255).astype(np.uint8)

    # Lazy import so this module is importable without OpenCV (tests, etc.)
    import cv2

    # LAB contrast normalization
    lab = cv2.cvtColor(src_rgb, cv2.COLOR_RGB2LAB)
    l, a, b = cv2.split(lab)

    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(16, 16))
    l2 = clahe.apply(l)

    lab2 = cv2.merge([l2, a, b])
    rgb2 = cv2.cvtColor(lab2, cv2.COLOR_LAB2RGB)

    # Edge-preserving denoise
    rgb3 = cv2.bilateralFilter(rgb2, d=7, sigmaColor=60, sigmaSpace=60)

    # Mild desaturation to reduce colored markup dominance
    hsv = cv2.cvtColor(rgb3, cv2.COLOR_RGB2HSV)
    h, s, v = cv2.split(hsv)
    s = (s.astype(np.float32) * 0.55).astype(np.uint8)
    hsv2 = cv2.merge([h, s, v])
    rgb4 = cv2.cvtColor(hsv2, cv2.COLOR_HSV2RGB)

    return rgb4
