# Walls + Openings (non-commercial)

This repo includes:
- `wallgen_cubicasa_standalone/`: CubiCasa5K-based wall mask generation.
- `openings model/`: YOLOv8 model for doors/windows.

## Licensing note
The included CubiCasa5K inference code is marked as **CC BY-NC 4.0** (non-commercial) per `wallgen_cubicasa_standalone/README.md`.

## One-command inference
This runs BOTH:

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\wallgen_cubicasa_standalone\infer_walls_and_openings.py \
  --image "openings model\test\images\10000_png.rf.aa166a732666b9d401eb2687b2a917b7.jpg" \
  --cubicasa-weights ".\\wallgen_cubicasa_standalone\\models\\cubicasa\\model_best_val_loss_var.pkl" \
  --device 0 \
  --save
```

Outputs go to:
- `artifacts_walls_and_openings/<image_stem>/walls/`
- `artifacts_walls_and_openings/<image_stem>/openings/`
