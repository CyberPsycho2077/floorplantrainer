# Heat-Loss CAD Software: Evaluation + What We Must Build

Date: 2026-01-11

This document reviews what established “CAD-drawn heat loss / heating design” tools typically provide (e.g., Heat Engineer, Wrightsoft Right‑Suite / Right‑CAD, Avenir HeatCAD / LoopCAD) and translates that into an implementation checklist for this repo.

The guiding principle for this project remains:
- **Human-authored geometry is the source of truth** (scribble/walls/opening cuts).
- AI can assist, but only as **validation / suggestion** and must not silently “fix” geometry.

---

## 1) What the market tools do (capabilities snapshot)

### 1.1 Common product pattern
Most successful tools combine:
- **Plan import** (PDF/image/DWG), quick scaling, and **CAD-like tracing**.
- **Room-by-room heat loss** (transmission + ventilation/infiltration).
- **Emitter sizing** (radiators / convectors / UFH outputs) from room loads.
- **System hydraulics**: pipe sizing, pump head, flow rates, balancing.
- **Compliance + reporting**: branded client-facing reports; standards-driven inputs.
- **3D views** (sometimes) for presentation and layout validation.
- **Integrations** (CRM, equipment catalogs, export formats).

### 1.2 Notes from representative tools (high level)
These are paraphrased from public product pages and common usage patterns:

- **Heat Engineer** positions as: heat-loss survey methods + CAD design + “pipe and pump sizing”, plus features like radiator/emitter sizing, low-temp system suitability, compliance assistance, reporting, and third-party integrations.
- **Wrightsoft** emphasizes standards-driven load calculations (e.g., Manual‑J / other methods depending on region), design/permitting workflows, and add-ons like radiant loops and 3D CAD.
- **HeatCAD/LoopCAD (Avenir)** highlight drawing-based heating/cooling load calculations, optional standards packs (region-specific), plus radiant/hydronic design with automated loop generation and full hydronic calculations.

Takeaway: the “killer feature” is not just heat loss math; it’s the **end-to-end workflow** from plan → rooms → loads → emitter/hydronics → printable report.

---

## 2) What “fully work” means for this repo

### 2.1 Definition of done (product level)
A user can:
1) Import a plan (image/PDF), scale it, and align storeys.
2) Trace/confirm rooms, walls, and openings with the CAD-like authoring tools.
3) Provide minimal building inputs (construction types, design temps, ventilation assumptions, ceiling heights).
4) Press “Calculate” and get:
   - Room-by-room heat loss breakdown
   - Whole-building design load
   - Suggested emitter sizing per room (radiator/UFH)
   - Pipework sizing + pump head estimate for a defined schematic
   - A client-facing report + an engineer-facing detail report
5) See validation warnings (geometry issues, missing data, suspicious results) without auto-modification.

### 2.2 What is **not** required initially
To avoid over-scoping:
- Full BIM/Revit-level semantics (we can stay 2.5D).
- Automatic “perfect” CAD extraction from messy scans (we can require the user to trace).
- Full compliance certification generation (we can provide “inputs + calculations + evidence” first).

---

## 3) Required data model (minimum viable semantics)

### 3.1 Core entities
We need a stable project model that can be saved/loaded and versioned.

**Project**
- Site: location / design outdoor temperature set
- Units and standard presets (region-specific)
- Storeys
- Construction library (assemblies and U-values)
- Ventilation/infiltration assumptions

**Storey**
- Plan image(s)
- Scale (px→m)
- Elevation data (optional): window head/sill heights per façade
- Geometry:
  - Rooms (polygons)
  - Walls (centerlines / thickness)
  - Openings (cuts anchored to walls)

**Room**
- Polygon, name, use type
- Ceiling height (m)
- Design internal temp (°C)
- Ventilation method and rates (ACH or flow)

