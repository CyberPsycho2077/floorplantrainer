# three_house_demo

A tiny synthetic 3D house project (no image needed).

- Units are meters.
- Walls are centerlines with thickness.
- Openings are cut spans along wall centerlines.

In the Electron app:
1. Click **Open 3D JSON** and select either:
	- `examples/three_house_demo/house.json` (legacy simple format)
	- `examples/three_house_demo/project_v1_advanced.json` (advanced Project v1: 2 floors + L footprint + roof lines)
	- `examples/three_house_demo/project_v1.json` (full project format)
	- `examples/three_house_demo/project_v1_two_story.json` (2-story + pitched roof data)
- `examples/three_house_demo/project_v1_complicated_mixed_roofs.json` (Project v1 example with multiple roof specs (hip + gable + flat) to exercise mixed-roof rendering.)
2. Go to **3D view**.
3. Click **Export 3D (.glb)**.
