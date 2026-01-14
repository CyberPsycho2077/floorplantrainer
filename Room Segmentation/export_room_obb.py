from __future__ import annotations

import argparse
import os
from pathlib import Path

from ultralytics import YOLO


HERE = Path(__file__).resolve().parent
DEFAULT_RUNS_DIR = HERE / "runs" / "train" / "room_obb" / "weights"


def find_default_weights() -> Path | None:
    for name in ("best.pt", "last.pt"):
        p = DEFAULT_RUNS_DIR / name
        if p.exists():
            return p
    return None


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export trained room OBB model")
    default_weights = find_default_weights()
    parser.add_argument(
        "--weights",
        default=str(default_weights) if default_weights else "yolov8n-obb.pt",
        help="Path to weights to export (best.pt recommended)",
    )
    parser.add_argument(
        "--format",
        default="onnx",
        help="Export format (onnx, engine, torchscript, openvino, coreml, etc)",
    )
    parser.add_argument("--imgsz", type=int, default=640)
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    os.chdir(HERE)

    model = YOLO(args.weights)
    model.export(format=args.format, imgsz=args.imgsz)


if __name__ == "__main__":
    main()