**BuildingElement** (derived)
- External wall segments by room boundary
- Party walls / internal walls (heat transfer often ignored or modeled separately)
- Floors (to ground / to unheated space / internal)
- Ceilings/roofs
- Openings (windows/doors) with area + U-value + frame fraction (later)

### 3.2 Storage format
Recommend a single JSON file per project, e.g.
- `projects/<name>/project.json`
with separate binary assets:
- plan images
- scribble masks
- elevation screenshots

The existing `opening_cuts` output from the Electron tool should become the canonical opening geometry layer.

---

## 4) Geometry → thermal model pipeline

### 4.1 Inputs we already have (or can have)
From existing work in this repo:
- Wall segments / nodes from the Walls tool
- Opening cuts authored during wall tracing (`opening_cuts`)
- Room segmentation model (optional) + manual corrections
- Multi-floor aligner demo (needs to evolve to real image alignment)
- Elevation screenshot annotation for heights (manual-first)

### 4.2 What we must derive
From plan geometry and scale:
- Room areas $A_r$ and volumes $V_r = A_r \cdot h_r$
- External perimeter segments per room
- Wall surface areas $A_{wall} = L_{wall} \cdot h_{wall}$
- Opening areas and placement (needs height inputs for accurate area)
- Adjacencies: room↔room boundaries; room↔outside; room↔unheated spaces

### 4.3 Key failure modes (must validate)
- Non-manifold / self-intersecting room polygons
- Gaps between walls that leak “outside” classification
- Openings not anchored to a wall or spanning corners
- Missing scale / inconsistent storey scale
- Missing ceiling heights (volume cannot be computed)

These should produce PASS/WARN/FAIL artifacts, consistent with the repo’s “AI validates, not edits” philosophy.

---

## 4.4 Edge cases “brain scramble”: where exposure classification breaks

This is the part that regularly causes *massive* errors in heat-loss outputs: small geometric or storey footprint differences that accidentally turn an internal/ground-adjacent surface into “external air”. The safest approach is:

- Never silently assume “outside” when there’s ambiguity.
- Compute exposure with tolerances.
- Surface-by-surface classify into **Outside Air / Ground / Unheated Space / Adjacent Dwelling / Internal**.
- Emit warnings + an overlay for anything uncertain.

Below is a checklist of the nastiest cases and what we should do about them.

### A) Tiny footprint deltas (the classic false “exposed wall”)
**Symptom**: upper floor footprint is shifted by a few pixels, or the aligner is “almost right”. A wall segment that should be vertically continuous becomes “external” for a thin sliver band.

**Causes**
- Storey alignment tolerance too strict.
- Different scaling between floors.
- Slightly different tracing of the same façade.

**Mitigations**
- Treat storey alignment as an explicit, stored transform (translation/rotation/scale) with a user-visible “alignment confidence”.
- In surface classification, ignore *sliver differences* below thresholds:
  - area threshold (e.g., < 0.1 m²)
  - width threshold (e.g., < 0.05–0.10 m)
- Classify slivers as **UNCERTAIN** rather than Outside Air.
- Show a “red sliver overlay” and require user confirmation (“this band is actually external”).

### B) Setbacks, step-backs, and partial upper floors (roof over part of ground floor)
**Example**: a 2‑storey main house plus 1‑storey extension. The extension roof is exposed, but the extension is not the building’s top storey.

**What breaks**: naive logic like “only top storey has roof exposure”.

**Mitigations (robust 2.5D method)**
- Model each storey as a prism volume between z-levels.
- Compute *ceiling exposure per area*:
  - For storey i ceiling area, subtract the footprint overlap of storey i+1.
  - Remaining area is **Roof/Outside** for that storey.
- Likewise compute *floor exposure per area*:
  - For storey i floor area, subtract overlap with storey i−1.
  - Remaining is **Exposed underside** (e.g., overhang, carport) unless tagged as Ground.

### C) Cantilevers and overhangs (floors exposed to outside air)
**Example**: bay window bump-out; upper floor cantilever; room above driveway.

