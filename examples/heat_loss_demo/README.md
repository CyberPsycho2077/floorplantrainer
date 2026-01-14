# heat_loss_demo

This demo project is designed to exercise the tricky exposure case:

- A **two-storey main block** plus a **single-storey extension**.
- The extension’s ceiling is a roof (exposed) even though the building has a first floor.

Run:

```powershell
cd "c:\Users\hesh1\OneDrive\Desktop\Dev\floorplantrainer"
.\.venv\Scripts\Activate.ps1

python .\tools\compute_heat_loss.py `
  --project .\examples\heat_loss_demo\project.json `
  --out .\artifacts_runs\heat_loss_demo
```

Look at:
- `artifacts_runs/heat_loss_demo/heat_loss_summary.json`
- `artifacts_runs/heat_loss_demo/heat_loss_report.json`
