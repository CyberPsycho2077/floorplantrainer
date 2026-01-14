# Heat-loss `project.json` schema (MVP v1)

This is a deliberately minimal, JSON-first schema to drive the first heat-loss calculations.

Philosophy:
- Geometry is human-authored.
- Ambiguity is reported, not auto-fixed.
- Keep units explicit; prefer meters.

---

## Top-level

```json
{
  "version": 1,
  "units": "m",
  "design": {
    "t_outside_c": -3,
    "t_inside_default_c": 20,
    "ach_default": 0.5
  },
  "constructions": {
    "u_external_wall": 0.30,
    "u_roof": 0.18,
    "u_ground_floor": 0.25,
    "u_exposed_floor": 0.30,
    "u_window": 1.60,
    "u_door": 1.80
  },
  "storeys": [
    {
      "id": "ground",
      "z0_m": 0,
      "z1_m": 3,
      "rooms": [
        {
          "id": "living",
          "polygon": [[0,0],[6,0],[6,4],[0,4]]
        }
      ],
      "openings": [
        {
          "id": "w1",
          "kind": "window",
          "polygon": [[6,1],[6,2],[6.1,2],[6.1,1]]
        }
      ]
    }
  ]
}
```

### Fields
- `version`: must be `1`.
- `units`: `"m"` (recommended) or `"px"`.
- `design.t_outside_c`: required.
- `constructions`: default U-values (W/m²K) for the MVP `simple_uA` method.
- `storeys[]`: ordered bottom → top.

---

## Storey

Required:
- `id`
- `z0_m`, `z1_m`

Optional:
- `px_per_m`: required only if `units=="px"`.
- `ground_contact_polygon`: if missing on bottom storey, we assume full ground contact and warn.

---

## Room

Required:
- `id`
- `polygon`: list of `[x,y]` points. Does not need to repeat the first point.

Optional:
- `t_inside_c` (defaults to `design.t_inside_default_c`)
- `height_m` (defaults to storey height `z1_m-z0_m`)
- `ach` (defaults to `design.ach_default`)
- per-room U overrides: `u_external_wall`, `u_roof`, `u_floor`

---

## Opening (MVP)

Required:
- `id`
- `kind`: `"window"` or `"door"`
- `polygon`: polygon ring (often a rectangle)

Optional:
- `u_value` (currently ignored; MVP uses `constructions.u_window/u_door`)

Attribution is currently heuristic:
- If opening centroid falls inside a room (with small tolerance) AND is near the storey footprint boundary, it counts toward that room’s external wall.

---

## Current limitations

- No explicit unheated zones / party walls in schema yet.
- Openings do not use sill/head heights yet; polygons must already reflect area.
- No thermal bridges.

The point is to get a deterministic baseline we can test and extend.
