import test from 'node:test';
import assert from 'node:assert/strict';

import {
  pointInPolygonOrOnEdge,
  polylineSelfIntersects,
  removeConsecutiveDuplicates,
  polygonSignedArea2,
  reflexVertices,
} from '../src/roof/roof_geom.js';

test('pointInPolygonOrOnEdge works for rectangle', () => {
  const rect = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  assert.equal(pointInPolygonOrOnEdge([2, 2], rect), true);
  assert.equal(pointInPolygonOrOnEdge([0, 1], rect), true); // on edge
  assert.equal(pointInPolygonOrOnEdge([-1, 1], rect), false);
});

test('removeConsecutiveDuplicates removes close points', () => {
  const pts = [
    [0, 0],
    [0, 0.00000001],
    [1, 0],
    [1, 0],
    [2, 0],
  ];
  const out = removeConsecutiveDuplicates(pts, 1e-4);
  assert.deepEqual(out, [
    [0, 0],
    [1, 0],
    [2, 0],
  ]);
});

test('polylineSelfIntersects detects intersection', () => {
  const poly = [
    [0, 0],
    [2, 2],
    [0, 2],
    [2, 0],
  ];
  assert.equal(polylineSelfIntersects(poly), true);
});

test('reflexVertices detects concavity for L-shape', () => {
  const L = [
    [0, 0],
    [3, 0],
    [3, 1],
    [1, 1],
    [1, 3],
    [0, 3],
  ];
  const area2 = polygonSignedArea2(L);
  assert.ok(area2 > 0); // CCW
  const reflex = reflexVertices(L);
  assert.ok(reflex.length >= 1);
});
