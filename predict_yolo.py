from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO


def find_latest_best_weights(runs_dir: Path = Path("runs")) -> Path | None:
    if not runs_dir.exists():
        return None
    candidates = list(runs_dir.rglob("weights/best.pt"))
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run inference with a trained YOLOv8 model")
    parser.add_argument(
        "--weights",
        default=None,
        help="Path to trained weights (.pt)",
    )
    parser.add_argument(
        "--source",
        default="test/images",
        help="Image file, folder, glob, or video source",
    )
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument(
        "--device",
        default=None,
        help="e.g. 0 for first GPU, 'cpu' for CPU. Default lets Ultralytics choose.",
    )
    parser.add_argument("--conf", type=float, default=0.25)
    parser.add_argument("--save", action="store_true", help="Save visualized predictions")
    parser.add_argument("--project", default="runs/predict")
    parser.add_argument("--name", default="doors_windows")

    # Optional human-in-the-loop gating
    parser.add_argument(
        "--hint-mask",
        default=None,
        help=(
            "Optional binary-ish mask (png) where user painted/marked openings regions. "
            "If provided, detections are filtered to those overlapping the hint mask."
        ),
    )
    parser.add_argument(
        "--hint-dilate",
        type=int,
        default=8,
        help="Dilate the hint mask by this many pixels to be forgiving (0 disables).",
    )
    parser.add_argument(
        "--hint-min-overlap",
        type=float,
        default=0.01,
        help="Minimum overlap fraction (hint pixels / bbox pixels) to keep a detection.",
    )
    parser.add_argument(
        "--save-hint-overlay",
        action="store_true",
        help="Save a debug overlay (hint mask + kept/rejected boxes) next to outputs.",
    )
    parser.add_argument(
        "--hint-roi",
        action="store_true",
        help=(
            "If set with --hint-mask, runs YOLO only on crops derived from the hint mask regions "
            "(often improves recall/precision on small openings)."
        ),
    )
    parser.add_argument("--hint-roi-margin", type=int, default=48, help="ROI crop margin in pixels.")
    parser.add_argument("--hint-roi-min-area", type=int, default=50, help="Min connected-component area to form an ROI.")
    parser.add_argument("--hint-roi-max", type=int, default=64, help="Max number of ROIs (largest components kept).")
    parser.add_argument("--roi-nms-iou", type=float, default=0.55, help="IoU threshold for merging duplicate detections across ROIs.")
    return parser.parse_args()


