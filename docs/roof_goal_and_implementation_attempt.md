# Roof Goal + Implementation Attempt Notes

Date: 2026-01-14

This document is a short, narrative explanation of:
1) what we’re trying to achieve with roofs, and
2) what we attempted / discovered while trying to implement it.

It complements (and should stay consistent with) the more formal MVP spec in [docs/roof_reimplementation_spec.md](docs/roof_reimplementation_spec.md).

## 1) Goal (what we want)

### Primary product goal
- Avoid roof geometry that self-intersects, “clips into the space under it”, or behaves unpredictably around valleys / concave footprints.
- Keep the system **deterministic** and aligned with the app’s core rules:
  - plan geometry is authoritative
  - elevation edits are vertical-only
  - footprint-bounded (no overhang)
  - roofs optional (missing/invalid roof data must never crash load/export)

### Practical scope decision
We explicitly accepted a simplification:
- A **single heightfield roof** is OK.
  - Meaning: for any plan point $(x,y)$ inside the footprint, there is at most one roof height $h(x,y)$.
  - This prevents multi-valued roof surfaces (overhangs, stacked roofs, undercuts), which are the common source of “clipping under” artifacts.

### Why the heightfield constraint solves the “clipping” symptom
When you build roofs by “extruding planes from each side” (or generating multiple competing roof planes), valleys/crossings can produce two surfaces occupying the same $(x,y)$ with different heights (or surfaces that geometrically intersect). If we enforce a single-valued roof height function, we can merge candidates into one consistent surface.

## 2) The key idea we tried (anti-clipping workaround)

### Envelope merge (workaround merger)
We mapped the “workaround merger” idea to a deterministic envelope:
- Build several candidate roof surfaces (typically planar patches).
- Merge them into one roof heightfield by taking a pointwise envelope:
  - common choice: $h(x,y) = \min_i h_i(x,y)$ (or $\max$ depending on convention)

This guarantees:
- you never have two roof heights at the same $(x,y)$
- surfaces won’t cross each other (because you only keep one)

Notes:
- The envelope rule is deterministic.
- It is not guaranteed to match real-world roof topology in all cases, but it is robust and eliminates the specific “clipping under” failure mode.

## 3) Interior volume requirement (what we realized)

The user’s downstream need is room volume, not perfect exterior roof realism.

Important distinction:
- The **exterior roof surface** is not always the **interior ceiling**.
- Many homes have a flat ceiling with attic space above.

### Proposed follow-on feature: per-room ceiling cap (volume-only)
We documented a minimal add-on in the spec (see section “10.1 Deferred add-on: flat ceiling cap for room volumes”):
- Each room can have:
  - `ceiling.mode = follows_roof | flat`
  - `ceiling.flat_y_m`
- For volume computation:
  - `follows_roof`: ceiling height is `h(x,y)`
  - `flat`: ceiling height is `min(h(x,y), flat_y_m)`

This keeps exterior roof geometry unchanged while allowing accurate interior volumes.

## 4) What we attempted during implementation

### 4.1 Initial assumption
We initially believed roof code had been removed and would need to be reimplemented “in one pass” according to [docs/roof_reimplementation_spec.md](docs/roof_reimplementation_spec.md).

### 4.2 Repository discovery (important)
While preparing to implement, we found that a roof subsystem already exists in the Electron app:

- Roof modules:
  - `electron_scribbler/src/roof/roof_types.js`
  - `electron_scribbler/src/roof/roof_geom.js`
  - `electron_scribbler/src/roof/roof_build.js`

- Integration point:
  - `electron_scribbler/src/renderer.js` already imports roof code and includes roof meshes in the 3D build/export path.

- Unit tests already present:
  - `electron_scribbler/test/roof_build.test.js`
  - `electron_scribbler/test/roof_geom.test.js`

This discovery means the spec’s header “Status: NOT IMPLEMENTED (roof code was removed…)” is likely stale relative to the current workspace state.

### 4.3 What the existing implementation appears to do (high-level)
Based on inspection:
- It can build roof triangles/meshes per floor.
- It includes a deterministic fallback that behaves like a heightfield “hip roof” (distance-to-boundary scaled to ridge height).
- It supports user edits in the UI for:
  - ridge polyline
  - painted flat roof rectangles (unioned)

### 4.4 What we validated / tested
- Node unit tests for roof geometry/build run successfully via the Electron package’s test runner.
- The Electron app can be started via `npm start` (running from the correct folder matters on Windows).

## 5) What’s still missing (next implementation step)

Even though roof mesh generation exists, the follow-on goal for **volume correctness** is not implemented yet:

- Add per-room ceiling cap behavior to the Python heat-loss/volume pipeline.
  - Likely touchpoints:
    - `floorplan_engine/heat_loss/model.py`
    - `floorplan_engine/heat_loss/calc.py`

The roof UI/mesh can remain as-is; this is a volume-only change.

## 6) Recommended reconciliation (doc vs code)

There is a mismatch between:
- the spec saying roof is “NOT IMPLEMENTED / removed”, and
- the workspace containing active roof modules and tests.

Two options:
1) Update the spec header/status to reflect reality (roof code exists), and clarify whether the existing implementation is the intended MVP.
2) If the existing roof code is intentionally “legacy/experimental”, move it behind a feature flag or document that it’s present but not considered product-ready.

Either way, keeping the docs consistent with the repo will reduce confusion.
