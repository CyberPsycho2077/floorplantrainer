"""Match plan opening cuts to elevation rectangles to transfer sill/head heights.

Assumptions (kept intentionally simple):
- Elevations are orthographic-ish screenshots (no strong perspective).
- Plan openings come from Electron's `opening_cuts` in the scribble JSON.
- User provides which facade to process by specifying a line segment (A->B) in plan pixel coords.
- User provides plan scale (px per meter). Elevation scale is provided in the annotation JSON.

Output is a mapping JSON you can feed into later geometry/3D steps.

This script is designed to be conservative: it never edits the plan; it only produces a mapping.
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class PlanOpening:
    idx: int
    a: tuple[float, float]
    b: tuple[float, float]
    width_px_along_facade: float
    s_px_along_facade: float
    dist_px_to_facade: float


@dataclass(frozen=True)
class ElevOpening:
    idx: int
    label: str
    x_center_m: float
    width_m: float
    sill_m: float
    head_m: float


def _parse_xy(s: str) -> tuple[float, float]:
    parts = s.split(",")
    if len(parts) != 2:
        raise argparse.ArgumentTypeError("Expected x,y")
    return float(parts[0]), float(parts[1])


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _unit(vx: float, vy: float) -> tuple[float, float]:
    n = math.hypot(vx, vy)
    if n <= 0:
        raise ValueError("Zero-length direction")
    return vx / n, vy / n


def _dot(ax: float, ay: float, bx: float, by: float) -> float:
    return ax * bx + ay * by


def _dist_point_to_line_px(px: float, py: float, ax: float, ay: float, ux: float, uy: float) -> float:
    # distance to infinite line through A with direction u
    # perpendicular component magnitude
    dx = px - ax
    dy = py - ay
    proj = _dot(dx, dy, ux, uy)
    rx = dx - proj * ux
    ry = dy - proj * uy
    return math.hypot(rx, ry)


def _project_s_px(px: float, py: float, ax: float, ay: float, ux: float, uy: float) -> float:
    return _dot(px - ax, py - ay, ux, uy)


def _extract_plan_openings(
    scribble: dict[str, Any],
    facade_a: tuple[float, float],
    facade_b: tuple[float, float],
    tol_px: float,
) -> list[PlanOpening]:
    opening_cuts = scribble.get("opening_cuts") or []
    ax, ay = facade_a
    bx, by = facade_b
    ux, uy = _unit(bx - ax, by - ay)

    out: list[PlanOpening] = []
    for i, o in enumerate(opening_cuts):
        a = o.get("a")
        b = o.get("b")
        if not (isinstance(a, list) and isinstance(b, list) and len(a) == 2 and len(b) == 2):
            continue
        axy = (float(a[0]), float(a[1]))
        bxy = (float(b[0]), float(b[1]))
        mx = (axy[0] + bxy[0]) / 2.0
        my = (axy[1] + bxy[1]) / 2.0
        dist = _dist_point_to_line_px(mx, my, ax, ay, ux, uy)
        if dist > tol_px:
            continue

        s_px = _project_s_px(mx, my, ax, ay, ux, uy)
        width_px = abs(_dot(bxy[0] - axy[0], bxy[1] - axy[1], ux, uy))

        out.append(
            PlanOpening(
                idx=i,
                a=axy,
                b=bxy,
                width_px_along_facade=float(width_px),
                s_px_along_facade=float(s_px),
                dist_px_to_facade=float(dist),
            )
        )

    out.sort(key=lambda p: p.s_px_along_facade)
    return out


def _extract_elev_openings(anno: dict[str, Any]) -> list[ElevOpening]:
    px_per_m = anno.get("px_per_meter")
    baseline_y = anno.get("baseline_y")
    if px_per_m is None or baseline_y is None:
        raise SystemExit("Elevation annotation must include px_per_meter and baseline_y")

    px_per_m = float(px_per_m)
    baseline_y = float(baseline_y)

    openings = anno.get("openings") or []
    out: list[ElevOpening] = []
    for i, r in enumerate(openings):
        try:
            label = str(r.get("label", "opening"))
            xl = float(r["x_left"])
            xr = float(r["x_right"])
            yt = float(r["y_top"])
            yb = float(r["y_bottom"])
        except Exception:
            continue

        x_center_m = ((xl + xr) / 2.0) / px_per_m
        width_m = abs(xr - xl) / px_per_m

        sill_m = (baseline_y - yb) / px_per_m
        head_m = (baseline_y - yt) / px_per_m

        out.append(
            ElevOpening(
                idx=i,
                label=label,
                x_center_m=float(x_center_m),
                width_m=float(width_m),
                sill_m=float(sill_m),
                head_m=float(head_m),
            )
        )

    out.sort(key=lambda e: e.x_center_m)
    return out


def _match_monotonic(
    plan: list[tuple[float, float, int]],
    elev: list[tuple[float, float, int]],
    skip_penalty: float,
    w_center: float,
    w_width: float,
) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Order-preserving matching via dynamic programming.

    plan: list of (center_m, width_m, idx)
    elev: list of (center_m, width_m, idx)

    Returns:
      matches: list of (plan_idx, elev_idx)
      unmatched_plan: plan indices
      unmatched_elev: elev indices
    """

    n = len(plan)
    m = len(elev)

    # dp[i][j] = best cost considering first i plan and first j elev
    # choices: match (i-1,j-1), skip plan (i-1,j), skip elev (i,j-1)
    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    back = [[None] * (m + 1) for _ in range(n + 1)]  # type: ignore

    for i in range(1, n + 1):
        dp[i][0] = dp[i - 1][0] + skip_penalty
        back[i][0] = (i - 1, 0, "skip_plan")
    for j in range(1, m + 1):
        dp[0][j] = dp[0][j - 1] + skip_penalty
        back[0][j] = (0, j - 1, "skip_elev")

    for i in range(1, n + 1):
        pc, pw, pidx = plan[i - 1]
        for j in range(1, m + 1):
            ec, ew, eidx = elev[j - 1]

            cost_match = dp[i - 1][j - 1] + (w_center * abs(pc - ec) + w_width * abs(pw - ew))
            cost_skip_plan = dp[i - 1][j] + skip_penalty
            cost_skip_elev = dp[i][j - 1] + skip_penalty

            best = cost_match
            prev = (i - 1, j - 1, "match")
            if cost_skip_plan < best:
                best = cost_skip_plan
                prev = (i - 1, j, "skip_plan")
            if cost_skip_elev < best:
                best = cost_skip_elev
                prev = (i, j - 1, "skip_elev")

            dp[i][j] = best
            back[i][j] = prev

    matches: list[tuple[int, int]] = []
    used_plan: set[int] = set()
    used_elev: set[int] = set()

    i, j = n, m
    while i > 0 or j > 0:
        pi, pj, action = back[i][j]
        if action == "match":
            _, _, pidx = plan[i - 1]
            _, _, eidx = elev[j - 1]
            matches.append((pidx, eidx))
            used_plan.add(pidx)
            used_elev.add(eidx)
        i, j = int(pi), int(pj)

    matches.reverse()
    unmatched_plan = [pidx for _, _, pidx in plan if pidx not in used_plan]
    unmatched_elev = [eidx for _, _, eidx in elev if eidx not in used_elev]
    return matches, unmatched_plan, unmatched_elev


