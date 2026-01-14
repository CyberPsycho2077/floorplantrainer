from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np


@dataclass(frozen=True)
class Scribble:
    image_size: tuple[int, int] | None
    strokes: list[np.ndarray]


def _as_float_array(points: Any) -> np.ndarray:
    arr = np.asarray(points, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[1] < 2:
        raise ValueError("Each stroke must be a list of [x, y] points")
    return arr[:, :2]


def load_scribble_json(path: str | Path) -> Scribble:
    p = Path(path)
    data = json.loads(p.read_text(encoding="utf-8"))

    image_size = None
    if "image_size" in data and data["image_size"] is not None:
        w, h = data["image_size"]
        image_size = (int(w), int(h))

    strokes_raw = data.get("strokes")
    if not isinstance(strokes_raw, list) or not strokes_raw:
        raise ValueError("scribble JSON must include a non-empty 'strokes' list")

    strokes = []
    for s in strokes_raw:
        pts = _as_float_array(s)
        if len(pts) < 2:
            continue
        strokes.append(pts)

    if not strokes:
        raise ValueError("No valid strokes found (need at least 2 points in a stroke)")

    return Scribble(image_size=image_size, strokes=strokes)
