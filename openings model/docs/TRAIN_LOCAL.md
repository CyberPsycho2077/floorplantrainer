# Train a local doors/windows model (YOLOv8)

This dataset is already in **YOLOv8** format (see `README.roboflow.txt`).

## 1) Create a virtualenv

From the repo root:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```

Then run everything from the openings project folder:

```powershell
cd "openings model"
```

If PowerShell blocks activation, run once:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## 2) Train

```powershell
python .\train_yolo.py --model yolov8n.pt --epochs 100 --imgsz 640 --device 0
```

Notes:
- GPU: omit `--device` to auto-select, or use `--device 0`.
- CPU: use `--device cpu` (training will be slower).
- Windows: if you hit a PyTorch shared-memory error (often error code 1455), add `--workers 0`.

Training outputs go under `runs/` (Ultralytics creates a run folder per training).

## 3) Validate / predict

Run prediction on the test set and save visualizations:

```powershell
python .\predict_yolo.py --source test\images --save
```

Outputs go under `runs/` (Ultralytics creates a run folder for predictions).

## 4) Export (optional)

Export to ONNX for easier local deployment:

```powershell
python .\export_yolo.py --format onnx
```

## Classes

This dataset has 2 classes:
- door
- window
