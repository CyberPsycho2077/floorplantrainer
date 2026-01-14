# Adaptive Envelope Roof System

**Status:** Implemented (replaces strict Tent-Pole geometry).

## Overview
This implementation solves the "clipping / self-intersection" problems of strict geometric stitching by treating the roof as a **continuous heightfield envelope**.

## Methodology
1. **Define Roof Planes:**
   - For every footprint edge, we define a corresponding infinite plane that connects the edge (at eave height) to its assigned ridge segment (at ridge height).
   - This matches the "Tent-Pole" input logic but relaxes the geometric strictness.

2. **Compute Envelope:**
   - The height of the roof at any point $(x,y)$ inside the footprint is defined as:
     $$H(x,y) = \min( \text{Plane}_1(x,y), \text{Plane}_2(x,y), ... \text{Plane}_N(x,y) )$$
   - This effectively creates a "volumetric intersection" of all roof wedges.
   - It guarantees:
     - No self-intersections (single height value).
     - Natural handling of hips, valleys, and complex ridges (the lowest surface wins).
     - No "clipping under" artifacts.

3. **Adaptive Meshing:**
   - Instead of complex polygon boolean operations, we generate the mesh by adaptively sub-dividing the footprint triangulation.
   - We start with a base triangulation of the footprint.
   - We verify the linearity of the heightfield on every triangle.
   - If a triangle bridges a sharp geometric feature (like a valley seam), it is subdivided recursively until the mesh approximates the envelope to within a small tolerance (e.g. 2cm).

## Advantages
- **Robust:** Works for any valid footprint and any ridge polyline (even self-intersecting ones).
- **Deterministic:** Same inputs always produce the same adaptive grid.
- **Visual Quality:** Produces smooth transitions and crisp ridges without "gaps" or "holes".

## Files
- `electron_scribbler/src/roof/roof_build.js`: Core implementation.
- `electron_scribbler/test/roof_build.test.js`: Unit tests verifying pitch, fallback, and envelope behavior.

## Feature Addendum: Independent Roof Outline (Overhangs)
Responding to user request ("Draw shape from all 4 sides"), the system now supports an optional `roof.outline` polygon.
- **Default:** Uses wall footprint (flush eaves).
- **Custom:** If `roof.outline` is provided, the roof envelope is generated over this polygon instead.
- **Result:** Allows arbitrary overhangs and independent roof shapes while retaining the "Ridge Defines Peak" logic.

