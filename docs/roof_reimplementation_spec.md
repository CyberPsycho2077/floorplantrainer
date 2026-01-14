# Roof Re-Implementation Spec (Tent‑Pole Method)

Status: **NOT IMPLEMENTED** (roof code was removed intentionally to avoid conflicts).  
Goal: when we decide to bring roofs back, implement this in one pass with minimal, deterministic behavior aligned to our product rules.

## 0) Hard Product Rules (non-negotiable)

- **Plan geometry is authoritative**: footprint/ridge placement comes from plan edits only (no auto-correction).
- **Elevation edits are vertical-only**: elevation view controls heights, not plan placement.
- **Deterministic output**: same inputs produce identical mesh.
- **Footprint-bounded**: no overhang (unless implicit `roof.outline` is provided to override).
- **No thickness for now**: roof surface meets wall top.
- **Roofs must be optional**: missing/invalid roof data must never crash load/export.

## 1) Supported Roof Types (MVP)

- `flat`
- `pitched` (gable/hip-like) driven by a **user-edited ridge polyline**.

Notes:
- We do **not** attempt cross-gables, multi-ridge classification, or skeleton-based decomposition.
- “Gable vs hip end” is determined only by whether a ridge endpoint is snapped to the footprint boundary.

## 2) Coordinate + Height Conventions

- Plan is 2D meters: `{x, y}`.
- Three.js is Y-up, with plan `(x, y)` mapped to 3D `(x, z, -y)`.
- Floor heights:
  - `z0_m` = floor base
  - `story_height_m` = wall height
  - `eave_y_m = z0_m + story_height_m` (roof meets wall top)

Roofs are grounded indirectly through `z0_m` (no roof thickness).

## 3) Data Model (Project v1+)

### 3.1 Floor
Existing (already in use):
- `id`, `name`
- `footprint: number[][]` (polygon, meters)
- `z0_m: number`
- `story_height_m: number`

### 3.2 Roof (per floor)
Add a per-floor roof object (or list of roofs later). MVP is one roof per floor.

Recommended shape:

```json
{
  "roof": {
    "type": "flat" | "pitched",
    "floor_id": "floor0",

    "ridge": {
      "polyline": [[x,y], [x,y], ...],
      "snap_epsilon_m": 0.15
    },

    "heights": {
      "eave_y_m": 2.7,
      "ridge_y_m": 4.2
    }
  }
}
```

Rules:
- `heights.eave_y_m` is derived from floor (`z0_m + story_height_m`) but stored explicitly to preserve old exports and future per-edge edits.
- `heights.ridge_y_m` is **user-driven from elevation calibration**. Pitch is derived (display-only).
- Ridge polyline may be empty for `flat`.

Explicit non-goals (hard reject for MVP):
- Branching ridge graphs (a ridge is a single polyline, no T-junctions)
- Self-intersecting ridge polylines
- Ridge points far outside footprint (see validation rules)

Backward compatibility:
- If a file contains legacy roof fields (`roofs`, `roof_lines`, etc.), ignore safely.

## 4) UX Requirements (Minimal)

### 4.1 Plan View (placement)
- User can:
  - Set roof type (`flat` / `pitched`).
  - For `pitched`: draw/edit a **ridge polyline** (points in meters).
- Editing constraints:
  - No auto-repair of footprint.
  - Ridge endpoints may **snap** to footprint boundary only if within `snap_epsilon_m` (on build/export; optional during edit).

### 4.2 Elevation View (heights)
- User can:
  - Set/confirm `eave_y_m` (typically equals wall top).
  - Set `ridge_y_m` using two draggable horizontal guides (eave line + ridge line).
- We do **not** ask for pitch; we compute pitch as a derived metric.

Derived metric (display only):
- For each roof patch, compute local pitch $\theta = \arctan(\Delta y / d)$.

UX note (to reduce confusion):
- When ridge endpoints are within snap distance of the footprint boundary, show a simple “snap indicator” at the endpoint (visual feedback only; no extra modes).

## 5) Geometry Algorithm (Tent‑Pole, Planar Patches)

### 5.1 Why this method
We avoid generic triangulation-as-terrain because it tends to create micro-faceted, “wobbly” slopes. Instead we build roof faces as **explicit planar patches** that connect:
- a footprint eave edge at `eave_y_m`
- to a chosen ridge segment at `ridge_y_m`

