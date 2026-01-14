from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

from .model import (
    ConstructionLibrary,
    DesignParams,
    Opening,
    Project,
    Room,
    Storey,
)


def _parse_xy_ring(obj: Any) -> list[tuple[float, float]]:
    if not isinstance(obj, list) or len(obj) < 3:
        raise ValueError("Expected polygon ring as list of [x,y] points")
    out: list[tuple[float, float]] = []
    for p in obj:
        if not isinstance(p, list) or len(p) != 2:
            raise ValueError("Polygon points must be [x,y]")
        out.append((float(p[0]), float(p[1])))
    return out


def _parse_room(obj: Any) -> Room:
    if not isinstance(obj, dict):
        raise ValueError("room must be an object")
    rid = str(obj.get("id") or "")
    if not rid:
        raise ValueError("room.id is required")
    poly = _parse_xy_ring(obj.get("polygon"))
    return Room(
        id=rid,
        polygon=poly,
        t_inside_c=(float(obj["t_inside_c"]) if obj.get("t_inside_c") is not None else None),
        height_m=(float(obj["height_m"]) if obj.get("height_m") is not None else None),
        ach=(float(obj["ach"]) if obj.get("ach") is not None else None),
        u_external_wall=(float(obj["u_external_wall"]) if obj.get("u_external_wall") is not None else None),
        u_roof=(float(obj["u_roof"]) if obj.get("u_roof") is not None else None),
        u_floor=(float(obj["u_floor"]) if obj.get("u_floor") is not None else None),
        meta=(obj.get("meta") if isinstance(obj.get("meta"), dict) else None),
    )


def _parse_opening(obj: Any) -> Opening:
    if not isinstance(obj, dict):
        raise ValueError("opening must be an object")
    oid = str(obj.get("id") or "")
    if not oid:
        raise ValueError("opening.id is required")
    kind = obj.get("kind")
    if kind not in ("window", "door"):
        raise ValueError("opening.kind must be 'window' or 'door'")
    poly = _parse_xy_ring(obj.get("polygon"))
    u_value = obj.get("u_value")
    return Opening(
        id=oid,
        kind=kind,
        polygon=poly,
        u_value=(float(u_value) if u_value is not None else None),
        meta=(obj.get("meta") if isinstance(obj.get("meta"), dict) else None),
    )


def load_project(path: str | Path) -> Project:
    p = Path(path)
    data = json.loads(p.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("project.json must be an object")

    version = int(data.get("version") or 0)
    if version != 1:
        raise ValueError(f"Unsupported project version: {version} (expected 1)")

    units = data.get("units")
    if units not in ("m", "px"):
        raise ValueError("units must be 'm' or 'px'")

    d = data.get("design") or {}
    if not isinstance(d, dict):
        raise ValueError("design must be an object")
    if d.get("t_outside_c") is None:
        raise ValueError("design.t_outside_c is required")
    design = DesignParams(
        t_outside_c=float(d["t_outside_c"]),
        t_inside_default_c=float(d.get("t_inside_default_c", 20.0)),
        ach_default=float(d.get("ach_default", 0.5)),
    )

    c = data.get("constructions") or {}
    if not isinstance(c, dict):
        raise ValueError("constructions must be an object")
    constructions = ConstructionLibrary(
        u_external_wall=float(c.get("u_external_wall", 0.30)),
        u_roof=float(c.get("u_roof", 0.18)),
        u_ground_floor=float(c.get("u_ground_floor", 0.25)),
        u_exposed_floor=float(c.get("u_exposed_floor", 0.30)),
        u_window=float(c.get("u_window", 1.60)),
        u_door=float(c.get("u_door", 1.80)),
    )

    storeys_raw = data.get("storeys")
    if not isinstance(storeys_raw, list) or not storeys_raw:
        raise ValueError("storeys must be a non-empty list")

    storeys: list[Storey] = []
    for s in storeys_raw:
        if not isinstance(s, dict):
            raise ValueError("each storey must be an object")
        sid = str(s.get("id") or "")
        if not sid:
            raise ValueError("storey.id is required")
        z0_m = float(s.get("z0_m"))
        z1_m = float(s.get("z1_m"))
        if z1_m <= z0_m:
            raise ValueError(f"storey {sid}: z1_m must be > z0_m")

        px_per_m = s.get("px_per_m")
        if units == "px":
            if px_per_m is None:
                raise ValueError(f"storey {sid}: px_per_m is required when units='px'")
            px_per_m = float(px_per_m)
            if px_per_m <= 0:
                raise ValueError(f"storey {sid}: px_per_m must be > 0")
        else:
            px_per_m = float(px_per_m) if px_per_m is not None else None

        rooms_raw = s.get("rooms") or []
        if not isinstance(rooms_raw, list):
            raise ValueError(f"storey {sid}: rooms must be a list")
        rooms = [_parse_room(r) for r in rooms_raw]

        openings_raw = s.get("openings") or []
        if not isinstance(openings_raw, list):
            raise ValueError(f"storey {sid}: openings must be a list")
        openings = [_parse_opening(o) for o in openings_raw]

        gc_poly = s.get("ground_contact_polygon")
        ground_contact_polygon = _parse_xy_ring(gc_poly) if gc_poly is not None else None

        storeys.append(
            Storey(
                id=sid,
                z0_m=z0_m,
                z1_m=z1_m,
                px_per_m=px_per_m,
                rooms=rooms,
                openings=openings,
                ground_contact_polygon=ground_contact_polygon,
            )
        )

    return Project(version=version, units=units, design=design, constructions=constructions, storeys=storeys)


def project_to_json_dict(project: Project) -> dict[str, Any]:
    return asdict(project)