def _parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()

    p.add_argument("--plan-scribble-json", required=True, help="Scribble JSON exported from Electron (contains opening_cuts).")
    p.add_argument("--elevation-anno", required=True, help="Elevation annotation JSON (from tools/annotate_elevation.py).")

    p.add_argument(
        "--plan-px-per-meter",
        type=float,
        required=True,
        help="Scale for the plan image (pixels per meter).",
    )

    p.add_argument("--facade-a", type=_parse_xy, required=True, help="Facade line start point in plan pixels: x,y")
    p.add_argument("--facade-b", type=_parse_xy, required=True, help="Facade line end point in plan pixels: x,y")
    p.add_argument(
        "--facade-tolerance-px",
        type=float,
        default=25.0,
        help="Max perpendicular distance from an opening cut midpoint to the facade line to be included.",
    )

    p.add_argument(
        "--skip-penalty",
        type=float,
        default=0.75,
        help="Penalty (in meters, roughly) for skipping an opening during matching.",
    )
    p.add_argument("--w-center", type=float, default=1.0, help="Weight for center alignment cost.")
    p.add_argument("--w-width", type=float, default=0.5, help="Weight for width alignment cost.")

    p.add_argument(
        "--out",
        default=None,
        help="Output mapping JSON path. Default: <plan_stem>__facade_opening_heights.json",
    )

    return p.parse_args()


