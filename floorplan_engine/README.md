# floorplan_engine (math-first)

This module is the start of the **scribble-guided, deterministic** reconstruction engine described in `doc1.md` and `doc2.md`.

## What it does (current MVP)

Given:
- an input floorplan image
- a **CubiCasa wall mask** image (binary)
- a **scribble mask PNG** (recommended): mouse-drawn raster mask aligned to the image

It:
1) skeletonizes the scribble mask into 1px centerlines (then Manhattan-snaps)
2) aligns the centerlines to the wall mask via a small deterministic translation search
3) estimates a global wall thickness from the wall mask
4) buffers/offsets centerlines into a solid wall polygon
5) writes debug artifacts (GeoJSON + overlay PNG)

## Scribble mask PNG format (recommended)

- A single-channel or RGB image where **white = scribble** and **black = background**.
- Must be the **same width/height** as the image you are processing (or you must resize it identically).
- Brush thickness is a UX tolerance knob: thicker brush makes fast/sloppy drawing still overlap the real walls.

## Scribble JSON format (optional)

```json
{
  "image_size": [640, 640],
  "strokes": [
    [[x0, y0], [x1, y1], [x2, y2]],
    [[x0, y0], [x1, y1]]
  ]
}
```

Rules:
- Points must be in **pixel coordinates of the same image you display to the user**.
- If your UI displays a resized image, either:
  - capture scribble points in that resized pixel space, OR
  - store the view transform and convert back to original pixels.

## Run

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python -m floorplan_engine.cli `
  --image "openings model\test\images\10000_png.rf.aa166a732666b9d401eb2687b2a917b7.jpg" `
  --walls-mask "<path-to-cubicasa_walls_mask.png>" `
  --scribble-mask "<path-to-scribble_mask.png>" `
  --out "artifacts_engine"
```

Outputs go to the `--out` folder:
- `centerlines.geojson`
- `walls.geojson`
- `overlay.png`
- `report.json`

## Notes

- This is intentionally **math-first**: topology comes from the scribble.
- Openings cutouts and room region polygonization are planned next steps.
