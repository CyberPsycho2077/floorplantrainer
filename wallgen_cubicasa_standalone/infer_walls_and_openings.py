from __future__ import annotations

import argparse
import sys
from pathlib import Path


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Run CubiCasa wall mask + YOLO doors/windows on a single floorplan image"
    )
    ap.add_argument("--image", required=True, help="Path to input floorplan image (png/jpg).")
    ap.add_argument(
        "--cubicasa-weights",
        required=True,
        help="Path to CubiCasa5K checkpoint (.pkl), e.g. model_best_val_loss_var.pkl",
    )
    ap.add_argument(
        "--openings-weights",
        default=str(
            Path(__file__).resolve().parent.parent
            / "openings model"
            / "artifacts"
            / "weights"
            / "best.pt"
        ),
        help="Path to YOLO openings weights (.pt). Defaults to openings model/artifacts/weights/best.pt",
    )
    ap.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent / "artifacts_walls_and_openings"),
        help="Output directory (a subfolder per input image will be created).",
    )
    ap.add_argument(
        "--device",
        default=None,
        help="Device for YOLO (e.g. 0, 'cpu'). CubiCasa uses --cubicasa-device.",
    )
    ap.add_argument(
        "--cubicasa-device",
        default="cpu",
        help="Device for CubiCasa walls: 'cpu' or 'cuda'. Default cpu.",
    )
    ap.add_argument(
        "--no-preprocess",
        action="store_true",
        help="Skip the deterministic preprocessing step for CubiCasa.",
    )
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--conf", type=float, default=0.25)
    ap.add_argument("--save", action="store_true", help="Save YOLO visualizations")
    return ap.parse_args()


def main() -> int:
    args = parse_args()

    root = Path(__file__).resolve().parent
    image_path = Path(args.image)
    out_root = Path(args.out)
    out_dir = out_root / image_path.stem
    out_dir.mkdir(parents=True, exist_ok=True)

    # --- CubiCasa walls ---
    # This script lives inside wallgen_cubicasa_standalone/.
    # Ensure this folder is importable (for `import wallgen_cubicasa...`).
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))

    from wallgen_cubicasa.pipeline import run_wallgen  # type: ignore

    report = run_wallgen(
        input_path=image_path,
        out_dir=out_dir / "walls",
        weights_path=Path(args.cubicasa_weights),
        preprocess=not args.no_preprocess,
        device=str(args.cubicasa_device),
    )

    # --- YOLO openings (doors/windows) ---
    openings_weights = Path(args.openings_weights)
    if not openings_weights.exists():
        raise FileNotFoundError(
            f"Openings weights not found: {openings_weights}. Train or pass --openings-weights."
        )

    from ultralytics import YOLO

    model = YOLO(str(openings_weights))
    model.predict(
        source=str(image_path),
        imgsz=int(args.imgsz),
        conf=float(args.conf),
        device=args.device,
        save=bool(args.save),
        project=str(out_dir / "openings"),
        name="predict",
    )

    print("OK")
    print("out_dir=", str(out_dir))
    print("walls_ratio=", getattr(report, "walls_ratio", None))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