**What breaks**: floors often assumed Ground (ground floor) or Internal (between storeys).

**Mitigations**
- Floor classification must be computed by overlap with:
  - “ground contact polygon” (default: building footprint, but editable)
  - storey below footprint
- If a floor region has neither ground contact nor storey below, it’s **Outside Air**.

### D) Basements, partial basements, and split-levels
**Examples**
- Half the house has a basement; other half is slab-on-grade.
- Split-level where some rooms’ floor is against earth, others are internal.

**Mitigations**
- Allow multiple “levels” per storey or explicit z offsets per room.
- Ground-contact classification must operate on polygons at the correct z.
- Provide a UI to tag a room as **Basement / Partially below grade** and specify exposed perimeter depth bands (MVP: simplified).

### E) Attached unheated spaces (garages, porches, conservatories)
**Symptom**: wall between heated room and attached garage is misclassified as external, inflating heat loss.

**Mitigations**
- Support “zones” that are not heated: **Unheated Space**.
- Boundary surfaces adjacent to Unheated are not Outside Air; they use:
  - reduced ΔT (based on assumed garage temp), or
  - standard approach: treat as outside with a temperature correction factor.
- Provide a “tag space” workflow: heated / unheated / external.

### F) Party walls / adjacent dwellings (terraces, semi-detached)
**Symptom**: party walls treated as external walls.

**Mitigations**
- Add a boundary type **Adjacent Dwelling (adiabatic)** by default = zero heat loss.
- Make it user-editable per boundary segment.
- Validation should warn if a very large fraction of envelope is “party wall” or “outside” unexpectedly.

### G) Courtyards, lightwells, internal patios
**Symptom**: the model union-of-footprints thinks the courtyard is “inside”, causing external walls facing the courtyard to be missed.

**Mitigations**
- Envelope should be derived from *room solids*, not just the outermost polygon.
- Treat voids (holes) explicitly: courtyard polygons are “outside air” regions.
- If room polygons encircle a void, that boundary is external.

### H) Stairwells, atria, and double-height spaces
**Symptom**: per-floor room volumes become wrong; ceilings counted where there isn’t one.

**Mitigations**
- Allow “room spans storeys” (a multi-storey zone).
- When a room is multi-storey, remove internal floor/ceiling surfaces between those storeys.
- Ventilation model should treat the volume as connected.

### I) Roof shape complexity (dormers, pitched roofs, knee walls)
**Symptom**: roof area is underestimated; “ceiling” treated as flat; attic void ignored.

**Mitigations**
- MVP: assume flat roof/ceiling per exposed ceiling polygon.
- V1: allow a “roof pitch” parameter for a façade/roof region to approximate sloped area.
- V2: roof planes model (even simple: 2–4 planes) or user-defined roof edges.

### J) Windows/doors: height, sill/head, partial glazing
**Symptom**: plan shows window width but without elevation heights the area is wrong.

Mitigations
- Require opening heights for accurate window/door areas.
- If heights are unknown:
  - Use a conservative default (warn loudly)
  - Mark result as “estimate” in report

### K) Internal partitions touching the façade (thermal zoning ambiguity)
**Example**: hallway shares an external wall but is thermally part of “heated envelope”.

**Mitigation**
- Do not infer “heated vs unheated” purely from presence of external walls.
- Provide explicit zone classification per room.

### L) Geometry noise: gaps, overlaps, and non-closed rooms
**Symptom**: flood-fill/outside detection leaks through 1px gaps and reclassifies huge regions.

**Mitigations**
- Run robust polygonization with tolerances.
- Validation overlays for: gaps below threshold, overlaps, self-intersections.
- Keep scribble final: never auto-close; instead present a “fix list” of specific gaps.

### M) Scale errors (silent catastrophic errors)
**Symptom**: everything is 10× too big/small → heat loss nonsense.

**Mitigations**
- Always surface computed areas (m²) and expected ranges.
- Warn if:
  - typical room areas out of range (e.g., < 2 m² or > 200 m²)
  - window-to-wall ratio unrealistic

