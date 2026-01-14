from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from shapely.geometry import Point
from shapely.ops import unary_union

from .align import align_translation_grid_ridge, sample_points_along_edges
from .debug import draw_centerlines, draw_segments, draw_wall_polygon_overlay, wall_polygon_to_mask
from .centerline_refine import refine_centerlines_by_normal_offset
from .geometry import buffer_walls, buffer_walls_per_segment, edges_to_lines, to_feature_collection
from .junctions import JunctionFixResult, fix_manhattan_junctions
from .raster_scribble import load_scribble_mask, process_raster_scribble, skeletonize_mask
from .scribble_io import load_scribble_json
from .skeleton_trace import skeleton_to_strokes
from .skeleton import build_skeleton
from .thickness import (
    estimate_wall_thickness_px_raycast,
    sample_segment_profile_raycast,
    sample_segment_thickness_px_raycast,
)
from .segments import split_by_step_changes, split_segment_by_thickness_profile, split_segments_at_nodes


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Scribble-guided floorplan engine (math-first MVP)")
    ap.add_argument("--image", required=True, help="Input floorplan image (jpg/png)")
    ap.add_argument(
        "--walls-mask",
        required=True,
        help="Wall-band mask used by the engine for alignment/refinement/thickness (single-channel png)",
    )
    ap.add_argument(
        "--validator-walls-mask",
        default=None,
        help="Optional wall-band mask used ONLY for validation/scoring (e.g., CubiCasa).",
    )
    ap.add_argument("--scribble", default=None, help="Scribble JSON file (optional; vector strokes)")
    ap.add_argument(
        "--scribble-mask",
        default=None,
        help="Scribble mask PNG (recommended; white=scribble).",
    )
    ap.add_argument(
        "--no-scribble",
        action="store_true",
        help="Skip scribble input and derive centerlines from the walls-mask skeleton (smoke-test mode).",
    )
    ap.add_argument("--out", default="artifacts_engine", help="Output folder")

    ap.add_argument("--rdp", type=float, default=6.0, help="RDP epsilon in px")
    ap.add_argument("--merge-radius", type=float, default=8.0, help="Merge radius for endpoints in px")
    ap.add_argument("--angle-tol", type=float, default=15.0, help="Angle tolerance for snapping")
    ap.add_argument("--no-angled", action="store_true", help="Disable 'keep angled segments' behavior")

    ap.add_argument("--align-search", type=int, default=8, help="Translation search radius (px)")

    ap.add_argument(
        "--scribble-close",
        type=int,
        default=5,
        help="Morphological CLOSE kernel size for scribble mask cleanup (0 disables).",
    )
    ap.add_argument(
        "--scribble-open",
        type=int,
        default=0,
        help="Morphological OPEN kernel size for scribble mask cleanup (0 disables).",
    )

    ap.add_argument(
        "--join-gap",
        type=float,
        default=None,
        help="Max endpoint extension (px) to join walls at junctions. Default is 2*align-search.",
    )
    ap.add_argument(
        "--join-tol",
        type=float,
        default=3.0,
        help="Junction snapping tolerance (px) in Manhattan space.",
    )

    ap.add_argument("--thickness-min-samples", type=int, default=50)

    ap.add_argument(
        "--scan-split",
        action="store_true",
        help="Enable profile-based scan-and-split (detect offset/thickness steps along segments).",
    )
    ap.add_argument(
        "--scan-split-sample-step",
        type=float,
        default=2.5,
        help="Sampling step (px) along each segment for scan-split mode.",
    )

    return ap.parse_args()


def _fill_1d_invalid(values: np.ndarray, valid: np.ndarray, *, fallback: float) -> np.ndarray:
    v = values.astype(np.float32).copy()
    n = int(v.size)
    if n == 0:
        return v
    ok = valid.astype(bool)
    if int(ok.sum()) == 0:
        v[:] = float(fallback)
        return v

    # Forward fill
    for i in range(1, n):
        if (not bool(ok[i])) and bool(ok[i - 1]):
            v[i] = v[i - 1]
            ok[i] = True
    # Backward fill
    for i in range(n - 2, -1, -1):
        if (not bool(ok[i])) and bool(ok[i + 1]):
            v[i] = v[i + 1]
            ok[i] = True

    # Any remaining invalids => fallback
    v[~ok] = float(fallback)
    return v


