from __future__ import annotations

import argparse
from pathlib import Path

from ultralytics import YOLO


HERE = Path(__file__).resolve().parent
DEFAULT_RUNS_DIR = HERE / "runs"


def find_latest_best_weights(runs_dir: Path = DEFAULT_RUNS_DIR) -> Path | None:
    if not runs_dir.exists():
        return None
    candidates = list(runs_dir.rglob("weights/best.pt"))
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export trained YOLOv8 weights to a deployable format")
    parser.add_argument(
        "--weights",
        default=None,
        help="Path to trained weights (.pt)",
    )
    parser.add_argument(
        "--format",
        default="onnx",
        help="Export format: onnx, torchscript, openvino, engine, coreml, tflite, ...",
    )
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument(
        "--device",
        default=None,
        help="e.g. 0 for first GPU, 'cpu' for CPU. Default lets Ultralytics choose.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    if args.weights is None:
        weights = find_latest_best_weights()
        if weights is None:
            raise FileNotFoundError(
                "No trained weights found under runs/. Train first (train_yolo.py) or pass --weights."
            )
    else:
        weights = Path(args.weights)
        if not weights.exists():
            raise FileNotFoundError(
                f"Weights not found: {weights}. Train first (train_yolo.py) or pass --weights."
            )

    model = YOLO(str(weights))
    model.export(format=args.format, imgsz=args.imgsz, device=args.device)


if __name__ == "__main__":
    main()
