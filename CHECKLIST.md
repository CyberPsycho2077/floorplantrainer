# Implementation Checklist

This checklist is ordered to maximize the **speed of getting a working end-to-end loop** first, then harden + improve quality.

Legend:
- [ ] not started
- [x] done

---

## 0) Repo / Environment Baseline

- [ ] Confirm `.venv` Python 3.12 is active and stable
- [ ] Confirm `torch` CUDA build is installed and GPU is usable for Ultralytics runs
- [ ] Confirm `opencv-python`, `numpy`, `scikit-image`, `shapely` installed (engine deps)
- [ ] Confirm all model weights exist at documented paths:
  - [ ] Openings YOLO weights present: `openings model/artifacts/weights/best.pt`
  - [ ] Room OBB weights present: `Room Segmentation/runs/train/room_obb_full/weights/best.pt`
  - [ ] CubiCasa weights present: `wallgen_cubicasa_standalone/models/cubicasa/model_best_val_loss_var.pkl`

---

## 1) Electron Scribbler (Mask PNG) — MVP

Goal: produce `*_scribble_mask.png` aligned to the exact pixel resolution of the chosen image.

- [x] Create Electron project scaffold (`electron_scribbler/`)
- [x] Open image from disk
- [x] Draw/erase with brush size slider
- [x] Save mask PNG (black bg, white scribble)
- [ ] Verify output correctness:
  - [ ] Mask dimensions exactly match opened image
  - [ ] White is nonzero scribble (no alpha-only mistakes)
  - [ ] Saved file loads cleanly in OpenCV (`cv2.imread(..., 0)`) as expected
- [ ] Developer hygiene:
  - [x] Ignore `electron_scribbler/node_modules/`
  - [ ] Add `electron_scribbler/.gitignore` (optional; if you prefer local-only ignores)

---

## 2) Wall Mask Inference (CubiCasa) — Repeatable CLI

Goal: produce `cubicasa_walls_mask.png` for the same input image.

- [ ] Verify `python -m wallgen_cubicasa.cli --help` works when run from `wallgen_cubicasa_standalone/`
- [ ] Run wall inference on 1 image and confirm outputs:
  - [ ] `cubicasa_walls_mask.png` exists
  - [ ] Mask resolution matches input image resolution
  - [ ] Mask has reasonable non-zero fraction (not all black / all white)
- [ ] Decide device policy:
  - [ ] CPU is acceptable for now, OR
  - [ ] Enable `--device cuda` if you want speed

---

## 3) Engine MVP: Scribble + Walls → Centerlines → Vector Walls

Goal: given `--walls-mask` + `--scribble-mask`, emit overlays + GeoJSON consistently.

- [ ] Run engine on 1 image with a simple scribble:
  - [ ] `python -m floorplan_engine.cli --image ... --walls-mask ... --scribble-mask ... --out artifacts_engine`
- [ ] Confirm outputs exist and are sane:
  - [ ] `overlay.png` (walls + centerlines overlay)
  - [ ] `scribble_mask_clean.png` and `scribble_skeleton.png` (debug)
  - [ ] `centerlines.geojson`
  - [ ] `walls.geojson`
- [ ] Validate hard constraints:
  - [ ] Engine rejects mismatched scribble/walls sizes with a clear error
  - [ ] Engine output is deterministic across runs (same inputs → same GeoJSON)

---

## 4) Engine Quality Knobs (Make It Easy To Tune)

- [ ] Alignment tuning:
  - [ ] Confirm `--align-search` has an obvious, documented effect
  - [ ] Add a quick “alignment score” to the report JSON (if not present)
- [ ] Scribble cleanup tuning:
  - [ ] Confirm `--scribble-close` repairs small gaps
  - [ ] Confirm `--scribble-open` removes speckles
- [ ] Simplification & snapping tuning:
  - [ ] `--rdp` behaves as expected (less jitter, same topology)
  - [ ] Manhattan snapping doesn’t destroy diagonals when you want diagonals

---

## 5) End-to-End Runner Script (One Command)

Goal: one script that takes `--image` and produces everything.

- [ ] Create a single runner script (PowerShell or Python) that:
  - [ ] Runs CubiCasa → produces wall mask
  - [ ] Prompts user to create/open scribble (or waits for scribble path)
  - [ ] Runs `floorplan_engine`
  - [ ] Outputs to a single timestamped folder
- [ ] Include a “smoke test” command for 1 known test image

---

## 6) Openings Integration (Cut Doors/Windows)

Goal: use YOLO openings to subtract holes from the vector wall polygons.

- [ ] Standardize coordinate mapping between:
  - [ ] Original image pixels
  - [ ] YOLO inference image (if resized/letterboxed)
  - [ ] Walls mask resolution
- [ ] Implement openings → wall cutout logic:
  - [ ] Convert detected boxes to polygons in image pixel space
  - [ ] Expand/normalize opening thickness (configurable)
  - [ ] Boolean-difference openings from wall polygons (Shapely)
- [ ] Debug outputs:
  - [ ] Overlay showing detected openings on top of walls
  - [ ] Overlay showing subtracted wall geometry

---

## 7) Room OBB Integration (Optional / Later)

Goal: use room oriented boxes for metadata or hints; avoid blocking the MVP.

- [ ] Decide purpose:
  - [ ] Labels only (name/type) OR
  - [ ] Use OBB to guide region assignment
- [ ] Add a runner to generate room OBB predictions for an image
- [ ] Export room OBBs as GeoJSON polygons

---

## 8) Output Formats & Interop

- [ ] Confirm GeoJSON coordinate convention (pixel space, origin at top-left)
- [ ] Add a `report.json` describing parameters + scores + warnings
- [ ] (Optional) Add SVG/DXF export only after GeoJSON is stable

---

## 9) Hardening / UX

- [ ] Improve Electron UX only if needed:
  - [ ] Clear visual indication of draw vs erase
  - [ ] Show brush cursor preview
  - [ ] Show mask-only preview toggle (optional)
- [ ] Better error messages for common failure modes (size mismatch, empty scribble)
- [ ] Add a small sample folder with one image + expected outputs (if licensing allows)

---

## 10) Performance / Reliability

- [ ] Ensure all steps run with `workers=0` where needed on Windows
- [ ] Avoid unnecessary resizes; keep one canonical resolution per run
- [ ] Cache intermediate outputs (wall mask, YOLO detections) for iterative tuning