def main() -> None:
    args = _parse_args()

    plan_path = Path(args.plan_scribble_json)
    elev_path = Path(args.elevation_anno)
    if not plan_path.exists():
        raise SystemExit(f"Missing plan scribble JSON: {plan_path}")
    if not elev_path.exists():
        raise SystemExit(f"Missing elevation annotation JSON: {elev_path}")

    plan = _load_json(plan_path)
    elev = _load_json(elev_path)

    plan_px_per_m = float(args.plan_px_per_meter)

    plan_openings_px = _extract_plan_openings(
        plan,
        facade_a=args.facade_a,
        facade_b=args.facade_b,
        tol_px=float(args.facade_tolerance_px),
    )

    elev_openings = _extract_elev_openings(elev)

    # Convert plan openings to meters (1D along facade)
    plan_1d: list[tuple[float, float, int]] = []
    for o in plan_openings_px:
        plan_1d.append(
            (
                o.s_px_along_facade / plan_px_per_m,
                o.width_px_along_facade / plan_px_per_m,
                o.idx,
            )
        )

    elev_1d: list[tuple[float, float, int]] = []
    elev_by_idx: dict[int, ElevOpening] = {e.idx: e for e in elev_openings}
    for e in elev_openings:
        elev_1d.append((e.x_center_m, e.width_m, e.idx))

    matches, unmatched_plan, unmatched_elev = _match_monotonic(
        plan_1d,
        elev_1d,
        skip_penalty=float(args.skip_penalty),
        w_center=float(args.w_center),
        w_width=float(args.w_width),
    )

    out_matches: list[dict[str, Any]] = []
    for pidx, eidx in matches:
        e = elev_by_idx[eidx]
        out_matches.append(
            {
                "plan_opening_cut_index": int(pidx),
                "elevation_opening_index": int(eidx),
                "label": e.label,
                "sill_m": e.sill_m,
                "head_m": e.head_m,
            }
        )

    out = {
        "plan_scribble_json": str(plan_path),
        "elevation_anno": str(elev_path),
        "facade": {
            "a_px": [args.facade_a[0], args.facade_a[1]],
            "b_px": [args.facade_b[0], args.facade_b[1]],
            "tolerance_px": float(args.facade_tolerance_px),
            "plan_px_per_meter": plan_px_per_m,
        },
        "counts": {
            "plan_openings_on_facade": len(plan_openings_px),
            "elevation_openings": len(elev_openings),
            "matched": len(out_matches),
            "unmatched_plan": len(unmatched_plan),
            "unmatched_elev": len(unmatched_elev),
        },
        "matches": out_matches,
        "unmatched": {
            "plan_opening_cut_indices": [int(i) for i in unmatched_plan],
            "elevation_opening_indices": [int(i) for i in unmatched_elev],
        },
    }

    out_path = Path(args.out) if args.out else plan_path.with_name(f"{plan_path.stem}__facade_opening_heights.json")
    out_path.write_text(json.dumps(out, indent=2), encoding="utf-8")

    print("Wrote:", out_path)
    print("Counts:", out["counts"])
    if out["counts"]["unmatched_plan"] or out["counts"]["unmatched_elev"]:
        print("WARNING: unmatched openings exist; you may need to tweak facade tolerance or annotation.")


if __name__ == "__main__":
    main()
