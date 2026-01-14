# Start Here: Scribble → Final Walls + AI QA (MVP loop)

This is the fastest loop to "get the ball rolling" using what you already have:

1) **Draw scribble mask** (Electron) → this is the *final* wall mask
2) **Run the math-first engine** (Python) using the scribble mask
3) **Run AI validation** (CubiCasa) in parallel → PASS/WARN/FAIL + diff overlay
4) *(Optional)* **Doors/windows**: paint an openings hint mask + run YOLO gated to those regions

---

## Step 0: Pick one test image

Use any floorplan image you already have, for example:
- `openings model/test/images/...jpg`

If you want a known-good local sample, see:
- `examples/testgroundfloor.png`

Important: the scribble mask and wall mask must be the **same width/height** as the image you feed into the engine.

---

## Step 1: Draw the scribble mask (Electron)

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer\electron_scribbler"
npm install
npm run start
```

If you accidentally run `npm run start` from the repo root, it will fail (no root `package.json`).
Alternative: from repo root you can run `powershell -ExecutionPolicy Bypass -File .\run_scribbler.ps1`.

- Open the SAME image you will process
- Scribble quickly over wall centerlines (thick brush is fine)
- Save the mask PNG

To create an openings hint mask (doors/windows):
- Switch Mode to **Openings hint**
- Paint quick highlights where openings are
- Save (it will export a companion `*_openings_hint_mask.png` next to your scribble mask)

---

## Step 2: Run the pipeline (scribble drives, AI validates)

Use the runner script so the outputs are nicely organized and you get an AI QA score:

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force

\run_mvp.ps1 `
  -ImagePath "<IMAGE_PATH>" `
  -ScribbleMaskPath "<PATH_TO_saved_scribble_mask.png>" `
  -WallgenDevice cpu `
  -AlignSearch 8 `
  -CubiCasaAsValidator
```

Key outputs in the run folder:
- `engine/final_walls_mask.png` (final walls mask used by the engine)
- `engine/overlay.png` and `engine/overlay_walls.png`
- `engine/overlay_validator_diff.png` (AI vs final walls)
- `engine/report.json` (includes `AI Validation: PASS/WARN/FAIL` metrics)

---

## Step 3 (optional): Doors/windows with a freehand openings hint mask

Workflow:
1) Paint a quick highlight mask over openings locations (doors/windows)
2) Run YOLO, but **filter detections** to only those overlapping your highlighted regions

This is a high-leverage human-in-the-loop trick: you can lower YOLO confidence for higher recall, while keeping precision by gating to your hint mask.

```powershell
\run_mvp.ps1 `
  -ImagePath "<IMAGE_PATH>" `
  -ScribbleMaskPath "<PATH_TO_saved_scribble_mask.png>" `
  -WallgenDevice cpu `
  -AlignSearch 8 `
  -CubiCasaAsValidator `
  -RunOpenings `
  -OpeningsHintMaskPath "<PATH_TO_openings_hint_mask.png>" `
  -OpeningsHintRoi `
  -OpeningsDevice 0 `
  -OpeningsConf 0.10
```

Outputs:
- `openings/predict/openings_filtered.json`
- `openings/predict/openings_hint_overlay.png`

---

## Advanced: run the engine directly

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python -m floorplan_engine.cli `
  --image "<IMAGE_PATH>" `
  --walls-mask "<PATH_TO_saved_scribble_mask.png>" `
  --validator-walls-mask "<PATH_TO_cubicasa_walls_mask.png>" `
  --scribble-mask "<PATH_TO_saved_scribble_mask.png>" `
  --out "artifacts_engine"
```

Outputs:
- `artifacts_engine/overlay.png` (visual sanity check)
- `artifacts_engine/walls.geojson` (vector walls)
- `artifacts_engine/centerlines.geojson` (vector skeleton)

---

## If it looks off

- Try increasing brush size when scribbling.
- Try increasing `--scribble-close` (default 5) to heal gaps:
  - e.g. `--scribble-close 11`
- If centerlines are shifted relative to the wall pixels, increase alignment search:
  - e.g. `--align-search 16`
