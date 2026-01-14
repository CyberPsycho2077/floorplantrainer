from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal


Units = Literal["m", "px"]


@dataclass(frozen=True)
class DesignParams:
    t_outside_c: float
    t_inside_default_c: float = 20.0
    ach_default: float = 0.5


@dataclass(frozen=True)
class ConstructionLibrary:
    # Simple MVP: U-values by type.
    # Units: W/m2K
    u_external_wall: float = 0.30
    u_roof: float = 0.18
    u_ground_floor: float = 0.25
    u_exposed_floor: float = 0.30
    u_window: float = 1.60
    u_door: float = 1.80


@dataclass(frozen=True)
class Room:
    id: str
    polygon: list[tuple[float, float]]  # closed not required; treated as a ring

    # Thermal inputs
    t_inside_c: float | None = None
    height_m: float | None = None
    ach: float | None = None

    # Optional per-room U overrides
    u_external_wall: float | None = None
    u_roof: float | None = None
    u_floor: float | None = None  # ground or exposed, decided by classification

    meta: dict[str, Any] | None = None


@dataclass(frozen=True)
class Opening:
    id: str
    kind: Literal["window", "door"]
    polygon: list[tuple[float, float]]  # rectangle ring (or any poly)
    u_value: float | None = None
    meta: dict[str, Any] | None = None


@dataclass(frozen=True)
class Storey:
    id: str
    z0_m: float
    z1_m: float

    # Optional: for px units.
    px_per_m: float | None = None

    rooms: list[Room] | None = None
    openings: list[Opening] | None = None

    # Optional polygon defining where the floor touches ground.
    # If absent on the bottom storey, we assume full ground contact.
    ground_contact_polygon: list[tuple[float, float]] | None = None


@dataclass(frozen=True)
class Project:
    version: int
    units: Units
    design: DesignParams
    constructions: ConstructionLibrary
    storeys: list[Storey]


@dataclass(frozen=True)
class ValidationItem:
    level: Literal["PASS", "WARN", "FAIL"]
    code: str
    message: str
    where: dict[str, Any] | None = None


@dataclass(frozen=True)
class RoomHeatLoss:
    room_id: str
    storey_id: str
    q_trans_w: float
    q_vent_w: float
    q_total_w: float
    area_m2: float
    volume_m3: float
    delta_t_k: float

    # Debug breakdown
    walls_area_m2: float
    roof_area_m2: float
    ground_floor_area_m2: float
    exposed_floor_area_m2: float
    windows_area_m2: float
    doors_area_m2: float


@dataclass(frozen=True)
class HeatLossResult:
    project_version: int
    method: str
    rooms: list[RoomHeatLoss]
    q_total_w: float
    validations: list[ValidationItem]
