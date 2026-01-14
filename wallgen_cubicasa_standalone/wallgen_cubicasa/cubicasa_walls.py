from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional

import numpy as np
from PIL import Image


@dataclass
class CubiCasaWallsResult:
    method: str
    walls_mask: Image.Image
    stats: Dict[str, Any]
    warnings: list[str]


def _mask_stats(mask_img: Image.Image) -> Dict[str, Any]:
    m = mask_img.convert("L")
    width, height = m.size
    total = int(width) * int(height)
    hist = m.histogram() or []
    nonzero = int(sum(hist[1:])) if hist else 0
    nonzero_fraction = (nonzero / total) if total > 0 else 0.0
    return {
        "width": int(width),
        "height": int(height),
        "total_px": total,
        "nonzero_px": nonzero,
        "nonzero_fraction": float(nonzero_fraction),
    }
def _extract_state_dict(checkpoint: Any) -> Dict[str, Any]:
    if isinstance(checkpoint, dict) and isinstance(checkpoint.get("model_state"), dict):
        return checkpoint["model_state"]

    if isinstance(checkpoint, dict) and checkpoint and all(isinstance(k, str) for k in checkpoint.keys()):
        return checkpoint

    raise RuntimeError(
        "Unsupported CubiCasa checkpoint format. Expected a dict with 'model_state' or a raw state_dict mapping."
    )
def _load_model(weights_path: str, device: str):
    import torch

    from floortrans.models import get_model

    checkpoint = torch.load(weights_path, map_location=device)

    n_classes = 44
    model = get_model("hg_furukawa_original", 51)
    model.conv4_ = torch.nn.Conv2d(256, n_classes, bias=True, kernel_size=1)
    model.upsample = torch.nn.ConvTranspose2d(n_classes, n_classes, kernel_size=4, stride=4)

    state = _extract_state_dict(checkpoint)

    try:
        model.load_state_dict(state)
    except Exception as e:
        raise RuntimeError(
            "Failed to load CubiCasa segmentation checkpoint into the model. "
            "Make sure weights_path points to the CubiCasa5K segmentation checkpoint "
            "(e.g. model_best_val_loss_var.pkl), not floortrans/models/model_1427.pth (pose pretrain). "
            f"Underlying error: {e}"
        )

    model.eval()
    model.to(device)
    return model


def predict_walls_mask_from_image(
    rgb_image: Image.Image,
    weights_path: str,
    *,
    device: Optional[str] = None,
) -> CubiCasaWallsResult:
    """Predict a binary walls mask from an in-memory PIL RGB image.

    Returns an L image: 0 background, 255 wall pixels.

    Notes:
    - Uses CubiCasa room-segmentation head and extracts Wall class index 2.
    - This standalone runner vendors the minimal `floortrans` model code.
    """

    warnings: list[str] = []

    if not weights_path or not os.path.exists(weights_path):
        raise FileNotFoundError(f"CubiCasa weights missing: {weights_path}")

    import torch

    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"

    rgb = rgb_image.convert("RGB")
    w, h = rgb.size
    arr = np.asarray(rgb, dtype=np.float32)  # HWC [0..255]
    arr = np.transpose(arr, (2, 0, 1))  # CHW
    arr = 2.0 * (arr / 255.0) - 1.0
    ten = torch.from_numpy(arr).unsqueeze(0).to(device)

    model = _load_model(weights_path, device)

    with torch.no_grad():
        pred = model(ten)
        pred = torch.nn.functional.interpolate(pred, size=(h, w), mode="bilinear", align_corners=False)
        pred = pred.squeeze(0)  # (44,H,W)

        heatmaps, rooms, icons = torch.split(pred, [21, 12, 11], dim=0)
        _ = heatmaps
        _ = icons

        rooms_probs = torch.softmax(rooms, dim=0)
        rooms_seg = rooms_probs.argmax(dim=0)

        WALL_CLASS_INDEX = 2
        wall_mask = (rooms_seg == WALL_CLASS_INDEX).to(torch.uint8).cpu().numpy() * 255

    walls_img = Image.fromarray(wall_mask, mode="L")
    stats = {"walls_mask": _mask_stats(walls_img), "device": device}

    frac = float(stats["walls_mask"].get("nonzero_fraction") or 0.0)
    if frac < 0.002:
        warnings.append("CubiCasa walls mask is very sparse; input may be out-of-domain or preprocessing mismatch")
    if frac > 0.65:
        warnings.append("CubiCasa walls mask is very dense; likely picking up non-wall regions")

    return CubiCasaWallsResult(method="cubicasa5k_rooms_wall_class", walls_mask=walls_img, stats=stats, warnings=warnings)


def predict_walls_mask(
    image_path: str,
    weights_path: str,
    *,
    device: Optional[str] = None,
) -> CubiCasaWallsResult:
    with Image.open(image_path) as img:
        rgb = img.convert("RGB")
    return predict_walls_mask_from_image(rgb, weights_path, device=device)
