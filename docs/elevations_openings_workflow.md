# Elevation screenshots → opening heights (manual-first)

This workflow matches the project’s core idea:
- **Humans author the geometry** (plan openings + elevation rectangles)
- Code **propagates and validates** (matching + consistency checks)

You said your elevations are mostly **screenshots of plan/elevation drawings** (orthographic), so we can treat them as rectilinear images without full photogrammetry.

---

## Inputs

1) **Plan openings** (authoritative)
- Use the Electron Walls tool and create openings as **cuts** (right-click start/end).
- Save and you will get a `*_scribble.json` that includes `opening_cuts`.

2) **Elevation screenshot** (authoritative for heights)
- A screenshot of the front/back/left/right elevation drawing.

3) **Manual scale + baseline** (authoritative)
- You’ll set:
  - `px_per_meter` for the elevation screenshot
  - `baseline_y` = pixel y where height is 0 (typically ground or the floor line)
- For the plan, you’ll set `plan_px_per_meter` (manual).

---

## Step A — Annotate openings on the elevation screenshot

Run the annotator:

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1
python .\tools\annotate_elevation.py --image "<ELEVATION_SCREENSHOT.png>" --px-per-meter 1000
```

In the OpenCV window:
- Drag **left mouse** to draw a rectangle for each opening (door/window/opening).
- Press:
  - `b` then click to set the **baseline**
  - `w` / `d` / `o` to label
  - `u` to undo last
  - `s` to save JSON

Output:
- `<image_stem>_elevation_anno.json`

---

## Step B — Choose which plan facade you’re matching

The matcher needs a facade direction in **plan pixel coordinates**.

For now, you provide two points (A->B) along the facade as `x,y` pairs.
- Example: `--facade-a 100,200 --facade-b 800,200`

Later, we can add a small plan-click helper, but this is enough to start.

---

## Step C — Match plan openings to elevation rectangles (transfer heights)

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\tools\match_openings_heights.py `
  --plan-scribble-json "<PLAN>_scribble.json" `
  --elevation-anno "<ELEVATION>_elevation_anno.json" `
  --plan-px-per-meter 500 `
  --facade-a 100,200 `
  --facade-b 800,200 `
  --facade-tolerance-px 25
```

Output:
- `<plan_stem>__facade_opening_heights.json`

If it warns about unmatched openings:
- Increase/decrease `--facade-tolerance-px` (how close plan cuts must be to that facade line)
- Or re-check the elevation annotation count/order

---

## What you get

A clean mapping:
- each plan `opening_cut` index → `sill_m`, `head_m`, `label`

This is enough to:
- validate openings against YOLO later
- subtract 3D opening voids from extruded walls (future step)
- repeat for all four facades

---

## Next easy upgrade (when you want it)

- Add a tiny “pick facade A/B” click tool on the plan image.
- Add optional `floor_lines` to the elevation annotation so sill/head heights can be snapped to the nearest storey.