### N) Mixed boundary conditions on a single surface
**Example**: one wall segment partly faces outside air and partly faces an unheated porch.

**Mitigation**
- Surface subdivision: split boundary segments by intersection with adjacent zone polygons.
- If splitting is too complex initially, mark as UNCERTAIN and require manual split.

### O) Thermal bridges and junction penalties (later)
Not required for MVP, but architecture should allow per-surface adders or linear thermal bridges.

---

## 4.5 Recommended classification strategy (implementation guidance)

To avoid the false-exposure trap, don’t rely on a single “outside vs inside” test. Use a multi-step classifier with confidence scoring.

1) **Build solids (2.5D)**
   - Each storey becomes a prism volume between z[i] and z[i+1].
   - Rooms may be prisms; a “storey footprint” is the union of heated room polygons.

2) **Derive candidate surfaces**
   - Vertical: external boundary segments of the heated footprint, plus boundaries to unheated/adjacent dwelling zones.
   - Horizontal: floor slabs and ceiling slabs per storey.

3) **Classify with overlays + tolerances**
   - Use polygon overlap with tolerances (buffer/epsilon) to avoid pixel slivers.
   - Where classification changes within a surface, split it.

4) **Confidence + warnings**
   - If a surface’s exposure depends on a small difference area/width, label it UNCERTAIN.
   - Expose a UI toggle: “treat uncertain as outside (conservative)” vs “treat as internal (optimistic)” but always report which was used.

This is where the Aligner becomes mission-critical: we can’t do good exposure classification without consistent transforms across storeys.

---

## 5) Heat loss calculation engine (what to implement)

### 5.1 Baseline physics (MVP)
Room heat loss is typically modeled as:

**Transmission**
$$Q_{trans} = \sum_i U_i A_i \Delta T$$

**Ventilation/Infiltration**
A common simplified form for ventilation heat loss is:
$$Q_{vent} \approx 0.33 \cdot n \cdot V \cdot \Delta T$$
where $n$ is air changes per hour (ACH) and $V$ is room volume in m³.

Total per room:
$$Q_{room} = Q_{trans} + Q_{vent}$$

MVP scope:
- Support multiple element types: external walls, windows/doors, floor to ground, ceiling/roof.
- Support per-room internal design temperature and a global/design outdoor temperature.

### 5.2 Methods / standards (V1+)
Established tools often support multiple recognized methods depending on region.
We should architect the engine so calculation “methods” are pluggable:
- `method = simple_uA` (MVP)
- `method = standard_X` (later), where standard inputs differ (thermal bridges, ground models, etc.)

Even if we do not implement full standards immediately, the engine should:
- Keep **inputs explicit and reportable**
- Produce **auditable outputs** (intermediate values, assumptions)

### 5.3 Output requirements
Per room:
- Total W and W/m²
- Breakdown by element type (walls/windows/floor/roof/vent)
- Flags: “data missing”, “assumption used”, “outlier vs similar rooms”

Whole building:
- Sum loads
- Diversity factors (optional later)

---

## 6) Emitter sizing (radiators / UFH)

### 6.1 Radiator sizing (MVP)
Given required room load $Q_{room}$, size an emitter output at design temperatures.
Implementation approach:
- User chooses design flow/return temps (e.g., low-temp heat pump regimes).
- Compute required radiator nominal output with a configurable correction model.
- Initially, output “required W at $\Delta T$” and let user pick a product.

V1+:
- Add manufacturer catalog import (CSV/JSON) and auto-selection.
- Add multi-emitter per room and wall placement.

### 6.2 UFH loops + hydronics (V1/V2)
Tools like LoopCAD focus on:
- Loop layout generation
- Pressure drop, flow, manifold balancing

In this repo, do it in stages:
1) MVP: allow user to specify “UFH in room” and required W/m² target.
2) V1: generate simple serpentine loops inside room polygon.
3) V2: full hydronic calc: pipe sizing, loop length, pressure drop, pump selection.