def _snap_point_to_nodes(p: np.ndarray, nodes_xy: np.ndarray, *, tol_px: float) -> np.ndarray:
    if nodes_xy.size == 0:
        return p
    tol = float(max(0.0, tol_px))
    if tol <= 0.0:
        return p
    d2 = np.sum((nodes_xy.astype(np.float32) - p.astype(np.float32)) ** 2, axis=1)
    i = int(np.argmin(d2))
    if float(d2[i]) <= tol * tol:
        return nodes_xy[i].astype(np.float32)
    return p


def main() -> int:
    args = parse_args()

    image_path = Path(args.image)
    mask_path = Path(args.walls_mask)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.no_scribble:
        if args.scribble or args.scribble_mask:
            raise SystemExit("With --no-scribble, do not provide --scribble or --scribble-mask")
    else:
        if not args.scribble and not args.scribble_mask:
            raise SystemExit(
                "Must provide either --scribble-mask (recommended) or --scribble (JSON strokes). "
                "If you want a smoke test without scribbles, pass --no-scribble."
            )
        if args.scribble and args.scribble_mask:
            raise SystemExit("Provide only one of --scribble-mask or --scribble")

    img = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if img is None:
        raise FileNotFoundError(f"Failed to read image: {image_path}")

    wall_mask = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
    if wall_mask is None:
        raise FileNotFoundError(f"Failed to read walls mask: {mask_path}")

    # Persist the *exact* mask the engine uses as an explicit artifact.
    # In the intended workflow, this is the scribble mask (final), with CubiCasa as validator.
    cv2.imwrite(str(out_dir / "walls_mask_input.png"), wall_mask)
    _, wall_mask_bw_u8 = cv2.threshold(wall_mask, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    cv2.imwrite(str(out_dir / "walls_mask_input_bw.png"), wall_mask_bw_u8)
    cv2.imwrite(str(out_dir / "final_walls_mask.png"), wall_mask_bw_u8)

    validator_mask = None
    validator_path = None
    if args.validator_walls_mask:
        validator_path = Path(args.validator_walls_mask)
        validator_mask = cv2.imread(str(validator_path), cv2.IMREAD_GRAYSCALE)
        if validator_mask is None:
            raise FileNotFoundError(f"Failed to read validator walls mask: {validator_path}")
        if validator_mask.shape[:2] != wall_mask.shape[:2]:
            raise ValueError(
                f"validator-walls-mask size {validator_mask.shape[::-1]} does not match walls-mask size {wall_mask.shape[::-1]}"
            )

    # 1) Build clean skeleton / centerline graph
    if args.no_scribble:
        # Treat the walls mask as the source of topology (smoke-test only).
        _, walls_bw = cv2.threshold(wall_mask, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        walls_skel = skeletonize_mask(walls_bw)
        strokes = skeleton_to_strokes(walls_skel)
        if not strokes:
            raise ValueError("No strokes could be traced from the walls-mask skeleton (walls mask too sparse?)")
        sk = build_skeleton(
            strokes,
            rdp_epsilon=float(args.rdp),
            merge_radius=float(args.merge_radius),
            angle_tol_deg=float(args.angle_tol),
            keep_angled=not bool(args.no_angled),
        )
        cv2.imwrite(str(out_dir / "walls_mask_bw.png"), walls_bw)
        cv2.imwrite(str(out_dir / "walls_mask_skeleton.png"), walls_skel)
    elif args.scribble_mask:
        sm = load_scribble_mask(str(args.scribble_mask))
        if sm.shape[:2] != wall_mask.shape[:2]:
            raise ValueError(
                f"scribble-mask size {sm.shape[::-1]} does not match walls-mask size {wall_mask.shape[::-1]}"
            )
        rs = process_raster_scribble(sm, close_ksize=int(args.scribble_close), open_ksize=int(args.scribble_open))
        strokes = skeleton_to_strokes(rs.skeleton_u8)
        if not strokes:
            raise ValueError("No strokes could be traced from the scribble skeleton (scribble too sparse?)")
        sk = build_skeleton(
            strokes,
            rdp_epsilon=float(args.rdp),
            merge_radius=float(args.merge_radius),
            angle_tol_deg=float(args.angle_tol),
            keep_angled=not bool(args.no_angled),
        )
        # Save cleaned scribble + skeleton for debugging
        cv2.imwrite(str(out_dir / "scribble_mask_clean.png"), rs.mask_u8)
        cv2.imwrite(str(out_dir / "scribble_skeleton.png"), rs.skeleton_u8)
    else:
        scribble_path = Path(args.scribble)
        scribble = load_scribble_json(scribble_path)

        # Vector scribble is already clean; the old default merge radius (8px) can incorrectly
        # weld together two separate collinear walls that are only a few pixels apart.
        merge_radius = float(args.merge_radius)
        if float(args.merge_radius) == 8.0:
            merge_radius = 1.5

        sk = build_skeleton(
            scribble.strokes,
            rdp_epsilon=float(args.rdp),
            merge_radius=merge_radius,
            angle_tol_deg=float(args.angle_tol),
            keep_angled=not bool(args.no_angled),
        )

    # 2) Align to mask (translation-only, ridge-seeking)
    # Use sampled points along edges (not just nodes) and maximize DT-in-wall score.
    align_samples = sample_points_along_edges(sk.points, sk.edges, step_px=6.0, max_points=20000)
    align = align_translation_grid_ridge(align_samples, wall_mask, search_radius=int(args.align_search))
    pts_aligned = sk.points + np.array([align.dx, align.dy], dtype=np.float32)

    # 2b) Refine: shift edges along normals to sit on wall-mask ridge (reduces jaggies + drift).
    if not args.no_scribble:
        ref = refine_centerlines_by_normal_offset(
            pts_aligned,
            sk.edges,
            wall_mask,
            search_radius=int(args.align_search),
            sample_step_px=6.0,
            min_inside_frac=0.6,
        )
        pts_aligned = ref.points_xy

    # 3) Thickness estimate (normal sampling / ray-cast; falls back internally if needed)
    thick = estimate_wall_thickness_px_raycast(
        wall_mask,
        pts_aligned,
        sk.edges,
        sample_step_px=10.0,
        min_samples=int(args.thickness_min_samples),
    )

    # 3b) Fix junctions (default path): extend/snap endpoints so buffered walls union cleanly.
    # In scan-split mode, we avoid endpoint extension (can weld separate collinear walls);
    # instead we will apply small junction patches only at explicit nodes.
    if not bool(args.scan_split):
        join_gap_user = float(args.join_gap) if args.join_gap is not None else None
        join_gap_default = float(2 * int(args.align_search))
        join_gap_thick = float(max(8.0, 2.5 * float(thick.half_thickness_px)))
        join_gap = float(join_gap_user) if join_gap_user is not None else float(max(join_gap_default, join_gap_thick))

        jfix = fix_manhattan_junctions(
            pts_aligned,
            sk.edges,
            theta_deg=float(sk.theta_deg),
            max_extend_px=join_gap,
            tol_px=float(args.join_tol),
        )
        pts_aligned = jfix.points_xy
    else:
        join_gap = 0.0
        jfix = JunctionFixResult(points_xy=pts_aligned.astype(np.float32), num_endpoints=0, num_moved=0, mean_move_px=0.0)

    # 4) Build explicit wall objects (segments), split at nodes, then split at thickness changes.
    base_segments: list[tuple[float, float, float, float]] = []
    for a, b in sk.edges:
        p0 = pts_aligned[int(a)]
        p1 = pts_aligned[int(b)]
        base_segments.append((float(p0[0]), float(p0[1]), float(p1[0]), float(p1[1])))

    # Nodes = all endpoints (these are the user-committed junctions in vector mode).
    nodes_xy = []
    for x0, y0, x1, y1 in base_segments:
        nodes_xy.append([x0, y0])
        nodes_xy.append([x1, y1])
    nodes_xy_arr = np.asarray(nodes_xy, dtype=np.float32) if nodes_xy else np.zeros((0, 2), dtype=np.float32)

    # Deterministic join: if a node lands on another wall's interior, split that wall there.
    segs = split_segments_at_nodes(base_segments, nodes_xy_arr, tol_px=float(args.join_tol))

    # (intentionally no further refinement here)

    # Thickness-aware splitting and per-segment thickness (default) OR scan-split (offset+thickness).
    final_segments: list[tuple[float, float, float, float]] = []
    final_half: list[float] = []

    # Heuristic thresholds for step detection.
    delta_th_px = float(max(2.0, 0.25 * float(thick.thickness_px)))
    jump_off_px = float(max(2.0, 0.20 * float(thick.thickness_px)))
    min_run = 3

    if bool(args.scan_split):
        for x0, y0, x1, y1 in segs:
            p0 = np.asarray([x0, y0], dtype=np.float32)
            p1 = np.asarray([x1, y1], dtype=np.float32)

            v = p1 - p0
            length = float(np.linalg.norm(v))
            if not np.isfinite(length) or length < 3.0:
                continue
            d = v / length
            nxny = np.asarray([-float(d[1]), float(d[0])], dtype=np.float32)

            spts, tpx, offpx, valid = sample_segment_profile_raycast(
                wall_mask,
                p0,
                p1,
                sample_step_px=float(args.scan_split_sample_step),
                clamp_min=2.0,
                clamp_max=128.0,
            )

            if int(np.sum(valid)) < 5:
                # Fallback to old thickness-only behavior for this segment.
                sample_pts, tonly = sample_segment_thickness_px_raycast(
                    wall_mask,
                    p0,
                    p1,
                    sample_step_px=6.0,
                    clamp_min=2.0,
                    clamp_max=128.0,
                )
                if int(np.sum(tonly > 0)) < 5:
                    final_segments.append((x0, y0, x1, y1))
                    final_half.append(float(thick.half_thickness_px))
                    continue

                pieces = split_segment_by_thickness_profile(
                    (x0, y0, x1, y1),
                    sample_pts,
                    tonly,
                    delta_px=delta_th_px,
                    min_run=min_run,
                )
                for i0, i1 in pieces:
                    i0 = int(max(0, min(int(sample_pts.shape[0] - 1), i0)))
                    i1 = int(max(0, min(int(sample_pts.shape[0] - 1), i1)))
                    if i1 <= i0:
                        continue
                    a = sample_pts[i0]
                    b = sample_pts[i1]
                    vals = tonly[i0 : i1 + 1]
                    vals = vals[vals > 0]
                    half = float(thick.half_thickness_px) if vals.size == 0 else float(np.median(vals)) / 2.0
                    aa = _snap_point_to_nodes(a.astype(np.float32), nodes_xy_arr, tol_px=float(args.join_tol))
                    bb = _snap_point_to_nodes(b.astype(np.float32), nodes_xy_arr, tol_px=float(args.join_tol))
                    final_segments.append((float(aa[0]), float(aa[1]), float(bb[0]), float(bb[1])))
                    final_half.append(float(max(1.0, half)))
                continue

            # Fill invalids deterministically.
            thick_fill = _fill_1d_invalid(tpx, valid, fallback=float(thick.thickness_px))
            off_fill = _fill_1d_invalid(offpx, valid, fallback=0.0)

            # Detect sustained step changes in both signals.
            s_th = split_by_step_changes(thick_fill, jump_px=float(delta_th_px), min_run=min_run, ref_window=8)
            s_off = split_by_step_changes(off_fill, jump_px=float(jump_off_px), min_run=min_run, ref_window=8)
            split_idx = sorted(set([int(s) for s in (s_th + s_off)]))

            n = int(spts.shape[0])
            if n < 2:
                continue

            bounds = [0] + [s for s in split_idx if 1 <= int(s) <= n - 2] + [n - 1]

            prev_end = None
            prev_half = None
            prev_off = None
            prev_base = None

            for bi in range(len(bounds) - 1):
                i0 = int(bounds[bi])
                i1 = int(bounds[bi + 1])
                if i1 <= i0:
                    continue

                base_a = spts[i0].astype(np.float32)
                base_b = spts[i1].astype(np.float32)

                half = float(np.median(thick_fill[i0 : i1 + 1])) / 2.0
                half = float(max(1.0, half))
                off_med = float(np.median(off_fill[i0 : i1 + 1]))

                shift = nxny * float(off_med)
                a = base_a + shift
                b = base_b + shift

                # Snap only if endpoints are near explicit nodes (keeps topology deterministic at junctions).
                a = _snap_point_to_nodes(a, nodes_xy_arr, tol_px=float(args.join_tol))
                b = _snap_point_to_nodes(b, nodes_xy_arr, tol_px=float(args.join_tol))

                # If offset changed at the boundary, add a short connector segment so the wall can step.
                if prev_end is not None and prev_base is not None and prev_off is not None:
                    # Boundary base point is base_a (same index as previous piece end).
                    boundary_base = base_a
                    p_prev = boundary_base + (nxny * float(prev_off))
                    p_cur = boundary_base + (nxny * float(off_med))
                    if float(np.linalg.norm(p_prev - p_cur)) >= 1.0:
                        final_segments.append((float(p_prev[0]), float(p_prev[1]), float(p_cur[0]), float(p_cur[1])))
                        final_half.append(float(max(prev_half if prev_half is not None else half, half)))

                # Add main piece
                if float(np.linalg.norm(a - b)) >= 1.0:
                    final_segments.append((float(a[0]), float(a[1]), float(b[0]), float(b[1])))
                    final_half.append(float(half))

                prev_end = b
                prev_half = half
                prev_off = off_med
                prev_base = base_b

    else:
        for x0, y0, x1, y1 in segs:
            p0 = np.asarray([x0, y0], dtype=np.float32)
            p1 = np.asarray([x1, y1], dtype=np.float32)
            sample_pts, tpx = sample_segment_thickness_px_raycast(
                wall_mask,
                p0,
                p1,
                sample_step_px=6.0,
                clamp_min=2.0,
                clamp_max=128.0,
            )

            # If we couldn't measure, fall back to global.
            if int(np.sum(tpx > 0)) < 5:
                final_segments.append((x0, y0, x1, y1))
                final_half.append(float(thick.half_thickness_px))
                continue

            pieces = split_segment_by_thickness_profile(
                (x0, y0, x1, y1),
                sample_pts,
                tpx,
                delta_px=delta_th_px,
                min_run=min_run,
            )

            for i0, i1 in pieces:
                i0 = int(max(0, min(int(sample_pts.shape[0] - 1), i0)))
                i1 = int(max(0, min(int(sample_pts.shape[0] - 1), i1)))
                if i1 <= i0:
                    continue

                a = sample_pts[i0]
                b = sample_pts[i1]
                # Thickness for this piece: median over the piece (using filled values inside helper).
                vals = tpx[i0 : i1 + 1]
                vals = vals[vals > 0]
                if vals.size == 0:
                    half = float(thick.half_thickness_px)
                else:
                    half = float(np.median(vals)) / 2.0

                final_segments.append((float(a[0]), float(a[1]), float(b[0]), float(b[1])))
                final_half.append(float(max(1.0, half)))

    # 4b) Buffer per-segment (preserve individuality; no global endpoint clustering).
    lines = [
        edges_to_lines(np.asarray([[x0, y0], [x1, y1]], dtype=np.float32), [(0, 1)])[0]
        for (x0, y0, x1, y1) in final_segments
    ]
    wall_poly = buffer_walls_per_segment(lines, final_half)

    # In scan-split mode, add small patches at explicit junction nodes so unions overlap
    # without globally extending endpoints (prevents unintended collinear welding).
    if bool(args.scan_split) and wall_poly is not None and pts_aligned.size != 0:
        npts = int(pts_aligned.shape[0])
        deg = np.zeros((npts,), dtype=np.int32)
        nbrs: list[list[int]] = [[] for _ in range(npts)]
        for a, b in sk.edges:
            ia, ib = int(a), int(b)
            deg[ia] += 1
            deg[ib] += 1
            nbrs[ia].append(ib)
            nbrs[ib].append(ia)

        node_idx: list[int] = []
        for i in range(npts):
            d = int(deg[i])
            if d == 0:
                continue
            if d == 1 or d >= 3:
                node_idx.append(i)
                continue
            if d == 2:
                n0, n1 = int(nbrs[i][0]), int(nbrs[i][1])
                v0 = pts_aligned[n0] - pts_aligned[i]
                v1 = pts_aligned[n1] - pts_aligned[i]
                l0 = float(np.linalg.norm(v0))
                l1 = float(np.linalg.norm(v1))
                if l0 < 1e-3 or l1 < 1e-3:
                    continue
                u0 = v0 / l0
                u1 = v1 / l1
                dot = float(u0[0] * u1[0] + u0[1] * u1[1])
                # For collinear-through nodes, dot ~ -1. Patch only true corners.
                if dot > -0.95:
                    node_idx.append(i)

        if node_idx:
            # Small, bounded patch radius: enough for area overlap at joints, but less likely to weld gaps.
            r = float(min(6.0, max(2.0, 0.8 * float(thick.half_thickness_px))))
            patches = [Point(float(pts_aligned[i, 0]), float(pts_aligned[i, 1])).buffer(r) for i in node_idx]
            wall_poly = unary_union([wall_poly] + patches)

    # 5) Write outputs
    centerlines_fc = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": list(ln.coords)},
                "properties": {"half_thickness_px": float(final_half[i])} if i < len(final_half) else {},
            }
            for i, ln in enumerate(lines)
        ],
    }
    (out_dir / "centerlines.geojson").write_text(json.dumps(centerlines_fc), encoding="utf-8")

    walls_fc = to_feature_collection(
        wall_poly,
        properties={
            "wall_thickness_px": thick.thickness_px,
            "align_dx": align.dx,
            "align_dy": align.dy,
            "theta_deg": sk.theta_deg,
        },
    )
    (out_dir / "walls.geojson").write_text(json.dumps(walls_fc), encoding="utf-8")

    overlay = draw_segments(img, final_segments)
    cv2.imwrite(str(out_dir / "overlay.png"), overlay)

    # Visualize buffered walls (this is where thickness matters)
    walls_mask_vec = wall_polygon_to_mask(img.shape[:2], wall_poly)
    cv2.imwrite(str(out_dir / "walls_polygon_mask.png"), walls_mask_vec)
    overlay_walls = draw_wall_polygon_overlay(img, wall_poly, alpha=0.35)
    cv2.imwrite(str(out_dir / "overlay_walls.png"), overlay_walls)

    validator_report = {"enabled": False}
    if validator_mask is not None:
        # Binarize validator (CubiCasa can be grayscale/soft).
        _, validator_bw = cv2.threshold(validator_mask, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        engine_bw = (walls_mask_vec > 0).astype(np.uint8)
        val_bw = (validator_bw > 0).astype(np.uint8)

        inter = int(np.sum((engine_bw & val_bw) > 0))
        a = int(np.sum(engine_bw > 0))
        b = int(np.sum(val_bw > 0))
        union = int(a + b - inter)

        iou = float(inter / union) if union > 0 else 0.0
        engine_in_validator = float(inter / a) if a > 0 else 0.0
        validator_in_engine = float(inter / b) if b > 0 else 0.0

        thresholds = {
            "pass": {"iou": 0.45, "engine_covered_by_validator": 0.45, "validator_covered_by_engine": 0.80},
            "warn": {"iou": 0.30, "engine_covered_by_validator": 0.30, "validator_covered_by_engine": 0.60},
        }

        if (
            iou >= float(thresholds["pass"]["iou"])
            and engine_in_validator >= float(thresholds["pass"]["engine_covered_by_validator"])
            and validator_in_engine >= float(thresholds["pass"]["validator_covered_by_engine"])
        ):
            status = "PASS"
        elif (
            iou >= float(thresholds["warn"]["iou"])
            and engine_in_validator >= float(thresholds["warn"]["engine_covered_by_validator"])
            and validator_in_engine >= float(thresholds["warn"]["validator_covered_by_engine"])
        ):
            status = "WARN"
        else:
            status = "FAIL"

        validator_report = {
            "enabled": True,
            "path": str(validator_path) if validator_path is not None else None,
            "pixel_counts": {"engine": a, "validator": b, "intersection": inter, "union": union},
            "iou": iou,
            "engine_covered_by_validator": engine_in_validator,
            "validator_covered_by_engine": validator_in_engine,
            "extra_engine_frac": float(1.0 - engine_in_validator),
            "missing_engine_frac": float(1.0 - validator_in_engine),
            "thresholds": thresholds,
            "status": status,
        }

        cv2.imwrite(str(out_dir / "validator_walls_mask_bw.png"), (val_bw * 255).astype(np.uint8))

        # Color diff overlay: green=agreement, red=engine-only, blue=validator-only.
        h, w = engine_bw.shape
        diff = np.zeros((h, w, 3), dtype=np.uint8)
        both = (engine_bw > 0) & (val_bw > 0)
        only_engine = (engine_bw > 0) & (val_bw == 0)
        only_val = (val_bw > 0) & (engine_bw == 0)
        diff[both] = (0, 255, 0)
        diff[only_engine] = (0, 0, 255)
        diff[only_val] = (255, 0, 0)
        validator_overlay = cv2.addWeighted(img, 1.0, diff, 0.35, 0)
        cv2.imwrite(str(out_dir / "overlay_validator_diff.png"), validator_overlay)

    report = {
        "inputs": {
            "image": str(image_path),
            "walls_mask": str(mask_path),
            "final_walls_mask": str(out_dir / "final_walls_mask.png"),
        },
        "theta_deg": sk.theta_deg,
        "align": {"dx": align.dx, "dy": align.dy, "score": align.score},
        "refine": {"enabled": (not args.no_scribble), "mean_edge_offset_px": float(ref.mean_edge_offset_px) if not args.no_scribble else 0.0},
        "junctions": {
            "join_gap_px": join_gap,
            "join_tol_px": float(args.join_tol),
            "endpoints": int(jfix.num_endpoints),
            "moved": int(jfix.num_moved),
            "mean_move_px": float(jfix.mean_move_px),
        },
        "thickness": {
            "method": "per_segment_raycast_with_global_fallback",
            "global_thickness_px": thick.thickness_px,
            "global_half_thickness_px": thick.half_thickness_px,
            "global_samples_used": thick.samples_used,
            "segment_count": int(len(final_half)),
            "segment_half_thickness_px": {
                "min": float(np.min(final_half)) if final_half else 0.0,
                "median": float(np.median(final_half)) if final_half else 0.0,
                "max": float(np.max(final_half)) if final_half else 0.0,
            },
        },
        "validator": validator_report,
    }
    (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("OK")
    print("out_dir=", str(out_dir))
    print("theta_deg=", sk.theta_deg)
    print("align(dx,dy)=", (align.dx, align.dy), "score=", align.score)
    print("thickness_px=", thick.thickness_px, "samples=", thick.samples_used)
    if bool(validator_report.get("enabled")):
        print(
            "AI Validation:",
            validator_report.get("status"),
            f"(IoU={float(validator_report.get('iou', 0.0)):.3f}, engine_in_ai={float(validator_report.get('engine_covered_by_validator', 0.0)):.3f}, ai_in_engine={float(validator_report.get('validator_covered_by_engine', 0.0)):.3f})",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
