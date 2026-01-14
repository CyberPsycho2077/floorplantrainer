from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

import numpy as np
from PIL import Image

from .cubicasa_walls import predict_walls_mask_from_image
from .preprocess import preprocess_floorplan_rgb
from .utils import ensure_dir, save_png_l, save_png_u8, write_json


@dataclass
class WallgenReport:
    input_path: str
    out_dir: str
    preprocess: bool
    weights_path: str
    device: str
    input_size: tuple[int, int]
    preprocessed_size: tuple[int, int]
    walls_nonzero_px: int
    walls_ratio: float
    warnings: list[str]


def run_wallgen(
    *,
    input_path: Path,
    out_dir: Path,
    weights_path: Path,
    preprocess: bool = True,
    device: str = "cpu",
) -> WallgenReport:
    ensure_dir(out_dir)

    with Image.open(input_path) as im:
        src = im.convert("RGB")

    src_np = np.asarray(src, dtype=np.uint8)
    h, w = src_np.shape[:2]

    if preprocess:
        pre_np = preprocess_floorplan_rgb(src_np)
        pre_img = Image.fromarray(pre_np, mode="RGB")
    else:
        pre_np = src_np
        pre_img = src

    # Save preprocessed image for inspection.
    save_png_u8(out_dir / "preprocessed.png", pre_np)

    res = predict_walls_mask_from_image(
        pre_img,
        str(weights_path),
        device=device,
    )

    save_png_l(out_dir / "cubicasa_walls_mask.png", res.walls_mask)

    walls_u8 = np.asarray(res.walls_mask.convert("L"), dtype=np.uint8)
    nonzero = int(np.count_nonzero(walls_u8))

    report = WallgenReport(
        input_path=str(input_path),
        out_dir=str(out_dir),
        preprocess=bool(preprocess),
        weights_path=str(weights_path),
        device=str(device),
        input_size=(int(w), int(h)),
        preprocessed_size=(int(pre_np.shape[1]), int(pre_np.shape[0])),
        walls_nonzero_px=nonzero,
        walls_ratio=float(nonzero / float(w * h)) if (w * h) > 0 else 0.0,
        warnings=list(res.warnings or []),
    )

    write_json(out_dir / "report.json", asdict(report))
    return report
