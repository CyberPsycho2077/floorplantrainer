"""Interactive annotator for elevation screenshots.

Goal: let you draw opening rectangles on an elevation screenshot (usually an orthographic
plan/elevation image), set a baseline (y=0) and a pixel-to-meter scale, and save a JSON file.

This keeps the project philosophy: human annotations are authoritative.

Controls (OpenCV window must be focused):
- Left mouse drag: draw rectangle (adds on release)
- Keys:
  - 'o' : label = opening (default)
  - 'w' : label = window
  - 'd' : label = door
  - 'u' : undo last rectangle
  - 'b' : set baseline (next left click sets baseline_y)
  - 'e' : set extents (next 2 left clicks set facade_left_x, facade_right_x)
  - 's' : save JSON
  - 'q' : quit

If you already know scale, pass --px-per-meter. Otherwise, you can still annotate and fill
scale later in the JSON.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal


Label = Literal["opening", "window", "door"]


@dataclass
class OpeningRect:
    label: Label
    x_left: float
    x_right: float
    y_top: float
    y_bottom: float


@dataclass
class ElevationAnnotation:
    image_path: str
    image_size: list[int]
    px_per_meter: float | None
    baseline_y: float | None
    facade_left_x: float | None
    facade_right_x: float | None
    openings: list[OpeningRect]


def _parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--image", required=True, help="Path to an elevation screenshot image (png/jpg).")
    p.add_argument(
        "--out",
        default=None,
        help="Output JSON path. Default: <image_stem>_elevation_anno.json next to image.",
    )
    p.add_argument(
        "--px-per-meter",
        type=float,
        default=None,
        help="Optional scale for the elevation image (pixels per meter).",
    )
    p.add_argument(
        "--baseline-y",
        type=float,
        default=None,
        help="Optional baseline y in pixels (height=0 at this y). Typically the ground/floor line.",
    )
    return p.parse_args()


def main() -> None:
    args = _parse_args()

    try:
        import cv2  # type: ignore
        import numpy as np  # type: ignore
    except Exception as e:  # pragma: no cover
        raise SystemExit(
            "Missing deps. Install at least opencv-python and numpy in your venv. "
            f"Original error: {e}"
        )

    image_path = Path(args.image)
    if not image_path.exists():
        raise SystemExit(f"Image not found: {image_path}")

    img = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if img is None:
        raise SystemExit(f"Failed to read image: {image_path}")

    h, w = img.shape[:2]

    out_path = Path(args.out) if args.out else image_path.with_name(f"{image_path.stem}_elevation_anno.json")

    ann = ElevationAnnotation(
        image_path=str(image_path),
        image_size=[int(w), int(h)],
        px_per_meter=args.px_per_meter,
        baseline_y=args.baseline_y,
        facade_left_x=None,
        facade_right_x=None,
        openings=[],
    )

    current_label: Label = "opening"

    drawing = False
    x0 = y0 = 0
    x1 = y1 = 0

    pending_mode: Literal["none", "baseline", "extents"] = "none"
    pending_extents: list[tuple[int, int]] = []

    def draw_overlay() -> "np.ndarray":
        canvas = img.copy()

        # existing rectangles
        for r in ann.openings:
            color = (255, 0, 0) if r.label == "window" else (0, 255, 0) if r.label == "door" else (0, 128, 255)
            cv2.rectangle(
                canvas,
                (int(r.x_left), int(r.y_top)),
                (int(r.x_right), int(r.y_bottom)),
                color,
                2,
            )

        # baseline
        if ann.baseline_y is not None:
            cv2.line(canvas, (0, int(ann.baseline_y)), (w, int(ann.baseline_y)), (0, 255, 255), 1)

        # extents
        if ann.facade_left_x is not None:
            cv2.line(canvas, (int(ann.facade_left_x), 0), (int(ann.facade_left_x), h), (255, 255, 0), 1)
        if ann.facade_right_x is not None:
            cv2.line(canvas, (int(ann.facade_right_x), 0), (int(ann.facade_right_x), h), (255, 255, 0), 1)

        # active draft rectangle
        if drawing:
            cv2.rectangle(canvas, (x0, y0), (x1, y1), (200, 200, 200), 1)

        # HUD
        hud = f"label={current_label} | openings={len(ann.openings)} | px_per_m={ann.px_per_meter} | baseline_y={ann.baseline_y}"
        cv2.putText(canvas, hud, (10, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
        if pending_mode != "none":
            cv2.putText(
                canvas,
                f"PENDING: {pending_mode}",
                (10, 45),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.6,
                (0, 255, 255),
                2,
                cv2.LINE_AA,
            )
        return canvas

    def on_mouse(event: int, x: int, y: int, flags: int, param: object) -> None:
        nonlocal drawing, x0, y0, x1, y1, pending_mode, pending_extents

        if event == cv2.EVENT_LBUTTONDOWN:
            if pending_mode == "baseline":
                ann.baseline_y = float(y)
                pending_mode = "none"
                return
            if pending_mode == "extents":
                pending_extents.append((x, y))
                if len(pending_extents) >= 2:
                    ann.facade_left_x = float(min(pending_extents[0][0], pending_extents[1][0]))
                    ann.facade_right_x = float(max(pending_extents[0][0], pending_extents[1][0]))
                    pending_extents = []
                    pending_mode = "none"
                return

            drawing = True
            x0, y0 = x, y
            x1, y1 = x, y

        elif event == cv2.EVENT_MOUSEMOVE and drawing:
            x1, y1 = x, y

        elif event == cv2.EVENT_LBUTTONUP and drawing:
            drawing = False
            x1, y1 = x, y
            xl = float(min(x0, x1))
            xr = float(max(x0, x1))
            yt = float(min(y0, y1))
            yb = float(max(y0, y1))
            # ignore tiny drags
            if (xr - xl) >= 2 and (yb - yt) >= 2:
                ann.openings.append(
                    OpeningRect(
                        label=current_label,
                        x_left=xl,
                        x_right=xr,
                        y_top=yt,
                        y_bottom=yb,
                    )
                )

    window_name = "Annotate Elevation"
    cv2.namedWindow(window_name, cv2.WINDOW_NORMAL)
    cv2.setMouseCallback(window_name, on_mouse)

    print("\nAnnotator controls:")
    print("  drag LMB: add rectangle")
    print("  o/w/d: set label (opening/window/door)")
    print("  u: undo last")
    print("  b: set baseline (next click)")
    print("  e: set extents (next 2 clicks) [optional]")
    print("  s: save JSON")
    print("  q: quit\n")

    while True:
        cv2.imshow(window_name, draw_overlay())
        key = cv2.waitKey(15) & 0xFF
        if key == 0xFF:
            continue
        if key == ord("q"):
            break
        if key == ord("o"):
            current_label = "opening"
        if key == ord("w"):
            current_label = "window"
        if key == ord("d"):
            current_label = "door"
        if key == ord("u") and ann.openings:
            ann.openings.pop()
        if key == ord("b"):
            pending_mode = "baseline"
        if key == ord("e"):
            pending_mode = "extents"
            pending_extents = []
        if key == ord("s"):
            out = asdict(ann)
            # dataclasses -> dict conversion keeps nested dataclasses as dicts automatically
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(out, indent=2), encoding="utf-8")
            print(f"Saved: {out_path}")

    cv2.destroyAllWindows()

    # autosave on quit if not saved? no: avoid surprises.


if __name__ == "__main__":
    main()
