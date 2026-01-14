from __future__ import annotations

import argparse
import os
from pathlib import Path

from ultralytics import YOLO


HERE = Path(__file__).resolve().parent
DEFAULT_DATA = HERE / "data.yaml"
DEFAULT_PROJECT = HERE / "runs" / "train"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Train a YOLOv8 OBB model (rotated boxes) for room detection"
    )
    parser.add_argument("--data", default=str(DEFAULT_DATA), help="Path to data.yaml")
    parser.add_argument(
        "--model",
        default="yolov8n-obb.pt",
        help="Base OBB model to finetune (e.g. yolov8n-obb.pt, yolov8s-obb.pt) or a weights path",
    )
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument(
        "--device",
        default=None,
        help="e.g. 0 for first GPU, 'cpu' for CPU. Default lets Ultralytics choose.",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Resume training from the previous checkpoint (use --model pointing at a run's last.pt).",
    )
    parser.add_argument("--project", default=str(DEFAULT_PROJECT))
    parser.add_argument("--name", default="room_obb")
    default_workers = 0 if os.name == "nt" else 8
    parser.add_argument(
        "--workers",
        type=int,
        default=default_workers,
        help="Dataloader workers. Windows often needs 0 to avoid shared-memory errors.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    # Ultralytics resolves relative dataset paths against the current working directory.
    # Keep runs and dataset paths stable by running from this folder.
    os.chdir(HERE)

    model = YOLO(args.model)
    model.train(
        data=args.data,
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        workers=args.workers,
        project=args.project,
        name=args.name,
        resume=args.resume,
    )

    # Quick eval on validation split
    model.val(data=args.data, device=args.device, workers=args.workers)


if __name__ == "__main__":
    main()