---

## 7) Pipe and pump sizing (hydronic network)

### 7.1 Minimal viable hydraulic model
To match market expectations (Heat Engineer mentions pipe/pump sizing):
- Define a schematic graph: heat source → main run → branches → emitters → return.
- Compute per-branch flow from emitter loads: $\dot{m} = Q / (c_p \Delta T_{water})$.
- Select pipe diameters from material libraries based on velocity and head loss constraints.
- Compute pump head as max path head loss + margin.

### 7.2 What the UI must support
- A “system schematic” editor (graph-based) OR a simple rule-based auto-schematic.
- Pipe material presets
- Design constraints (max velocity, max pressure drop)

---

## 8) UX / UI changes needed in *this* Electron app

The app already moved toward a section-strip navigation:
- **Floor plan** (author geometry)
- **Elevations** (capture heights for openings)
- **Aligner** (align storeys)
- **3D view** (presentation/validation)

To become a heat-loss design tool, we need one additional section later:
- **Heat loss** (inputs + results)

However, we can keep the current 4 sections and add heat-loss UI as a panel within Floor plan first, to avoid scope creep.

### 8.1 Minimum screens/panels
- Project settings: location/outdoor temp, default internal temps, default ceiling heights
- Construction library editor (assemblies with U-values)
- Room list: name, use, temp, height, ventilation rates
- Element assignment UI:
  - click boundary → set construction type
  - click window/door → set type/U-value and height metadata
- Results:
  - table + per-room drilldown
  - overlay heat map (W/m²)
  - validation warnings panel

### 8.2 Geometry validation UX (must-have)
- “Missing scale” banner
- “Rooms not closed” highlights
- “Openings unanchored” highlights
- Deterministic export artifacts (JSON + PNG overlays)

---

## 9) Integration surfaces (exports/imports)

### 9.1 Imports
- Plan image/PDF
- Optional: DXF/DWG (later)
- Elevation screenshots
- Product catalogs (emitters, pumps) as CSV/JSON

### 9.2 Exports
- PDF report (client-facing)
- JSON report (machine-readable)
- Optional: CSV schedule (room loads, emitter schedules)

### 9.3 Third-party integrations (later)
Heat Engineer advertises third-party integrations; for this repo we should plan:
- A thin plugin interface: `integrations/<name>/export.py`
- Webhook or file-drop based interoperability

---

## 10) Engineering tasks checklist (repo roadmap)

### Phase A — Data model + persistence (must happen first)
- Define `project.json` schema and versioning.
- Save/load from Electron.
- Convert existing scribble exports (walls + opening_cuts) into the project model.

### Phase B — Geometry-to-thermal derivations
- Room polygon authoring/correction (manual + model assist).
- External boundary classification and element extraction.
- Opening area calculation from plan width × elevation height inputs.

### Phase C — Heat loss engine (MVP)
- Implement `simple_uA` method with explicit assumptions.
- Produce deterministic results + intermediate breakdown JSON.
- Add validation warnings and overlays.

### Phase D — Reports
- Generate a clean PDF/HTML report from results.
- Add “white-label” options (logo/title) later.

### Phase E — Emitter sizing (MVP)
- Compute required W per room at selected water regime.
- Export schedules.

### Phase F — Hydronics (V1)
- Define schematic model.
- Pipe sizing + head loss.
- Pump head estimate and selection assistance.

---

## 11) Immediate next step (recommended)

If the goal is to move fast to a believable “heat-loss CAD” demo:
1) Add a **Project Settings** panel: scale, outdoor temp, default ceiling height.
2) Add **Room table** with temp/height/ACH.
3) Derive per-room external wall lengths from existing wall+room geometry.
4) Implement `simple_uA` heat loss and show a results table + overlay.

This will immediately look like “Heat Engineer / HeatCAD class software” even before hydronics.