This guarantees each patch is planar.

### 5.2 Inputs
- Footprint polygon `P = [p0..p(n-1)]` (meters)
- Ridge polyline `R = [r0..r(m-1)]` (meters)
- `eave_y_m`, `ridge_y_m`

### 5.3 Pre-flight validation
Fail fast to “no roof mesh” if:
- footprint missing, < 3 points, self-intersecting (optional check), or area ~0
- `ridge_y_m <= eave_y_m` for pitched roof
- ridge polyline has fewer than 2 points for pitched roof

Reject (or auto-fix) ridge topology for pitched roof:
- Remove consecutive duplicate ridge points (within `EPS_POINT_M`).
- If ridge polyline self-intersects → reject pitched roof and fall back to flat.
- If ridge has any point outside footprint by more than `RIDGE_OUTSIDE_ALLOW_M` → reject pitched roof and fall back to flat.
- If ridge length < `MIN_RIDGE_LEN_M` → reject pitched roof and fall back to flat.

Normalization:
- Ensure footprint winding is consistent (CCW recommended).
- Remove duplicate consecutive points (footprint + ridge).

Constants (MVP defaults; keep in one place):
- `EPS_POINT_M = 1e-4`
- `MIN_FOOTPRINT_AREA_M2 = 1e-3`
- `MIN_RIDGE_LEN_M = 0.30`
- `RIDGE_OUTSIDE_ALLOW_M = 0.05` (tolerate tiny numeric drift)

### 5.4 Snap ridge endpoints (gable/hip control)
For each ridge endpoint `r0` and `rLast`:
- compute closest point on footprint boundary segments
- if distance <= `snap_epsilon_m`, replace endpoint with that boundary point

Snap epsilon guidance:
- Default `snap_epsilon_m` should be **small** and scale gently with building size.
- Recommended default function:

$$\text{snap\_epsilon\_m} = \text{clamp}(0.02, 0.01\cdot \text{bboxDiag}_m, 0.08)$$

Interpretation:
- snapped endpoint → yields a gable end cap in plan (ridge hits wall)
- unsnapped endpoint → yields hip-like end behavior

### 5.5 Ridge segments
Convert ridge polyline to segments:
- `S_i = (R[i], R[i+1])`
- Drop degenerate segments.

### 5.6 Assign each footprint edge to a ridge segment
For each footprint edge `E_j = (P[j], P[j+1])`:
- For each ridge segment `S_i` compute a score:
  - **Parallelism**: `par = |dot(unit(E_j), unit(S_i))|` (1 = parallel)
  - **Proximity**: `dist = distance between midpoints` (or segment-to-segment distance)

Define distance normalization (unitless):
- `bboxDiag_m = length(footprintBBoxDiagonal)`
- `distNorm = clamp(0, dist / max(bboxDiag_m, 1e-6), 1)`

Choose the ridge segment with max score:

$$\text{score} = W_{par}\cdot par - W_{dist}\cdot distNorm$$

MVP defaults:
- `W_par = 1.0`
- `W_dist = 0.25`

Rationale:
- Parallelism should dominate, but distance breaks ties deterministically.

Tie-breaker: smaller `dist`.

Rationale:
- Planar roof faces are most plausible when eave edges are roughly parallel to the ridge segment controlling them.

### 5.7 Build one planar patch per footprint edge
For footprint edge `E = (A,B)` assigned to ridge segment `S = (C,D)`:

1) Work in plan (2D meters). Let `u = unit(S)`.
2) Compute a normal direction `n = perp(u)`.
3) For each endpoint `A` and `B`, compute the closest point on the ridge segment line along the normal direction:
   - project `A` onto the infinite line through `S`, then clamp to segment extents.
   - call results `RA`, `RB` (both on `S`, clamped).
4) Create 3D vertices:
   - `A3 = (A.x, eave_y_m, -A.y)`
   - `B3 = (B.x, eave_y_m, -B.y)`
   - `RA3 = (RA.x, ridge_y_m, -RA.y)`
   - `RB3 = (RB.x, ridge_y_m, -RB.y)`

5) Triangulate patch:
- If `RA` and `RB` are distinct:
  - triangles: `(A3, B3, RB3)` and `(A3, RB3, RA3)`
