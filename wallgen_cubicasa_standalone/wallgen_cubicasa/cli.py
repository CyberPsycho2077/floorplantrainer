from __future__ import annotations

import argparse
from pathlib import Path

from .pipeline import run_wallgen


def main() -> int:
    ap = argparse.ArgumentParser(description="Standalone preprocessing + CubiCasa walls (no scribbles).")
    ap.add_argument("--input", required=True, help="Path to input floorplan image (png/jpg).")
    ap.add_argument("--out", required=True, help="Output folder.")
    ap.add_argument("--weights", required=True, help="Path to CubiCasa weights (.pkl).")
    ap.add_argument("--device", default="cpu", help="torch device: cpu or cuda")
    ap.add_argument("--no-preprocess", action="store_true", help="Skip preprocessing step.")

    args = ap.parse_args()

    report = run_wallgen(
        input_path=Path(args.input),
        out_dir=Path(args.out),
        weights_path=Path(args.weights),
        preprocess=not args.no_preprocess,
        device=args.device,
    )

    print("OK")
    print("out_dir=", report.out_dir)
    print("walls_ratio=", report.walls_ratio)
    if report.warnings:
        print("warnings=", report.warnings)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
