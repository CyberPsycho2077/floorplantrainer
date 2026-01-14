from __future__ import annotations

from collections import defaultdict

import numpy as np


_NEIGHBORS_8 = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
]


def _neighbors(p: tuple[int, int], on: set[tuple[int, int]]) -> list[tuple[int, int]]:
    x, y = p
    out = []
    for dx, dy in _NEIGHBORS_8:
        q = (x + dx, y + dy)
        if q in on:
            out.append(q)
    return out


def skeleton_to_strokes(skeleton_u8: np.ndarray) -> list[np.ndarray]:
    """Convert a 1px skeleton mask into polyline strokes.

    Returns list of Nx2 float32 arrays in (x,y) pixel coordinates.

    Strategy:
    - Build pixel graph with 8-connectivity
    - Identify endpoints (deg==1) and junctions (deg>=3)
    - Trace paths between endpoints/junctions
    - Handle cycles (all deg==2) by tracing remaining unvisited pixels

    Deterministic: endpoints processed in sorted order.
    """
    ys, xs = np.where(skeleton_u8 > 0)
    on = {(int(x), int(y)) for x, y in zip(xs.tolist(), ys.tolist(), strict=False)}
    if not on:
        return []

    deg: dict[tuple[int, int], int] = {}
    nbrs: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for p in on:
        ns = _neighbors(p, on)
        nbrs[p] = ns
        deg[p] = len(ns)

    endpoints = sorted([p for p, d in deg.items() if d == 1])
    junctions = sorted([p for p, d in deg.items() if d >= 3])

    # Track visited edges (undirected)
    visited_edge: set[tuple[tuple[int, int], tuple[int, int]]] = set()

    def edge_key(a: tuple[int, int], b: tuple[int, int]):
        return (a, b) if a <= b else (b, a)

    strokes: list[np.ndarray] = []

    def trace_path(start: tuple[int, int], nxt: tuple[int, int]) -> list[tuple[int, int]]:
        path = [start]
        prev = start
        cur = nxt
        visited_edge.add(edge_key(prev, cur))

        while True:
            path.append(cur)
            d = deg.get(cur, 0)
            if d == 0:
                break
            if d != 2:
                # endpoint or junction
                break

            # Continue through degree-2 node: choose the neighbor that's not prev
            nlist = nbrs[cur]
            if len(nlist) != 2:
                break
            a, b = nlist[0], nlist[1]
            nxt2 = b if a == prev else a

            if edge_key(cur, nxt2) in visited_edge:
                break

            prev, cur = cur, nxt2
            visited_edge.add(edge_key(prev, cur))

        return path

    # Trace from endpoints first
    for p in endpoints:
        for q in nbrs[p]:
            if edge_key(p, q) in visited_edge:
                continue
            path = trace_path(p, q)
            if len(path) >= 2:
                arr = np.asarray(path, dtype=np.float32)
                strokes.append(arr)

    # Trace from junctions (for branches not covered by endpoints)
    for p in junctions:
        for q in nbrs[p]:
            if edge_key(p, q) in visited_edge:
                continue
            path = trace_path(p, q)
            if len(path) >= 2:
                arr = np.asarray(path, dtype=np.float32)
                strokes.append(arr)

    # Handle cycles: any remaining unvisited edge belongs to a cycle
    remaining = []
    for p in on:
        for q in nbrs[p]:
            if edge_key(p, q) not in visited_edge:
                remaining.append((p, q))

    # Deterministic order
    remaining = sorted(set((edge_key(a, b) for a, b in remaining)))

    for a, b in remaining:
        if edge_key(a, b) in visited_edge:
            continue
        path = trace_path(a, b)
        if len(path) >= 2:
            strokes.append(np.asarray(path, dtype=np.float32))

    # Convert from (x,y) integer pixel centers to float32 points
    return [s.astype(np.float32) for s in strokes if s.shape[0] >= 2]