- If clamping collapses both to same ridge point (degenerate):
  - triangle: `(A3, B3, RA3)` if area > eps

6) Triangle validity / clipping guard (stronger than centroid-only):
- Keep a triangle only if:
  - all 3 vertices are inside-or-on the footprint boundary (point-in-polygon with edge tolerance), AND
  - none of the triangle edges intersect the footprint boundary except at shared endpoints.

This avoids many concave-footprint failure cases without requiring full polygon boolean clipping.

This produces a mesh that is:
- footprint-bounded
- per-edge planar
- fully determined by footprint + ridge polyline + heights

### 5.8 L-shapes and re-entrant corners (valleys)
Problem: concave footprints can cause overlaps/gaps; “nearest ridge point” can be wrong for complex concavities.

MVP valley policy (deterministic + safe):

1) Detect reflex (concave) vertices of the footprint.
2) If reflex count is 0 → no valley handling needed.
3) If reflex count is 1 or 2 (typical L-shape):
   - For each reflex vertex `V`, pick a target point on the ridge polyline by:
     - projecting `V` to the *closest point on the entire ridge polyline*, not just nearest vertex.
   - Create a valley seam segment `V → RV`.
   - Validate seams:
     - seams must not cross each other
     - seams must not cross the footprint boundary except at `V`
     - seam length must be > `MIN_VALLEY_LEN_M`
   - Use seams only as a **triangle rejection rule**:
     - reject any candidate triangle whose centroid-to-assigned-ridge segment segment crosses any valley seam.
4) If reflex count >= 3 OR seams fail validation → pitched roof is considered unsupported for this footprint:
   - fall back to flat roof (no crash).

Constants:
- `MIN_VALLEY_LEN_M = 0.30`

This explicitly acknowledges that U-shaped/courtyard footprints are deferred for MVP.

### 5.9 Flat roof
- Generate a single polygon fill at `eave_y_m` clipped to footprint.
- Triangulation can use `THREE.ShapeUtils.triangulateShape(contour, holes)` to avoid adding new dependencies.

## 5.10 Ridge corner seams (expected behavior)

Because the ridge is a **polyline** (can turn corners), the roof will naturally have a visible crease where the ridge changes direction.

We explicitly accept this for MVP:
- It matches user intent (an L-shaped ridge implies a non-single-plane roof network).
- It avoids hidden smoothing heuristics.

If later desired, we can add optional ridge densification and/or per-corner beveling as a rendering-only improvement.

## 6) Output Mesh Requirements

- Three.js `BufferGeometry` triangles.
- Winding consistent (outward normals).
- Grounding:
  - Roof vertices must be in the same world frame as walls; no additional vertical offsets.
- Export:
  - Roof mesh is optional. If omitted, GLB export still works.

## 6.1 Interactive preview strategy (MVP)

Roofs must feel responsive without adding complex caching.

Recommended approach:
- Rebuild roof mesh on pointer-move with throttling (e.g. 30–60ms), or rebuild only on pointer-up for very large footprints.
- Cache the edge→ridge assignment results and only recompute if:
  - ridge polyline changed, OR
  - footprint changed.

Performance envelope (initial targets):
- Footprint vertices: <= 256
- Ridge polyline points: <= 64
If above these limits, degrade gracefully:
- preview: update on pointer-up only
- export: still allowed, but log a warning

## 7) Failure Handling

Minimal and safe:
- If roof data invalid → generate **no roof**, but do not crash.
- If pitched roof has ridge but assignment fails → fall back to flat roof preview.
- Always log a single-line warning with enough context to debug.

## 8) Implementation Plan (Files + Responsibilities)

Keep roof code isolated to prevent future “conflict sprawl”.

### 8.1 New module(s)
- `electron_scribbler/src/roof/roof_types.js` (type defs + validators)
- `electron_scribbler/src/roof/roof_build.js` (mesh generation only)
- `electron_scribbler/src/roof/roof_edit.js` (plan UI editing)
- `electron_scribbler/src/roof/roof_geom.js` (pure geometry helpers: point-in-poly, segment intersection, reflex detection)

### 8.2 Touchpoints
- `electron_scribbler/src/renderer.js`
  - imports roof module
  - integrates into Three.js build + GLB export
  - integrates plan tool mode + elevation handles
