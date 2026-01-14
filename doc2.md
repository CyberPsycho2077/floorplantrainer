# Project Design Document: Scribble-Guided Floorplan Reconstruction Engine

**Version:** 1.0
**Target Architecture:** Local Python Pipeline
**Core Philosophy:** "User defines Topology; AI defines Geometry."

---

## 1. Executive Summary

Current "AI-first" floorplan generators often fail at topology—producing walls that don't connect, gaps in corners, or "wobbly" lines.

This project implements a **Hybrid Reconstruction Engine**. Instead of relying on AI to guess the structure, we use a human-provided **Scribble** as the deterministic "skeleton." We then use your three existing local ML models (Walls, Openings, Rooms) as "sensors" to flesh out that skeleton with precise dimensions, locations, and labels.

**The Goal:** A perfect, editable vector representation (JSON/DXF/SVG) where walls are straight, thickness is consistent, and rooms are watertight.

---

## 2. System Architecture

The pipeline operates in **Five Distinct Stages**.

### Inputs
1.  **Source Image:** The raw floorplan scan.
2.  **User Scribble:** A rough polyline or set of strokes indicating where walls are.
3.  **ML Outputs (Local):**
    *   *CubiCasa Mask:* Binary image (White = Wall, Black = Empty).
    *   *YOLO Openings:* Bounding boxes for Doors/Windows.
    *   *YOLO OBB Rooms:* Rotated bounding boxes for Room Labels.

### The Pipeline Flow

#### Stage 1: The Skeleton (Vector Normalization)
*   **Input:** Raw User Scribble.
*   **Process:**
    1.  **Simplification:** Apply Ramer-Douglas-Peucker (RDP) algorithm to remove hand-jitter.
    2.  **Orthogonalization:** Snap lines to nearest $0^\circ$ or $90^\circ$ (Manhattan constraint). If a line deviates significantly (e.g., $>15^\circ$), preserve the angle (Angled Mode).
    3.  **Topology Building:** Convert lines into a graph (Nodes = Corners, Edges = Walls). Merge nearby endpoints to close loops.
*   **Output:** A 1-pixel wide, mathematically perfect `Graph_Skeleton`.

#### Stage 2: The Flesh (Drift & Thickness)
*   **Input:** `Graph_Skeleton` + *CubiCasa Wall Mask*.
*   **Process:**
    1.  **Drift Correction (ICP):** If the user scribbled slightly off-center, mathematically slide the Skeleton to align with the white pixels of the Wall Mask.
    2.  **Normal Sampling:** Cast rays perpendicular to every wall segment. Measure the distance to the edge of the white pixels in the mask.
    3.  **Statistical Thickness:** Calculate the median width of all samples.
*   **Output:** Global `Wall_Thickness` (px) and corrected `Graph_Centerlines`.

#### Stage 3: The Geometry (Polygon Construction)
*   **Input:** `Graph_Centerlines` + `Wall_Thickness`.
*   **Process:**
    1.  **Buffering:** Apply a geometric buffer (offset) of `Thickness / 2` to the graph.
    2.  **Union:** Merge overlapping segments to remove self-intersections.
*   **Output:** A clean `Wall_MultiPolygon` (The solid shape of the walls).

#### Stage 4: The Cutouts (Openings Integration)
*   **Input:** `Wall_MultiPolygon` + *YOLO Openings*.
*   **Process:**
    1.  **Projection:** For every Door/Window box, find the nearest Wall Centerline.
    2.  **Snap:** Move the opening to sit exactly on the wall line.
    3.  **Boolean Difference:** Create a rectangle for the opening and *subtract* it from the `Wall_MultiPolygon`.
*   **Output:** Final Geometry with holes cut for doors.

#### Stage 5: Semantic Labeling (Room Identification)
*   **Input:** *YOLO OBB Rooms* + Closed Loops from `Graph_Centerlines`.
*   **Process:**
    1.  **Cycle Basis:** Identify the "holes" inside the wall graph (these are the rooms).
    2.  **Point-in-Polygon:** Check which YOLO OBB centroid falls inside which graph loop.
    3.  **Assignment:** Assign the label (e.g., "Kitchen") to that geometric region.
*   **Output:** Labeled Room Polygons.

---

