# floorplantrainer

This repo is set up for a fast “author walls/openings → deterministic engine → AI validation” loop.

## Quick start
- Start here: [START_HERE.md](START_HERE.md)
- Implementation status / roadmap: [CHECKLIST.md](CHECKLIST.md)
- Models overview (paths + notes): [MODELS.md](MODELS.md)
- Heat-loss CAD evaluation + build roadmap: [docs/heat_loss_cad_software_evaluation_and_roadmap.md](docs/heat_loss_cad_software_evaluation_and_roadmap.md)

## Project layout (high level)
- [electron_scribbler/](electron_scribbler/) — authoring UI (scribble + opening cuts)
- [floorplan_engine/](floorplan_engine/) — deterministic reconstruction (centerlines + wall polygons)
- [wallgen_cubicasa_standalone/](wallgen_cubicasa_standalone/) — CubiCasa wall mask (validator/sensor)
- [openings model/](openings%20model/) — YOLO openings dataset/training scripts
- [Room Segmentation/](Room%20Segmentation/) — YOLO OBB rooms dataset/training scripts
- [artifacts_runs/](artifacts_runs/) — generated run outputs (ignored)
- [examples/](examples/) — local example images/masks for quick testing

## Notes
- Keep generated outputs inside `artifacts_runs/` (or another artifacts folder) to avoid cluttering the repo root.
