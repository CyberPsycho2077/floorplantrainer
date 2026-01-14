// Pure geometry helpers for roof generation (no DOM, no THREE)

export function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

export function isFinite2(p) {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]));
}

export function dist2(a, b) {
  const dx = Number(a[0]) - Number(b[0]);
  const dy = Number(a[1]) - Number(b[1]);
  return dx * dx + dy * dy;
}

export function dist(a, b) {
  return Math.sqrt(dist2(a, b));
}

export function add2(a, b) {
  return [Number(a[0]) + Number(b[0]), Number(a[1]) + Number(b[1])];
}

export function sub2(a, b) {
  return [Number(a[0]) - Number(b[0]), Number(a[1]) - Number(b[1])];
}

export function dot2(a, b) {
  return Number(a[0]) * Number(b[0]) + Number(a[1]) * Number(b[1]);
}

export function cross2(a, b) {
  return Number(a[0]) * Number(b[1]) - Number(a[1]) * Number(b[0]);
}

export function len2(v) {
  return Math.sqrt(dot2(v, v));
}

export function unit2(v, eps = 1e-12) {
  const L = len2(v);
  if (!Number.isFinite(L) || L <= eps) return [0, 0];
  return [Number(v[0]) / L, Number(v[1]) / L];
}

export function perp2(v) {
  return [-Number(v[1]), Number(v[0])];
}

export function triArea2(a, b, c) {
  // Twice signed area
  return cross2(sub2(b, a), sub2(c, a));
}

export function polygonSignedArea2(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = Number(poly[i][0]);
    const yi = Number(poly[i][1]);
    const xj = Number(poly[j][0]);
    const yj = Number(poly[j][1]);
    s += xj * yi - xi * yj;
  }
  return s;
}

export function polygonBBox(poly) {
  if (!Array.isArray(poly) || poly.length < 1) return null;
  let xMin = Infinity,
    yMin = Infinity,
    xMax = -Infinity,
    yMax = -Infinity;
  for (const p of poly) {
    if (!isFinite2(p)) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    xMin = Math.min(xMin, x);
    yMin = Math.min(yMin, y);
    xMax = Math.max(xMax, x);
    yMax = Math.max(yMax, y);
  }
  if (![xMin, yMin, xMax, yMax].every(Number.isFinite)) return null;
  return { xMin, yMin, xMax, yMax, diag: Math.hypot(xMax - xMin, yMax - yMin) };
}

export function removeConsecutiveDuplicates(poly, eps = 1e-4) {
  const out = [];
  if (!Array.isArray(poly)) return out;
  const eps2 = eps * eps;
  for (const p of poly) {
    if (!isFinite2(p)) continue;
    const q = [Number(p[0]), Number(p[1])];
    const last = out.length ? out[out.length - 1] : null;
    if (last && dist2(last, q) <= eps2) continue;
    out.push(q);
  }
  // Drop closing duplicate if present
  if (out.length >= 2 && dist2(out[0], out[out.length - 1]) <= eps2) out.pop();
  return out;
}

export function pointToSegmentDistance(p, a, b) {
  const ap = sub2(p, a);
  const ab = sub2(b, a);
  const ab2 = dot2(ab, ab);
  if (ab2 <= 1e-18) return len2(ap);
  let t = dot2(ap, ab) / ab2;
  t = clamp(t, 0, 1);
  const proj = [Number(a[0]) + ab[0] * t, Number(a[1]) + ab[1] * t];
  return dist(p, proj);
}

export function closestPointOnSegment(p, a, b) {
  const ap = sub2(p, a);
  const ab = sub2(b, a);
  const ab2 = dot2(ab, ab);
  if (ab2 <= 1e-18) return [Number(a[0]), Number(a[1])];
  let t = dot2(ap, ab) / ab2;
  t = clamp(t, 0, 1);
  return [Number(a[0]) + ab[0] * t, Number(a[1]) + ab[1] * t];
}

function _onSegment(a, b, p, eps = 1e-9) {
  const minX = Math.min(a[0], b[0]) - eps;
  const maxX = Math.max(a[0], b[0]) + eps;
  const minY = Math.min(a[1], b[1]) - eps;
  const maxY = Math.max(a[1], b[1]) + eps;
  return p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY;
}

