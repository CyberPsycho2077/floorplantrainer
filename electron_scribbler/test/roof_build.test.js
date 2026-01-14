import test from 'node:test';
import assert from 'node:assert/strict';

import { buildRoofTrianglesForFloor, ensureFloorRoof, setFloorRidgePolylineMeters } from '../src/roof/roof_build.js';

function triHasNaN(tri) {
  for (const v of tri) {
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return true;
  }
  return false;
}

test('rectangle + centered ridge -> pitched produces triangles', () => {
  const floor = {
    id: 'floor0',
    z0_m: 0,
    story_height_m: 3,
    footprint: [
      [0, 0],
      [6, 0],
      [6, 4],
      [0, 4],
    ],
    walls: [],
    openings: [],
  };
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 4.2; // relative to z0
  setFloorRidgePolylineMeters(floor, [
    [1, 2],
    [5, 2],
  ]);

  const tris = buildRoofTrianglesForFloor(floor);
  assert.ok(tris.length > 0);
  assert.ok(tris.every((t) => !triHasNaN(t)));
  
  // Verify height range
  const ys = tris.flat().map(v => v.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  
  assert.ok(minY >= 3.0 - 1e-4);
  assert.ok(maxY <= 4.2 + 1e-4);
  assert.ok(maxY > 3.0 + 0.1); // definite pitch
});

test('ridge_y <= eave -> falls back to flat', () => {
  const floor = {
    z0_m: 0,
    story_height_m: 3,
    footprint: [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ],
  };
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 3.0; // equal to eave
  setFloorRidgePolylineMeters(floor, [
    [1, 1.5],
    [3, 1.5],
  ]);
  const tris = buildRoofTrianglesForFloor(floor);
  assert.ok(tris.length > 0);
  // flat => all y should equal eave
  const ys = new Set(tris.flat().map((v) => Math.round(v.y * 1000)/1000));
  assert.ok(ys.has(3.0));
  assert.equal(ys.size, 1);
});

test('ridge self-intersection -> handled via envelope (pitched)', () => {
  const floor = {
    z0_m: 0,
    story_height_m: 3,
    footprint: [
      [0, 0],
      [6, 0],
      [6, 4],
      [0, 4],
    ],
  };
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 4.2;
  // hourglass ridge
  setFloorRidgePolylineMeters(floor, [
    [1, 1],
    [5, 3],
    [1, 3],
    [5, 1],
  ]);
  const tris = buildRoofTrianglesForFloor(floor);
  assert.ok(tris.length > 0);
  
  // Should produce pitched roof via envelope
  const ys = tris.flat().map((v) => v.y);
  const maxY = Math.max(...ys);
  assert.ok(maxY > 3.1);
});

test('U-shape footprint concavity -> handled via envelope (pitched)', () => {
  const floor = {
    z0_m: 0,
    story_height_m: 3,
    footprint: [
      [0, 0],
      [6, 0],
      [6, 6],
      [4, 6],
      [4, 2],
      [2, 2],
      [2, 6],
      [0, 6],
    ],
  };
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 4.2;
  setFloorRidgePolylineMeters(floor, [
    [1, 3],
    [5, 3],
  ]);
  const tris = buildRoofTrianglesForFloor(floor);
  assert.ok(tris.length > 0);
  const ys = tris.flat().map((v) => v.y);
  const maxY = Math.max(...ys);
  assert.ok(maxY > 3.1);
});

test('flat roof paint adds flat triangles at eave', () => {
  const floor = {
    z0_m: 0,
    story_height_m: 3,
    footprint: [
      [0, 0],
      [6, 0],
      [6, 4],
      [0, 4],
    ],
  };
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 4.2;
  setFloorRidgePolylineMeters(floor, [
    [1, 2],
    [5, 2],
  ]);
  roof.flat_rects_m = [{ x0: 0.5, y0: 0.5, x1: 2.0, y1: 1.5 }];

  const tris = buildRoofTrianglesForFloor(floor);
  assert.ok(tris.length > 0);
  const eaveY = 3;
  // Check that we have vertices exactly at eave height
  const hasPureFlat = tris.some((t) => t.every((v) => Math.abs(v.y - eaveY) < 1e-4));
  assert.equal(hasPureFlat, true);
});

test('roof outline larger than footprint -> overhangs generated', () => {
  const floor = {
    id: 'f1',
    z0_m: 0,
    story_height_m: 3,
    footprint: [[0,0], [10,0], [10,10], [0,10]], // 10x10 house
    roof: {
      outline: [[-1,-1], [11,-1], [11,11], [-1,11]] // 1 meter overhang all sides
    }
  };
  
  const roof = ensureFloorRoof(floor);
  roof.ridge_y_m = 3 + 2; // 2m rise
  
  setFloorRidgePolylineMeters(floor, [[0, 5], [10, 5]]); 
  
  const mesh = buildRoofTrianglesForFloor(floor);
  
  assert.ok(mesh.length > 0, 'Should generate triangles');
  
  let minX=Infinity, maxX=-Infinity;
  for(const tri of mesh) {
      for(const v of tri) {
          if(v.x < minX) minX = v.x;
          if(v.x > maxX) maxX = v.x;
      }
  }
  
  assert.ok(minX < -0.1, 'MinX should be around -1');
  assert.ok(maxX > 10.1, 'MaxX should be around 11');
});

