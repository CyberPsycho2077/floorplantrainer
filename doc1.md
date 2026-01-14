To achieve a "perfect" vector output where the scribble acts as a **deterministic guide**, we need to invert the typical ML pipeline. Instead of letting the ML dictate the geometry and using scribbles to fix it, we **let the scribble dictate the geometry** and use the ML only to "inflate" and "annotate" that geometry.

Here is the research-backed, multi-stage pipeline designed to treat the scribble as the "Bone" and the ML as the "Flesh."

### The Core Concept: "Skeleton-Based Reconstruction"

In this approach, the **Scribble is the Ground Truth for Topology.**
*   **The Scribble** defines *where* the walls are and *how* they connect.
*   **The ML (CubiCasa)** defines *how thick* the walls are.
*   **The ML (YOLO)** defines *where* the holes (doors) are cut.

---

### Stage 1: The "Smart Skeleton" (Processing the Scribble)
*Goal: Turn a shaky hand-drawn line into a mathematically perfect graph.*

Your user draws a rough line over the walls. We don't use this raw line; we refine it.

1.  **Polyline Simplification:** Apply the **Ramer-Douglas-Peucker (RDP)** algorithm to the raw scribble. This reduces a shaky hand-stroke of 500 points down to 5 critical points (corners and ends).
2.  **Orthogonalization (The "Manhattan" Snap):**
    *   Calculate the dominant angle of the simplified lines.
    *   Force every segment to be either parallel ($0^\circ$) or perpendicular ($90^\circ$) to that dominant angle (unless the user explicitly toggles "Angled Mode").
    *   *Result:* You now have a perfectly straight, 1-pixel wide wireframe of the house.
3.  **Graph Alignment (Drift Correction):**
    *   Overlay this wireframe on the CubiCasa Wall Mask.
    *   Use **Iterative Closest Point (ICP)** (restricted to translation only) to slide the wireframe slightly so it sits centrally on the white pixels of the mask.
    *   *Why?* The user might have scribbled 5 pixels to the left. This centers it "perfectly."

### Stage 2: The "Flesh" (Calculating Perfect Wall Thickness)
*Goal: Determine exactly how wide to expand the lines.*

1.  **Normal Sampling:**
    *   Walk along your clean wireframe. Every 10 pixels, cast a ray perpendicular to the wireframe (left and right).
    *   Measure the distance until the ray hits the black pixels of the CubiCasa mask.
2.  **Histogram Analysis:**
    *   Collect all thickness measurements. You will see a spike in the histogram (e.g., at 12px and maybe 20px for load-bearing walls).
    *   **Deterministic Logic:** Take the *median* of these values to find the global wall thickness $T$.
    *   *Advanced:* If you detect two distinct peaks, assign $T_{thin}$ to internal partitions and $T_{thick}$ to the outer boundary cycle.

### Stage 3: The "Offset" (Vector Construction)
*Goal: Create the double-line wall geometry.*

1.  **The Buffer Operation:**
    *   Use a geometry library (like `Shapely` in Python or `Clipper` in C++) to perform a **Buffer** operation on your wireframe graph.
    *   Buffer distance = $T / 2$.
    *   *Join Style:* Set to `Mitre` (sharp corners) or `Square`.
2.  **Union:**
    *   Merge all buffered segments into a single "MultiPolygon."
    *   *Result:* You now have a solid, thick wall shape with zero self-intersections and perfect corners.

### Stage 4: Opening Injection (The "Cookie Cutter")
*Goal: Snap doors/windows into the solid walls.*

1.  **Projection:**
    *   Take the center point of every YOLO Door detection.
    *   Snap it to the nearest segment of your **Wireframe** (from Stage 1).
2.  **Sizing:**
    *   Read the width of the YOLO box. Let's say it's $W$.
3.  **The Cut:**
    *   Create a rectangle at that snapped point with width $W$ and height $T + \epsilon$ (slightly thicker than the wall).
    *   Perform a **Boolean Difference** (Subtraction) on the Wall Polygon.
    *   *Result:* Clean rectangular cuts in the walls exactly where the doors are.

### Stage 5: Room & Boundary Identification
*Goal: Labeling and Export.*

1.  **Cycle Finding:**
    *   The "holes" inside your Wall Polygon are the **Rooms**.
    *   Extract these inner polygons.
    *   Check overlap with the "Room Segmentation" ML model to assign labels (e.g., "Kitchen").
2.  **External Footprint:**
    *   The outermost boundary of your Wall Polygon is the **Building Footprint**.
    *   Any opening cuts on this specific boundary are classified as "External Windows/Doors."

---

### Summary of the "Deterministic" Flow

1.  **User Scribble** $\rightarrow$ RDP Simplification $\rightarrow$ Snap to 90° $\rightarrow$ **Master Graph**.
2.  **Master Graph** + **Wall Mask** $\rightarrow$ Compute Thickness $T$.
3.  **Master Graph** + Buffer($T/2$) $\rightarrow$ **Solid Walls**.
4.  **Solid Walls** - (**Door Boxes** snapped to Master Graph) $\rightarrow$ **Final Floor Plan**.

### Why This is "Perfect"
*   **Crispness:** Walls are not jagged bitmaps; they are mathematically generated parallel lines.
*   **Control:** If the ML misses a wall but you scribbled it, the wall **will** exist (because the Scribble is the master).
*   **Consistency:** All walls will have uniform thickness (or constrained thickness sets), avoiding the "wobbly sausage" look of raw segmentation masks.

### Recommended Stack for this Pipeline
*   **Graph Logic:** `NetworkX` (Python)
*   **Vector/Geometry Math:** `Shapely` (Python) or `ClipperLib` (C#)
*   **Image Processing:** `OpenCV` (for sampling mask thickness)