export function segmentsProperlyIntersect(a, b, c, d, eps = 1e-9) {
  // Returns true for a proper intersection (not just touching at shared endpoints)
  const ab = sub2(b, a);
  const ac = sub2(c, a);
  const ad = sub2(d, a);
  const cd = sub2(d, c);
  const ca = sub2(a, c);
  const cb = sub2(b, c);

  const o1 = cross2(ab, ac);
  const o2 = cross2(ab, ad);
  const o3 = cross2(cd, ca);
  const o4 = cross2(cd, cb);

  const s1 = Math.sign(o1);
  const s2 = Math.sign(o2);
  const s3 = Math.sign(o3);
  const s4 = Math.sign(o4);

  // General case
  if (s1 !== 0 && s2 !== 0 && s3 !== 0 && s4 !== 0) {
    if (s1 !== s2 && s3 !== s4) return true;
    return false;
  }

  // Collinear / touching cases
  const epsO = eps;
  if (Math.abs(o1) <= epsO && _onSegment(a, b, c, epsO)) return true;
  if (Math.abs(o2) <= epsO && _onSegment(a, b, d, epsO)) return true;
  if (Math.abs(o3) <= epsO && _onSegment(c, d, a, epsO)) return true;
  if (Math.abs(o4) <= epsO && _onSegment(c, d, b, epsO)) return true;
  return false;
}

export function pointOnSegmentDistance(p, a, b) {
  return pointToSegmentDistance(p, a, b);
}

export function pointInPolygonOrOnEdge(p, poly, edgeTol = 1e-6) {
  // Ray casting with explicit on-edge test.
  const x = Number(p[0]);
  const y = Number(p[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(poly) || poly.length < 3) return false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (!isFinite2(a) || !isFinite2(b)) continue;
    const d = pointToSegmentDistance([x, y], a, b);
    if (d <= edgeTol) return true;
  }

  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = Number(poly[i][0]);
    const yi = Number(poly[i][1]);
    const xj = Number(poly[j][0]);
    const yj = Number(poly[j][1]);
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polylineLength(poly) {
  if (!Array.isArray(poly) || poly.length < 2) return 0;
  let L = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    if (!isFinite2(a) || !isFinite2(b)) continue;
    L += dist(a, b);
  }
  return L;
}

export function polylineSelfIntersects(poly, eps = 1e-9) {
  if (!Array.isArray(poly) || poly.length < 4) return false;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    if (!isFinite2(a) || !isFinite2(b)) continue;
    for (let j = i + 2; j < poly.length - 1; j++) {
      // Adjacent segments share a point; skip.
      if (j === i + 1) continue;
      const c = poly[j];
      const d = poly[j + 1];
      if (!isFinite2(c) || !isFinite2(d)) continue;
      // Skip if they share an endpoint
      if (dist2(a, c) <= eps * eps || dist2(a, d) <= eps * eps || dist2(b, c) <= eps * eps || dist2(b, d) <= eps * eps) continue;
      if (segmentsProperlyIntersect(a, b, c, d, eps)) return true;
    }
  }
  return false;
}

export function segmentIntersectsPolygonBoundary(segA, segB, poly, allowTouch = true, eps = 1e-9) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  const a = segA;
  const b = segB;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const c = poly[j];
    const d = poly[i];
    if (!isFinite2(c) || !isFinite2(d)) continue;
    // If they share endpoints, allow.
    const share =
      dist2(a, c) <= eps * eps ||
      dist2(a, d) <= eps * eps ||
      dist2(b, c) <= eps * eps ||
      dist2(b, d) <= eps * eps;

    if (segmentsProperlyIntersect(a, b, c, d, eps)) {
      if (allowTouch && share) continue;
      return true;
    }
  }
  return false;
}

export function distanceToPolygonBoundary(p, poly) {
  if (!Array.isArray(poly) || poly.length < 2) return Infinity;
  let dMin = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (!isFinite2(a) || !isFinite2(b)) continue;
    dMin = Math.min(dMin, pointToSegmentDistance(p, a, b));
  }
  return dMin;
}

export function reflexVertices(polyCCW) {
  // Expects CCW polygon.
  const out = [];
  if (!Array.isArray(polyCCW) || polyCCW.length < 4) return out;
  const n = polyCCW.length;
  for (let i = 0; i < n; i++) {
    const p0 = polyCCW[(i - 1 + n) % n];
    const p1 = polyCCW[i];
    const p2 = polyCCW[(i + 1) % n];
    if (!isFinite2(p0) || !isFinite2(p1) || !isFinite2(p2)) continue;
    const v1 = sub2(p1, p0);
    const v2 = sub2(p2, p1);
    const z = cross2(v1, v2);
    if (z < 0) out.push({ idx: i, p: p1 });
  }
  return out;
}

export function closestPointOnPolyline(p, poly) {
  if (!Array.isArray(poly) || poly.length < 2) return null;
  let best = null;
  let bestD2 = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    if (!isFinite2(a) || !isFinite2(b)) continue;
    const q = closestPointOnSegment(p, a, b);
    const d2 = dist2(p, q);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = { pt: q, segIndex: i, t2: d2 };
    }
  }
  return best;
}
