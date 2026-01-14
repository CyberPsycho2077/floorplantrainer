# Openings model (doors + windows)

This folder contains the local YOLOv8 project used to train and run an **openings detector** for floorplan images.

## Links
- Dataset (Roboflow): https://universe.roboflow.com/windowsdoorsinfloorplans/doors-windows-9k
- Model page: https://universe.roboflow.com/windowsdoorsinfloorplans/doors-windows-9k/model/1
- Room segmentation reference (future fusion): https://universe.roboflow.com/nirwana/room-segmentation-o7iga

## Quickstart
From this folder:

```powershell
cd "openings model"
..\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# Predict using latest/best weights (auto-finds under runs/)
python .\predict_yolo.py --source test\images --device 0 --save
```

## Weights
Training outputs live under `runs/`.
- Use `runs/**/weights/best.pt` for inference.
- `artifacts/weights/` is an optional curated copy.

## License
See `docs/README.dataset.txt` for dataset license notes (CC BY 4.0).