def _load_hint_mask(path: Path, *, shape_hw: tuple[int, int], dilate_px: int) -> np.ndarray:
    m = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if m is None:
        raise FileNotFoundError(f"Failed to read hint mask: {path}")
    if m.shape[:2] != shape_hw:
        raise ValueError(f"Hint mask size {m.shape[:2]} does not match image size {shape_hw}")
    hm = (m > 0).astype(np.uint8)
    d = int(max(0, dilate_px))
    if d > 0:
        k = int(2 * d + 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        hm = cv2.dilate(hm, kernel, iterations=1)
    return hm


def _bbox_overlap_frac(hint: np.ndarray, xyxy: tuple[int, int, int, int]) -> float:
    x0, y0, x1, y1 = xyxy
    x0 = int(max(0, min(int(hint.shape[1]), x0)))
    x1 = int(max(0, min(int(hint.shape[1]), x1)))
    y0 = int(max(0, min(int(hint.shape[0]), y0)))
    y1 = int(max(0, min(int(hint.shape[0]), y1)))
    if x1 <= x0 or y1 <= y0:
        return 0.0
    box_area = float((x1 - x0) * (y1 - y0))
    if box_area <= 0:
        return 0.0
    overlap = float(np.sum(hint[y0:y1, x0:x1] > 0))
    return float(overlap / box_area)


def _iou_xyxy(a: np.ndarray, b: np.ndarray) -> float:
    ax0, ay0, ax1, ay1 = [float(v) for v in a.tolist()]
    bx0, by0, bx1, by1 = [float(v) for v in b.tolist()]
    ix0 = max(ax0, bx0)
    iy0 = max(ay0, by0)
    ix1 = min(ax1, bx1)
    iy1 = min(ay1, by1)
    iw = max(0.0, ix1 - ix0)
    ih = max(0.0, iy1 - iy0)
    inter = iw * ih
    a_area = max(0.0, ax1 - ax0) * max(0.0, ay1 - ay0)
    b_area = max(0.0, bx1 - bx0) * max(0.0, by1 - by0)
    denom = a_area + b_area - inter
    return float(inter / denom) if denom > 0 else 0.0


def _nms_per_class(dets: list[dict], iou_thres: float) -> list[dict]:
    if not dets:
        return dets
    out: list[dict] = []
    by_cls: dict[int, list[dict]] = {}
    for d in dets:
        by_cls.setdefault(int(d["cls"]), []).append(d)

    for cls_id, items in by_cls.items():
        items = sorted(items, key=lambda x: float(x.get("conf", 0.0)), reverse=True)
        kept: list[dict] = []
        for d in items:
            bb = np.asarray(d["xyxy"], dtype=np.float32)
            ok = True
            for k in kept:
                bbk = np.asarray(k["xyxy"], dtype=np.float32)
                if _iou_xyxy(bb, bbk) >= float(iou_thres):
                    ok = False
                    break
            if ok:
                kept.append(d)
        out.extend(kept)

    return sorted(out, key=lambda x: float(x.get("conf", 0.0)), reverse=True)


def _hint_rois(hint: np.ndarray, *, margin: int, min_area: int, max_rois: int) -> list[tuple[int, int, int, int]]:
    h, w = hint.shape[:2]
    cc = (hint > 0).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(cc, connectivity=8)
    comps = []
    for k in range(1, int(n)):
        area = int(stats[k, cv2.CC_STAT_AREA])
        if area < int(min_area):
            continue
        x = int(stats[k, cv2.CC_STAT_LEFT])
        y = int(stats[k, cv2.CC_STAT_TOP])
        ww = int(stats[k, cv2.CC_STAT_WIDTH])
        hh = int(stats[k, cv2.CC_STAT_HEIGHT])
        comps.append((area, x, y, x + ww, y + hh))
    comps.sort(key=lambda t: t[0], reverse=True)
    comps = comps[: int(max_rois)]

    out = []
    m = int(max(0, margin))
    for _area, x0, y0, x1, y1 in comps:
        xx0 = max(0, x0 - m)
        yy0 = max(0, y0 - m)
        xx1 = min(w, x1 + m)
        yy1 = min(h, y1 + m)
        if xx1 > xx0 and yy1 > yy0:
            out.append((xx0, yy0, xx1, yy1))
    return out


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

    if args.hint_mask is None:
        model.predict(
            source=args.source,
            imgsz=args.imgsz,
            conf=args.conf,
            device=args.device,
            save=args.save,
            project=args.project,
            name=args.name,
        )
        return

    # Hint mask is only supported for single-image runs (the intended workflow).
    source_path = Path(args.source)
    if not source_path.exists() or source_path.is_dir():
        raise SystemExit("--hint-mask currently expects --source to be a single image file")

    img = cv2.imread(str(source_path), cv2.IMREAD_COLOR)
    if img is None:
        raise FileNotFoundError(f"Failed to read source image: {source_path}")

    hint_path = Path(args.hint_mask)
    hint = _load_hint_mask(hint_path, shape_hw=img.shape[:2], dilate_px=int(args.hint_dilate))
    min_ov = float(max(0.0, args.hint_min_overlap))

    out_dir = Path(args.project) / args.name
    out_dir.mkdir(parents=True, exist_ok=True)

    filtered: list[dict]
    rois = None
    if bool(args.hint_roi):
        rois = _hint_rois(
            hint,
            margin=int(args.hint_roi_margin),
            min_area=int(args.hint_roi_min_area),
            max_rois=int(args.hint_roi_max),
        )

        dets: list[dict] = []
        for (x0r, y0r, x1r, y1r) in rois:
            crop = img[y0r:y1r, x0r:x1r]
            if crop.size == 0:
                continue

            rr = model.predict(
                source=crop,
                imgsz=args.imgsz,
                conf=args.conf,
                device=args.device,
                save=False,
                verbose=False,
            )
            if not rr:
                continue
            r0 = rr[0]
            boxes = getattr(r0, "boxes", None)
            if boxes is None or boxes.xyxy is None:
                continue
            xyxy = boxes.xyxy.cpu().numpy()
            conf = boxes.conf.cpu().numpy() if boxes.conf is not None else np.zeros((xyxy.shape[0],), dtype=np.float32)
            cls = boxes.cls.cpu().numpy() if boxes.cls is not None else np.zeros((xyxy.shape[0],), dtype=np.float32)
            for i in range(int(xyxy.shape[0])):
                cx0, cy0, cx1, cy1 = [int(round(v)) for v in xyxy[i].tolist()]
                fx0 = int(cx0 + x0r)
                fy0 = int(cy0 + y0r)
                fx1 = int(cx1 + x0r)
                fy1 = int(cy1 + y0r)
                ov = _bbox_overlap_frac(hint, (fx0, fy0, fx1, fy1))
                if ov < min_ov:
                    continue
                ci = int(round(float(cls[i])))
                dets.append(
                    {
                        "cls": ci,
                        "name": str(getattr(model, "names", {}).get(ci, ci)),
                        "conf": float(conf[i]),
                        "xyxy": [fx0, fy0, fx1, fy1],
                        "hint_overlap_frac": float(ov),
                        "roi": [int(x0r), int(y0r), int(x1r), int(y1r)],
                    }
                )

        filtered = _nms_per_class(dets, iou_thres=float(args.roi_nms_iou))
    else:
        # Full-image YOLO + post-filtering.
        results = model.predict(
            source=str(source_path),
            imgsz=args.imgsz,
            conf=args.conf,
            device=args.device,
            save=bool(args.save),
            project=args.project,
            name=args.name,
            verbose=False,
        )

        if not results:
            filtered = []
        else:
            r0 = results[0]
            boxes = getattr(r0, "boxes", None)
            if boxes is None or boxes.xyxy is None:
                filtered = []
            else:
                xyxy = boxes.xyxy.cpu().numpy()
                conf = boxes.conf.cpu().numpy() if boxes.conf is not None else np.zeros((xyxy.shape[0],), dtype=np.float32)
                cls = boxes.cls.cpu().numpy() if boxes.cls is not None else np.zeros((xyxy.shape[0],), dtype=np.float32)

                filtered = []
                for i in range(int(xyxy.shape[0])):
                    x0, y0, x1, y1 = [int(round(v)) for v in xyxy[i].tolist()]
                    ov = _bbox_overlap_frac(hint, (x0, y0, x1, y1))
                    if ov < min_ov:
                        continue
                    ci = int(round(float(cls[i])))
                    filtered.append(
                        {
                            "cls": ci,
                            "name": str(getattr(model, "names", {}).get(ci, ci)),
                            "conf": float(conf[i]),
                            "xyxy": [x0, y0, x1, y1],
                            "hint_overlap_frac": float(ov),
                        }
                    )

    (out_dir / "openings_filtered.json").write_text(
        json.dumps(
            {
                "source": str(source_path),
                "weights": str(weights),
                "hint_mask": str(hint_path),
                "hint": {"dilate_px": int(args.hint_dilate), "min_overlap": float(min_ov)},
                "method": "roi" if bool(args.hint_roi) else "full_image",
                "rois": rois,
                "detections": filtered,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    if args.save_hint_overlay:
        vis = img.copy()
        # overlay hint mask in yellow
        hm = (hint > 0)
        tint = np.zeros_like(vis)
        tint[hm] = (0, 255, 255)
        vis = cv2.addWeighted(vis, 1.0, tint, 0.25, 0)
        for d in filtered:
            x0, y0, x1, y1 = [int(v) for v in d["xyxy"]]
            color = (0, 200, 0)
            cv2.rectangle(vis, (x0, y0), (x1, y1), color, 2)
            label = f"{d['name']} {d['conf']:.2f} ov={d['hint_overlap_frac']:.2f}"
            cv2.putText(vis, label, (x0, max(0, y0 - 5)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, color, 1)
        if rois:
            for (x0r, y0r, x1r, y1r) in rois:
                cv2.rectangle(vis, (int(x0r), int(y0r)), (int(x1r), int(y1r)), (0, 140, 255), 2)
        cv2.imwrite(str(out_dir / "openings_hint_overlay.png"), vis)


if __name__ == "__main__":
    main()
