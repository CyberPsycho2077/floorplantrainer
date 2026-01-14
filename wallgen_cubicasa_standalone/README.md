# wallgen_cubicasa (standalone)

Standalone **preprocessing + CubiCasa walls** pipeline (NO scribbles, NO Electron).

This folder is designed to be copied into a separate repo and run on its own.

## What it does

Given an input floorplan image:
- optionally runs deterministic preprocessing (edge-preserving denoise + contrast normalization)
- runs CubiCasa5K model inference to produce a **binary walls mask**
- writes artifacts:
  - `preprocessed.png`
  - `cubicasa_walls_mask.png`
  - `report.json`

## Requirements

- Python 3.12 recommended (Torch wheels are typically not available on Python >= 3.13)
- A CubiCasa5K model checkpoint (e.g. `model_best_val_loss_var.pkl`)
- Torch (CPU is fine) to run inference.

### Licensing note

This folder vendors a minimal subset of the CubiCasa5K `floortrans` model code for inference.
The upstream CubiCasa5K repo in this workspace indicates a **CC BY-NC 4.0** license (non-commercial).
See `THIRD_PARTY_NOTICES.md` in this folder.

## Install

From this folder:

- `python -m pip install -r requirements.txt`

## Run

- `python -m wallgen_cubicasa.cli --input <image.png> --out <out_dir> --weights <model_best_val_loss_var.pkl>`

Examples (inside Heatbox repo):

- `python -m wallgen_cubicasa.cli --input ../testgroundfloor.png --out ../artifacts_wallgen_cubicasa_standalone --weights ../python/models/cubicasa/model_best_val_loss_var.pkl`

## Notes

- Preprocessing is intentionally conservative to preserve pixel alignment.
- Output `cubicasa_walls_mask.png` is single-channel `L` (0 background, 255 wall).
