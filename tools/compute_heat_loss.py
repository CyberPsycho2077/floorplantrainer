"""Compute a baseline heat-loss report from a `project.json`.

This is the first runnable heat-loss MVP:
- Loads explicit room polygons and optional opening polygons.
- Computes simple transmission (U*A*ΔT) + ventilation (0.33*ACH*V*ΔT).
- Derives roof/floor exposure from storey footprint overlaps (tolerant of slivers).

It is intentionally conservative and emits warnings instead of auto-correcting geometry.

Example:

Run from the repo root:

    python .\\tools\\compute_heat_loss.py --project .\\examples\\heat_loss_demo\\project.json --out .\\artifacts_runs\\heat_loss_demo
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from floorplan_engine.heat_loss import compute_heat_loss, load_project
from floorplan_engine.heat_loss.calc import heat_loss_result_to_json


def _parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True, help="Path to project.json")
    ap.add_argument("--out", required=True, help="Output directory")
    ap.add_argument("--overlap-buffer-m", type=float, default=0.05, help="Overlap buffer to suppress sliver exposures")
    ap.add_argument("--sliver-area-m2", type=float, default=0.10, help="Ignore exposed regions below this area")
    return ap.parse_args()


def main() -> int:
    args = _parse_args()

    project_path = Path(args.project)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    project = load_project(project_path)

    result = compute_heat_loss(
        project,
        overlap_buffer_m=float(args.overlap_buffer_m),
        sliver_area_m2=float(args.sliver_area_m2),
    )

    (out_dir / "heat_loss_report.json").write_text(
        json.dumps(heat_loss_result_to_json(result), indent=2),
        encoding="utf-8",
    )

    # Convenience: a tiny summary file for quick diffs.
    summary = {
        "method": result.method,
        "q_total_w": result.q_total_w,
        "rooms": [
            {
                "storey": r.storey_id,
                "room": r.room_id,
                "q_total_w": r.q_total_w,
                "q_trans_w": r.q_trans_w,
                "q_vent_w": r.q_vent_w,
                "area_m2": r.area_m2,
            }
            for r in result.rooms
        ],
        "validations": [
            {"level": v.level, "code": v.code, "message": v.message, "where": v.where}
            for v in result.validations
        ],
    }
    (out_dir / "heat_loss_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    # Exit non-zero on FAIL validations.
    if any(v.level == "FAIL" for v in result.validations):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
