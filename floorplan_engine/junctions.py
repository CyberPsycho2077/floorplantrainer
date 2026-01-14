from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class JunctionFixResult:
    points_xy: np.ndarray
    num_endpoints: int
    num_moved: int
    mean_move_px: float


def _rot(points_xy: np.ndarray, theta_rad: float) -> np.ndarray:
    c = float(np.cos(theta_rad))
    s = float(np.sin(theta_rad))
    R = np.array([[c, -s], [s, c]], dtype=np.float32)
    return (points_xy.astype(np.float32) @ R.T).astype(np.float32)


def _degrees(n_points: int, edges: list[tuple[int, int]]) -> np.ndarray:
    deg = np.zeros((int(n_points),), dtype=np.int32)
    for a, b in edges:
        deg[int(a)] += 1
        deg[int(b)] += 1
    return deg


def fix_manhattan_junctions(
    points_xy: np.ndarray,
    edges: list[tuple[int, int]],
    *,
    theta_deg: float,
    max_extend_px: float = 16.0,
    tol_px: float = 3.0,
) -> JunctionFixResult:
    """Extend/snap degree-1 endpoints so buffered walls join cleanly.

    Operates in rotated space where Manhattan axes are axis-aligned.

    - For a horizontal endpoint: extend along +/-x to nearest vertical segment crossing the endpoint y.
    - For a vertical endpoint: extend along +/-y to nearest horizontal segment crossing the endpoint x.
    - Also snaps small collinear gaps between parallel segments.

    This does not change edge topology; it only moves endpoint node coordinates.
    That is sufficient for polygon buffering, since a buffered line will union with an intersecting line
    even if the intersection is mid-segment on the other wall.
    """
    if points_xy.size == 0 or not edges:
        return JunctionFixResult(points_xy=points_xy.astype(np.float32), num_endpoints=0, num_moved=0, mean_move_px=0.0)

    pts = points_xy.astype(np.float32)
    theta = float(np.deg2rad(theta_deg))
    pr = _rot(pts, -theta)

    deg = _degrees(pr.shape[0], edges)

    # Build segment index in rotated space
    horiz = []  # (y, x0, x1)
    vert = []  # (x, y0, y1)

    # Also track per-node incident edge for endpoints
    incident: dict[int, tuple[int, int]] = {}

    for a, b in edges:
        ia, ib = int(a), int(b)
        pa = pr[ia]
        pb = pr[ib]
        dx = float(pb[0] - pa[0])
        dy = float(pb[1] - pa[1])

        if abs(dx) >= abs(dy):
            y = float((pa[1] + pb[1]) * 0.5)
            x0 = float(min(pa[0], pb[0]))
            x1 = float(max(pa[0], pb[0]))
            horiz.append((y, x0, x1, ia, ib))
        else:
            x = float((pa[0] + pb[0]) * 0.5)
            y0 = float(min(pa[1], pb[1]))
            y1 = float(max(pa[1], pb[1]))
            vert.append((x, y0, y1, ia, ib))

        if deg[ia] == 1:
            incident[ia] = (ia, ib)
        if deg[ib] == 1:
            incident[ib] = (ib, ia)

    max_ext = float(max(0.0, max_extend_px))
    tol = float(max(0.5, tol_px))

    moved = 0
    moves = []
    pr2 = pr.copy()

    moved_nodes: set[int] = set()

    # Precompute endpoint list deterministically
    endpoints = [int(i) for i in np.where(deg == 1)[0].tolist()]
    endpoints.sort()

    # Candidate search helpers
    def best_perp_intersection(idx: int, other_idx: int) -> tuple[float, float] | None:
        p = pr2[idx]
        q = pr2[other_idx]
        dx = float(q[0] - p[0])
        dy = float(q[1] - p[1])

        if abs(dx) >= abs(dy):
            # Endpoint on a horizontal segment, extend along x
            y = float(p[1])
            sign = 1.0 if dx >= 0.0 else -1.0
            best = None
            best_dist = float("inf")

            # First try perpendicular hits (vertical segments)
            for xv, y0, y1, _a, _b in vert:
                if y < (y0 - tol) or y > (y1 + tol):
                    continue
                dist = (xv - float(p[0])) * sign
                if dist <= 0.0 or dist > max_ext:
                    continue
                if dist < best_dist:
                    best_dist = dist
                    best = (float(xv), y)

            if best is not None:
                return best

            # Then try collinear snap to nearby parallel segment endpoints
            for yh, x0, x1, _a, _b in horiz:
                if abs(yh - y) > tol:
                    continue
                # candidate x values are segment endpoints in the extension direction
                for xc in (x0, x1):
                    dist = (float(xc) - float(p[0])) * sign
                    if dist <= 0.0 or dist > max_ext:
                        continue
                    if dist < best_dist:
                        best_dist = dist
                        best = (float(xc), y)
            return best

        # Vertical endpoint, extend along y
        x = float(p[0])
        sign = 1.0 if dy >= 0.0 else -1.0
        best = None
        best_dist = float("inf")

        for yh, x0, x1, _a, _b in horiz:
            if x < (x0 - tol) or x > (x1 + tol):
                continue
            dist = (yh - float(p[1])) * sign
            if dist <= 0.0 or dist > max_ext:
                continue
            if dist < best_dist:
                best_dist = dist
                best = (x, float(yh))

        if best is not None:
            return best

        for xv, y0, y1, _a, _b in vert:
            if abs(xv - x) > tol:
                continue
            for yc in (y0, y1):
                dist = (float(yc) - float(p[1])) * sign
                if dist <= 0.0 or dist > max_ext:
                    continue
                if dist < best_dist:
                    best_dist = dist
                    best = (x, float(yc))
        return best

    for i in endpoints:
        inc = incident.get(i)
        if not inc:
            continue
        idx, other = inc
        target = best_perp_intersection(idx, other)
        if target is None:
            continue

        before = pr2[idx].copy()
        pr2[idx, 0] = float(target[0])
        pr2[idx, 1] = float(target[1])
        delta = float(np.linalg.norm(pr2[idx] - before))
        if delta > 1e-3:
            moved += 1
            moves.append(delta)
            moved_nodes.add(idx)

    # Second pass: close perpendicular endpoint-to-endpoint near-misses.
    # This handles the common "both walls stop short" corner shown in the screenshot.
    # We snap both endpoints to the same intersection (x_v, y_h) when both can extend towards it.
    endpoint_info = []
    for i in endpoints:
        inc = incident.get(i)
        if not inc:
            continue
        idx, other = inc
        p = pr2[idx]
        q = pr2[other]
        dx = float(q[0] - p[0])
        dy = float(q[1] - p[1])

        if abs(dx) >= abs(dy):
            # horizontal
            endpoint_info.append((idx, 'h', 1.0 if dx >= 0.0 else -1.0, float(p[0]), float(p[1])))
        else:
            endpoint_info.append((idx, 'v', 1.0 if dy >= 0.0 else -1.0, float(p[0]), float(p[1])))

    horiz_eps = [e for e in endpoint_info if e[1] == 'h']
    vert_eps = [e for e in endpoint_info if e[1] == 'v']

    pair_cands = []
    for hi, _ht, hsign, hx, hy in horiz_eps:
        for vi, _vt, vsign, vx, vy in vert_eps:
            # intersection in rotated (Manhattan) space
            ix, iy = float(vx), float(hy)
            dxh = (ix - hx) * float(hsign)
            dyv = (iy - vy) * float(vsign)

            # Both endpoints must extend forward towards the intersection.
            if dxh <= 0.0 or dyv <= 0.0:
                continue
            if dxh > max_ext or dyv > max_ext:
                continue

            # Also require the "other axis" discrepancies to be small enough (both walls roughly aligned)
            # before snapping (prevents incorrect long diagonal snaps).
            if abs(hx - ix) > max_ext or abs(vy - iy) > max_ext:
                continue

            # Score by total movement (prefer smallest changes). Deterministic tie-break by node ids.
            score = float(dxh + dyv)
            pair_cands.append((score, int(hi), int(vi), ix, iy))

    pair_cands.sort(key=lambda t: (t[0], t[1], t[2]))

    for _score, hi, vi, ix, iy in pair_cands:
        if hi in moved_nodes or vi in moved_nodes:
            continue

        before_h = pr2[hi].copy()
        before_v = pr2[vi].copy()

        pr2[hi, 0] = float(ix)
        pr2[hi, 1] = float(iy)
        pr2[vi, 0] = float(ix)
        pr2[vi, 1] = float(iy)

        dh = float(np.linalg.norm(pr2[hi] - before_h))
        dv = float(np.linalg.norm(pr2[vi] - before_v))
        d = dh + dv
        if d > 1e-3:
            moved += (1 if dh > 1e-3 else 0) + (1 if dv > 1e-3 else 0)
            if dh > 1e-3:
                moves.append(dh)
                moved_nodes.add(hi)
            if dv > 1e-3:
                moves.append(dv)
                moved_nodes.add(vi)

    pts2 = _rot(pr2, theta)
    mean_move = float(np.mean(np.asarray(moves, dtype=np.float32))) if moves else 0.0
    return JunctionFixResult(points_xy=pts2.astype(np.float32), num_endpoints=len(endpoints), num_moved=moved, mean_move_px=mean_move)