- `electron_scribbler/src/index.html` + `style.css`
  - minimal UI controls

### 8.3 Project JSON IO
- Loader:
  - tolerate missing roof data
  - ignore unknown legacy keys
- Saver:
  - only writes `roof` if present and valid

## 9) Acceptance Criteria (what “done” means)

1) Determinism: identical inputs produce identical GLB bytes (or identical vertex arrays within float tolerance).
2) Plan authority: moving ridge in plan changes mesh; elevation height does not move ridge in plan.
3) Elevation authority: changing ridge height updates roof height with no plan drift.
4) Planarity: each generated patch consists of triangles co-planar by construction.
5) Robustness:
   - concave footprint does not crash; worst-case falls back to flat roof.
6) Zero interference: if roof is absent, everything else (walls/openings/elevations/3D export) behaves exactly as today.

## 9.1 Test Strategy (required before merging)

Keep tests pure (no DOM / no Three.js renderer needed):
- Unit-test `roof_geom` and `roof_build` with deterministic inputs and expected triangle counts / invariants.

Minimum test cases:
1) Simple rectangle footprint + straight ridge (centered) → symmetric roof
2) Rectangle + off-center ridge → asymmetric pitches (allowed)
3) L-shape footprint + L-ridge → builds without overlaps (or falls back deterministically)
4) U-shape / courtyard footprint → must fall back to flat
5) Ridge self-intersection → must fall back to flat
6) Ridge points outside footprint beyond tolerance → must fall back to flat
7) Degenerate footprint (area ~0) → no roof
8) Ridge_y <= eave_y → no pitched roof

Invariants to assert:
- No NaNs
- All triangles pass the “inside + no boundary intersections” rule
- Deterministic ordering: stable vertex/triangle ordering given stable inputs

## 10) Notes / Deferred Work

- Per-edge eave heights (advanced)
- Overhang + thickness
- Room ceiling caps / loft floors (volume-only)
- Cross-gables / multiple ridge networks
- Straight-skeleton based decomposition
- Better concave handling (true polygon partition)

### 10.1 Deferred add-on: flat ceiling cap for room volumes

Motivation:
- The exterior roof surface (pitched, heightfield, etc.) often does **not** equal the interior room ceiling.
- Many rooms have a flat drywall ceiling at some height, with attic space above.

Goal:
- Add a minimal, optional “ceiling cap” per room that affects **volume calculation only**.
- This does not change roof mesh generation and preserves the hard product rules (plan-authoritative geometry; elevation edits are vertical-only).

Proposed minimal room fields (shape can vary with existing room schema):

```json
{
  "ceiling": {
    "mode": "follows_roof" | "flat",
    "flat_y_m": 2.4
  }
}
```

Interpretation for room volume:
- If `mode = follows_roof`: ceiling height at plan point is `h(x,y)` (the roof height evaluated at that point).
- If `mode = flat`: ceiling height at plan point is `min(h(x,y), flat_y_m)`.

Volume integral concept (for a room polygon `Q` at floor base `z0_m`):

$$V = \iint_{(x,y)\in Q} \max\big(0,\; (\min(h(x,y),\; h_{cap}) - z0_m)\big)\,dx\,dy$$

Where:
- `h(x,y)` is the roof heightfield in world Y (or any roof evaluator we support).
- `h_cap = +\infty` for `follows_roof`, else `flat_y_m` for `flat`.

Implementation guidance (MVP-friendly):
- Compute volume via triangulation of the room polygon and numerical evaluation at triangle vertices (or centroid), deterministically.
- This feature should not require any changes to roof mesh topology.

### 10.2 Implemented add-on: Independent Roof Outline (Overhangs)

To support custom roof shapes ("Draw from all 4 sides" and "Drag it across"), the system now supports:
- `roof.outline` (optional): polygon meters.
- If present, the roof is generated from this outline instead of the floor footprint.
- This allows **Overhangs** and **Offset Roofs**.
- Snapping logic for ridge endpoints now snaps to `roof.outline` if present.

Deferred (but noted as future research directions):
- Straight skeleton decomposition (gold standard for complex concavities)
- Constrained triangulation with ridge edges as constraints (planarity still needs patching)
