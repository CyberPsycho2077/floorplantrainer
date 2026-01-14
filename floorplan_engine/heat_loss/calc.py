from __future__ import annotations

from dataclasses import asdict
from typing import Any

from shapely.geometry import LineString

from .geometry import (
    classify_horizontal_exposure,
    exterior_boundary_lines,
    interiors_boundary_lines,
    poly_from_ring,
    safe_union,
)
from .model import (
    HeatLossResult,
    Project,
    RoomHeatLoss,
    ValidationItem,
)


def _to_m(project: Project, storey_id: str, x: float) -> float:
    if project.units == "m":
        return float(x)
    # project.units == 'px'
    st = next((s for s in project.storeys if s.id == storey_id), None)
    if st is None or st.px_per_m is None or st.px_per_m <= 0:
        raise ValueError(f"storey {storey_id}: missing px_per_m")
    return float(x) / float(st.px_per_m)


def _ring_to_m(project: Project, storey_id: str, ring: list[tuple[float, float]]):
    return [(_to_m(project, storey_id, x), _to_m(project, storey_id, y)) for x, y in ring]


def compute_heat_loss(
    project: Project,
    *,
    method: str = "simple_uA",
    overlap_buffer_m: float = 0.05,
    sliver_area_m2: float = 0.10,
) -> HeatLossResult:
    """Compute an MVP heat-loss report.

This is intentionally conservative:
- If geometry is ambiguous, we warn.
- We do not attempt to “fix” invalid polygons.

Limitations (expected at this stage):
- No thermal bridges.
- Openings attribution is heuristic (centroid-to-room, boundary proximity).
- No explicit unheated/party-wall handling yet (future schema extension).
"""

    validations: list[ValidationItem] = []
    rooms_out: list[RoomHeatLoss] = []

    if method != "simple_uA":
        raise ValueError(f"Unsupported method: {method}")

    # Precompute storey footprints (union of room polygons)
    footprints: dict[str, Any] = {}
    storey_room_polys: dict[str, dict[str, Any]] = {}

    for st in project.storeys:
        if not st.rooms:
            validations.append(
                ValidationItem(
                    level="FAIL",
                    code="NO_ROOMS",
                    message=f"Storey '{st.id}' has no rooms; cannot compute heat loss.",
                    where={"storey": st.id},
                )
            )
            continue

        room_polys: dict[str, Any] = {}
        poly_list = []
        for r in st.rooms:
            ring_m = _ring_to_m(project, st.id, r.polygon)
            p = poly_from_ring(ring_m)
            if p.is_empty or getattr(p, "area", 0.0) <= 1e-9:
                validations.append(
                    ValidationItem(
                        level="FAIL",
                        code="ROOM_POLY_EMPTY",
                        message=f"Room '{r.id}' on storey '{st.id}' has empty/invalid polygon.",
                        where={"storey": st.id, "room": r.id},
                    )
                )
                continue
            room_polys[r.id] = p
            poly_list.append(p)

        storey_room_polys[st.id] = room_polys
        fp = safe_union(poly_list)
        if fp is None or fp.is_empty:
            validations.append(
                ValidationItem(
                    level="FAIL",
                    code="FOOTPRINT_EMPTY",
                    message=f"Storey '{st.id}' footprint is empty after union.",
                    where={"storey": st.id},
                )
            )
            continue
        footprints[st.id] = fp

    if any(v.level == "FAIL" for v in validations):
        # Still return a structured result, but computation will be incomplete.
        return HeatLossResult(
            project_version=project.version,
            method=method,
            rooms=rooms_out,
            q_total_w=0.0,
            validations=validations,
        )

    # Helpers for inter-storey overlap
    storey_index = {s.id: i for i, s in enumerate(project.storeys)}

    # Openings: precompute areas and shapely polys in meters
    openings_by_storey: dict[str, list[tuple[Any, str, float]]] = {}
    for st in project.storeys:
        ops = []
        for o in st.openings or []:
            ring_m = _ring_to_m(project, st.id, o.polygon)
            p = poly_from_ring(ring_m)
            if p.is_empty:
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="OPENING_POLY_EMPTY",
                        message=f"Opening '{o.id}' on storey '{st.id}' has invalid polygon; ignoring.",
                        where={"storey": st.id, "opening": o.id},
                    )
                )
                continue
            area = float(p.area)
            ops.append((p, o.kind, area))
        openings_by_storey[st.id] = ops

    # Compute per-room areas and exposures
    for st in project.storeys:
        fp = footprints.get(st.id)
        if fp is None:
            continue

        i = storey_index[st.id]
        above = footprints.get(project.storeys[i + 1].id) if i + 1 < len(project.storeys) else None
        below = footprints.get(project.storeys[i - 1].id) if i - 1 >= 0 else None

        horiz = classify_horizontal_exposure(
            fp,
            above,
            below,
            sliver_area_m2=float(sliver_area_m2),
            overlap_buffer_m=float(overlap_buffer_m),
        )

        # Ground contact handling
        ground_contact = None
        if st.ground_contact_polygon is not None:
            ground_contact = poly_from_ring(_ring_to_m(project, st.id, st.ground_contact_polygon))
        elif i == 0:
            # MVP default: bottom storey assumed all ground-contact.
            ground_contact = fp
            validations.append(
                ValidationItem(
                    level="WARN",
                    code="GROUND_CONTACT_ASSUMED",
                    message=f"Storey '{st.id}' has no ground_contact_polygon; assuming full ground contact (cantilevers may be wrong).",
                    where={"storey": st.id},
                )
            )

        # Boundary lines for external exposure: footprint exterior + courtyard holes
        ext_line = exterior_boundary_lines(fp)
        hole_lines = interiors_boundary_lines(fp)
        boundary_lines = [ext_line] + hole_lines
        boundary_union = boundary_lines[0]
        if len(boundary_lines) > 1:
            boundary_union = boundary_union.union(LineString([]))
            for ln in boundary_lines:
                boundary_union = boundary_union.union(ln)

        height_m = float(st.z1_m - st.z0_m)

        # Allocate roof/exposed/ground areas to rooms by intersection
        room_polys = storey_room_polys.get(st.id, {})
        for r in st.rooms or []:
            rp = room_polys.get(r.id)
            if rp is None or rp.is_empty:
                continue

            area_m2 = float(rp.area)
            if area_m2 < 0.5:
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="ROOM_TINY",
                        message=f"Room '{r.id}' on storey '{st.id}' is very small ({area_m2:.2f} m^2). Scale/geometry may be wrong.",
                        where={"storey": st.id, "room": r.id, "area_m2": area_m2},
                    )
                )

            t_inside = float(r.t_inside_c) if r.t_inside_c is not None else float(project.design.t_inside_default_c)
            ach = float(r.ach) if r.ach is not None else float(project.design.ach_default)
            room_h = float(r.height_m) if r.height_m is not None else float(height_m)

            delta_t = float(t_inside - project.design.t_outside_c)
            if delta_t <= 0:
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="DELTA_T_NONPOSITIVE",
                        message=f"Room '{r.id}' on storey '{st.id}' has non-positive ΔT ({delta_t:.1f}K). Check temps.",
                        where={"storey": st.id, "room": r.id},
                    )
                )

            # External wall length = overlap of room boundary with footprint boundary
            # (Includes courtyard holes as 'outside air'.)
            room_boundary = rp.boundary
            try:
                ext_overlap = room_boundary.intersection(boundary_union)
                ext_len = float(getattr(ext_overlap, "length", 0.0) or 0.0)
            except Exception:
                ext_len = 0.0
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="WALL_LEN_FAILED",
                        message=f"Failed computing external wall length for room '{r.id}' on '{st.id}'.",
                        where={"storey": st.id, "room": r.id},
                    )
                )

            walls_area = max(0.0, ext_len * room_h)

            # Horizontal allocations (by room area overlap)
            roof_area = 0.0
            if horiz.roof_area > 0:
                # Build roof region and intersect
                roof_region = fp if above is None or above.is_empty else fp.difference(above.buffer(overlap_buffer_m))
                try:
                    roof_region = roof_region.buffer(0)
                except Exception:
                    pass
                roof_area = float(rp.intersection(roof_region).area) if roof_region is not None else 0.0
                if roof_area < sliver_area_m2:
                    roof_area = 0.0

            # Floor: ground vs exposed underside vs internal
            ground_area = 0.0
            exposed_floor_area = 0.0

            if i == 0:
                # Bottom storey: ground contact minus any explicit exposed underside.
                if ground_contact is not None:
                    ground_area = float(rp.intersection(ground_contact).area)
                    # Any remainder is exposed underside (e.g., overhang) if not covered by below storey.
                    remainder = float(max(0.0, area_m2 - ground_area))
                    # If there is a below footprint (basement storey), it will be handled by 'below'.
                    exposed_floor_area = 0.0
                    if below is None and remainder > sliver_area_m2 and st.ground_contact_polygon is not None:
                        exposed_floor_area = remainder
                else:
                    ground_area = area_m2
            else:
                # Not bottom storey: exposed underside only if there is no below overlap.
                if below is None:
                    exposed_floor_area = area_m2
                else:
                    # Compute exposed region and intersect
                    exposed_region = fp.difference(below.buffer(overlap_buffer_m))
                    try:
                        exposed_region = exposed_region.buffer(0)
                    except Exception:
                        pass
                    exposed_floor_area = float(rp.intersection(exposed_region).area)
                    if exposed_floor_area < sliver_area_m2:
                        exposed_floor_area = 0.0

            # Openings attribution (heuristic)
            win_area = 0.0
            door_area = 0.0
            for op_poly, kind, op_area in openings_by_storey.get(st.id, []):
                c = op_poly.centroid
                # If centroid is not in the room, skip
                if not rp.buffer(0.02).contains(c):
                    continue
                # If the opening isn't near the storey footprint boundary, treat it as internal (ignore)
                try:
                    dist_to_env = float(c.distance(boundary_union))
                except Exception:
                    dist_to_env = 999.0
                if dist_to_env > 0.25:
                    continue
                if kind == "window":
                    win_area += op_area
                else:
                    door_area += op_area

            # Clamp: don't allow openings to exceed wall area
            if win_area + door_area > walls_area and walls_area > 0:
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="OPENINGS_EXCEED_WALL",
                        message=(
                            f"Room '{r.id}' on '{st.id}' has openings area ({win_area+door_area:.2f} m^2) "
                            f"exceeding gross external wall area ({walls_area:.2f} m^2). Geometry/heights likely wrong."
                        ),
                        where={"storey": st.id, "room": r.id},
                    )
                )
                # Cap openings
                scale = walls_area / max(1e-6, (win_area + door_area))
                win_area *= scale
                door_area *= scale

            net_wall_area = max(0.0, walls_area - win_area - door_area)

            # U-values
            u_wall = float(r.u_external_wall) if r.u_external_wall is not None else float(project.constructions.u_external_wall)
            u_roof = float(r.u_roof) if r.u_roof is not None else float(project.constructions.u_roof)

            # Floor U depends on classification
            if i == 0:
                u_ground = float(project.constructions.u_ground_floor)
                u_exposed = float(project.constructions.u_exposed_floor)
            else:
                u_ground = float(project.constructions.u_ground_floor)
                u_exposed = float(project.constructions.u_exposed_floor)

            u_win = float(project.constructions.u_window)
            u_door = float(project.constructions.u_door)

            # Transmission
            q_trans = 0.0
            q_trans += u_wall * net_wall_area * delta_t
            q_trans += u_roof * roof_area * delta_t
            q_trans += u_ground * ground_area * delta_t
            q_trans += u_exposed * exposed_floor_area * delta_t
            q_trans += u_win * win_area * delta_t
            q_trans += u_door * door_area * delta_t

            # Ventilation
            volume = area_m2 * room_h
            q_vent = 0.33 * ach * volume * delta_t

            rooms_out.append(
                RoomHeatLoss(
                    room_id=r.id,
                    storey_id=st.id,
                    q_trans_w=float(q_trans),
                    q_vent_w=float(q_vent),
                    q_total_w=float(q_trans + q_vent),
                    area_m2=float(area_m2),
                    volume_m3=float(volume),
                    delta_t_k=float(delta_t),
                    walls_area_m2=float(net_wall_area),
                    roof_area_m2=float(roof_area),
                    ground_floor_area_m2=float(ground_area),
                    exposed_floor_area_m2=float(exposed_floor_area),
                    windows_area_m2=float(win_area),
                    doors_area_m2=float(door_area),
                )
            )

        # Footprint exposure sanity checks
        if above is not None and not above.is_empty:
            # If the upper storey is almost same size but we still have roof area, warn.
            try:
                roof_region_area = float(fp.difference(above.buffer(overlap_buffer_m)).area)
            except Exception:
                roof_region_area = 0.0
            if 0 < roof_region_area < sliver_area_m2:
                validations.append(
                    ValidationItem(
                        level="WARN",
                        code="ROOF_SLIVER",
                        message=f"Storey '{st.id}' has tiny roof-exposed sliver ({roof_region_area:.3f} m^2). Likely alignment/trace jitter.",
                        where={"storey": st.id, "area_m2": roof_region_area},
                    )
                )

    total = float(sum(r.q_total_w for r in rooms_out))

    # Scale sanity check
    if rooms_out:
        areas = [r.area_m2 for r in rooms_out]
        if min(areas) < 1.0 or max(areas) > 250.0:
            validations.append(
                ValidationItem(
                    level="WARN",
                    code="AREA_OUTLIER",
                    message=(
                        "Room areas look suspicious (min/max out of expected range). "
                        "Check scale (px_per_m) and room polygons."
                    ),
                    where={"min_area_m2": float(min(areas)), "max_area_m2": float(max(areas))},
                )
            )

    return HeatLossResult(
        project_version=project.version,
        method=method,
        rooms=rooms_out,
        q_total_w=total,
        validations=validations,
    )


def heat_loss_result_to_json(result: HeatLossResult) -> dict[str, Any]:
    return asdict(result)
