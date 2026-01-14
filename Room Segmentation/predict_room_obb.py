from __future__ import annotations

import argparse
import os
from pathlib import Path

from ultralytics import YOLO


HERE = Path(__file__).resolve().parent
DEFAULT_RUNS_DIR = HERE / "runs"
DEFAULT_SOURCE = HERE / "test" / "images"
DEFAULT_PROJECT = HERE / "runs" / "predict"


def find_default_weights() -> Path | None:
    candidates = [
        DEFAULT_RUNS_DIR / "train" / "room_obb" / "weights" / "best.pt",
        DEFAULT_RUNS_DIR / "train" / "room_obb" / "weights" / "last.pt",
    ]
    for c in candidates:
        if c.exists():
            return c

    # Fallback: look for any best.pt under runs/train
    best = list((DEFAULT_RUNS_DIR / "train").glob("**/weights/best.pt"))
    if best:
        return sorted(best, key=lambda p: p.stat().st_mtime, reverse=True)[0]

    return None


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run inference with a trained room OBB model")
    default_weights = find_default_weights()
    parser.add_argument(
        "--weights",
        default=str(default_weights) if default_weights else "yolov8n-obb.pt",
        help="Path to weights (best.pt/last.pt) or a base model name",
    )
    parser.add_argument(
        "--source",
        default=str(DEFAULT_SOURCE),
        help="Image, folder, or glob. Default: Room Segmentation/test/images",
    )
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--conf", type=float, default=0.25)
    parser.add_argument("--device", default=None)
    parser.add_argument("--project", default=str(DEFAULT_PROJECT))
    parser.add_argument("--name", default="room_obb")
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    os.chdir(HERE)

    model = YOLO(args.weights)
    model.predict(
        source=args.source,
        imgsz=args.imgsz,
        conf=args.conf,
        device=args.device,
        project=args.project,
        name=args.name,
        save=True,
    )


if __name__ == "__main__":
    main()
