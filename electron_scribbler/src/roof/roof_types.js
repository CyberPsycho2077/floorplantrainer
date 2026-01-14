import { clamp, polygonBBox } from './roof_geom.js';

export const ROOF_CONST = {
  EPS_POINT_M: 1e-4,
  MIN_FOOTPRINT_AREA_M2: 1e-3,
  MIN_RIDGE_LEN_M: 0.3,
  RIDGE_OUTSIDE_ALLOW_M: 0.05,
  MIN_VALLEY_LEN_M: 0.3,
  EDGE_TOL_M: 1e-6,
};

export function computeDefaultSnapEpsilonMeters(footprint) {
  const b = polygonBBox(footprint);
  const diag = Number(b?.diag ?? 0);
  const eps = 0.01 * (Number.isFinite(diag) ? diag : 0);
  return clamp(eps, 0.02, 0.08);
}
