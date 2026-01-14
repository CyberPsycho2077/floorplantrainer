# Models in this workspace

This repo currently has **three model components** that we can run locally:

1) **Openings detector** (doors + windows) — YOLOv8 (axis-aligned detection)
2) **Rooms model** ("Room Segmentation" dataset) — YOLOv8 **OBB** (rotated boxes)
3) **Walls mask generator** — CubiCasa5K-based inference (binary wall mask)

It also includes a combined runner for **Walls + Openings**.

---

## 1) Openings detector (doors + windows)

**Purpose**
- Detect doors and windows in floorplan images.

**Model type**
- Ultralytics YOLOv8 detection
- Classes: `door`, `window`

**Weights**
- Curated weights:
  - `openings model/artifacts/weights/best.pt`
  - `openings model/artifacts/weights/last.pt`

**Dataset / license**
- Roboflow Universe dataset: https://universe.roboflow.com/windowsdoorsinfloorplans/doors-windows-9k
- License note (per `openings model/docs/README.dataset.txt`): **CC BY 4.0**

**Run (predict)**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer\openings model"
..\.venv\Scripts\Activate.ps1
python .\predict_yolo.py --source test\images --device 0 --save
```

**Train**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer\openings model"
..\.venv\Scripts\Activate.ps1
python .\train_yolo.py --model yolov8n.pt --epochs 100 --imgsz 640 --batch 8 --device 0 --workers 0 --name doors_windows_full
```

**Windows note**
- Use `--workers 0` on Windows (prevents shared-memory / dataloader issues).

---

## 2) Rooms model ("Room Segmentation" folder) — YOLOv8 OBB

**Purpose**
- This is currently a *room region / room-like* detector trained from the Roboflow export in `Room Segmentation/`.

**Important: it is not pixel-mask segmentation**
- Despite the folder name, the Roboflow export is explicitly:
  - **YOLOv8 Oriented Object Detection format** (rotated boxes / 8-point polygons)
  - See `Room Segmentation/README.roboflow.txt`

**Model type**
- Ultralytics YOLOv8 **OBB** (rotated box detection)
- Class: `room`

**Weights (trained locally)**
- `Room Segmentation/runs/train/room_obb_full/weights/best.pt`
- `Room Segmentation/runs/train/room_obb_full/weights/last.pt`

**Latest full-train metrics (validation)**
- From the final training log (100 epochs):
  - Precision $\approx 0.936$
  - Recall $\approx 0.910$
  - mAP50 $\approx 0.960$
  - mAP50-95 $\approx 0.870$

**Dataset / license**
- Roboflow Universe dataset: https://universe.roboflow.com/nirwana/room-segmentation-o7iga
- License note (per `Room Segmentation/README.dataset.txt`): **CC BY 4.0**

**Run (predict)**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\"Room Segmentation"\predict_room_obb.py `
  --weights .\"Room Segmentation"\runs\train\room_obb_full\weights\best.pt `
  --source .\"Room Segmentation"\test\images `
  --device 0
```

**Train**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\"Room Segmentation"\train_room_obb.py `
  --model yolov8n-obb.pt `
  --epochs 100 `
  --imgsz 640 `
  --batch 8 `
  --device 0 `
  --workers 0 `
  --name room_obb_full
```

**Known data issue**
- A small number of labels have out-of-bounds normalized coordinates; Ultralytics logs them as "corrupt" and skips them.

---

## 3) Walls mask generator (CubiCasa5K-based)

**Purpose**
- Produce a **binary wall mask** from a floorplan image.

**Model type**
- CubiCasa5K / floortrans-derived inference that outputs `cubicasa_walls_mask.png`.

**Weights**
- `wallgen_cubicasa_standalone/models/cubicasa/model_best_val_loss_var.pkl`

**Licensing note**
- The CubiCasa5K upstream in this workspace indicates **CC BY-NC 4.0** (non-commercial).
- See `wallgen_cubicasa_standalone/README.md` and `wallgen_cubicasa_standalone/THIRD_PARTY_NOTICES.md`.

**Run (walls only)**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python -m wallgen_cubicasa.cli `
  --input "<image.png>" `
  --out "<out_dir>" `
  --weights .\wallgen_cubicasa_standalone\models\cubicasa\model_best_val_loss_var.pkl
```

---

## 4) Combined runner: Walls + Openings

**Purpose**
- Run CubiCasa walls + YOLO doors/windows on the same image and save outputs side-by-side.

**Runner script**
- `wallgen_cubicasa_standalone/infer_walls_and_openings.py`

**Run**
```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\wallgen_cubicasa_standalone\infer_walls_and_openings.py `
  --image "openings model\test\images\10000_png.rf.aa166a732666b9d401eb2687b2a917b7.jpg" `
  --cubicasa-weights .\wallgen_cubicasa_standalone\models\cubicasa\model_best_val_loss_var.pkl `
  --device 0 `
  --save
```

**Outputs**
- `wallgen_cubicasa_standalone/artifacts_walls_and_openings/<image_stem>/walls/`
- `wallgen_cubicasa_standalone/artifacts_walls_and_openings/<image_stem>/openings/`

---

## Notes / next integration step

- We can extend the combined runner to include **Rooms OBB** prediction as well (Walls + Openings + Rooms).
- If you want true pixel-wise room polygons, we’ll need a **segmentation** dataset/model (YOLOv8-seg or mask-based) rather than OBB.

---

## Elevations → opening heights (manual-first)

If you have elevation screenshots (orthographic drawings), you can annotate opening rectangles and transfer their sill/head heights onto the plan openings authored as `opening_cuts`.

Workflow doc:
- [docs/elevations_openings_workflow.md](docs/elevations_openings_workflow.md)