## 3. Data Dictionary (The Contract)

To ensure this is modular, we define the **Canonical JSON Output**. All stages eventually write to this format.

```json
{
  "meta": {
    "pixels_per_meter": 50,
    "wall_thickness_px": 14.5
  },
  "walls": [
    {
      "id": "w1",
      "start": [100, 100], 
      "end": [500, 100],
      "thickness": 14.5
    }
  ],
  "openings": [
    {
      "id": "d1",
      "type": "door",
      "parent_wall_id": "w1",
      "t_position": 0.5, 
      "width_px": 80
    }
  ],
  "rooms": [
    {
      "id": "r1",
      "label": "Living Room",
      "boundary_loops": ["w1", "w2", "w3", "w4"],
      "area_px": 45000
    }
  ]
}
```

---

## 4. Implementation Checklist

This is your step-by-step guide to building this engine.

### Phase 0: Environment Setup
- [ ] Create a new Python module `floorplan_engine`.
- [ ] Install Core Dependencies:
  ```bash
  pip install numpy opencv-python shapely networkx scipy scikit-image
  ```

### Phase 1: The Data Ingestor
- [ ] Create `ingest.py`.
- [ ] **Task:** Write a function that accepts paths to your 3 model outputs (Mask, Openings JSON, Rooms JSON) and the Scribble (list of XY points).
- [ ] **Task:** Normalize coordinates (ensure all model outputs are in the same coordinate space as the scribble).

### Phase 2: The Skeleton Processor (Math Heavy)
- [ ] Create `skeleton.py`.
- [ ] **Task:** Implement `simplify_scribble(points, epsilon=2.0)` using Ramer-Douglas-Peucker.
- [ ] **Task:** Implement `snap_to_manhattan(lines)`:
  - Calculate slope of each line.
  - If slope is close to 0, force Y1=Y2.
  - If slope is close to inf, force X1=X2.
- [ ] **Task:** Implement `build_graph(lines)` using `networkx`:
  - Find endpoints closer than $N$ pixels and merge them into a single Node (Closing the loop).

### Phase 3: The Thickness Calculator
- [ ] Create `thickness.py`.
- [ ] **Task:** Implement `sample_mask_width(graph, mask_image)`:
  - Iterate along graph edges.
  - At every 10th pixel, calculate the normal vector.
  - Walk along the normal on the `mask_image` until pixel value changes from White to Black.
  - Store distances.
- [ ] **Task:** Return `median(distances)` as the global wall thickness.

### Phase 4: Geometry Builder
- [ ] Create `builder.py`.
- [ ] **Task:** Use `shapely`:
  ```python
  line = LineString([(x1,y1), (x2,y2)])
  wall_poly = line.buffer(thickness / 2, cap_style=2, join_style=2)
  ```
- [ ] **Task:** `unary_union(list_of_wall_polys)` to merge them into one shape.

### Phase 5: Opening & Room Integration
- [ ] Update `builder.py`.
- [ ] **Task:** Iterate through YOLO Opening boxes.
  - `nearest_points(box_center, graph_line)` to find snap location.
  - Create a temporary rectangle at snap location.
  - `wall_poly.difference(opening_rect)` to cut the hole.
- [ ] **Task:** Room Logic.
  - `shapely.ops.polygonize(graph_edges)` to get room polygons.
  - Check `room_poly.contains(obb_center)` to assign labels from the YOLO OBB model.

### Phase 6: Export
- [ ] Create `exporter.py`.
- [ ] **Task:** Write the Canonical JSON.
- [ ] **Task:** (Optional) Use `svgwrite` library to generate a visual SVG for debugging/validation.

### Phase 7: The Master Runner
- [ ] Create `main.py`.
- [ ] **Task:** Chain functions: `Ingest -> Skeleton -> Thickness -> Builder -> Export`.

---

## 5. Why this works
You are no longer fighting the "Black Box" nature of AI.
1.  **Topology:** Guaranteed by the **User Scribble**. (Walls will always connect).
2.  **Accuracy:** Guaranteed by **CubiCasa** (Wall thickness is real, not guessed).
3.  **Completeness:** Guaranteed by **YOLO** (Doors and Rooms are detected automatically).

This creates a system where the AI *assists* the drawing process rather than *dominating* it.