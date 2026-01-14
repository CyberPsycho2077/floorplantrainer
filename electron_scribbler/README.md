# Electron Scribbler (mask PNG)

Minimal Electron app to draw a **scribble mask PNG** aligned to a floorplan image.

## What you get
- Open an image
- Draw fast freehand scribbles with a brush size slider
- Save a `*_scribble_mask.png` where:
  - black = background
  - white = scribble

This mask plugs directly into the Python engine via `--scribble-mask`.

## Run

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer\electron_scribbler"

# install
npm install

# start
npm run start
```

## Notes
- The saved mask is the **same resolution** as the opened image.
- If you want to run ML models at 640x640, open the 640x640 version of the image (or add a resize step later).
