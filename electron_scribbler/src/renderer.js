let THREE = null;
let OrbitControls = null;
let GLTFExporter = null;
let _threeImportPromise = null;

import { buildRoofMeshesForFloor, ensureFloorRoof, getFloorRidgePolylineMeters, setFloorRidgePolylineMeters } from './roof/roof_build.js';

async function _ensureThreeModules() {
  if (THREE && OrbitControls && GLTFExporter) return;
  if (_threeImportPromise) return _threeImportPromise;
  _threeImportPromise = (async () => {
    // Do not let a 3D import failure break the whole UI.
    // If this fails, we surface the error in the status bar.
    const mThree = await import('three');
    const mControls = await import('three/addons/controls/OrbitControls.js');
    const mExporter = await import('three/addons/exporters/GLTFExporter.js');
    THREE = mThree;
    OrbitControls = mControls.OrbitControls;
    GLTFExporter = mExporter.GLTFExporter;
  })().catch((e) => {
    _threeImportPromise = null;
    throw e;
  });
  return _threeImportPromise;
}

const btnOpen = document.getElementById('btnOpen');
const btnOpen3DJson = document.getElementById('btnOpen3DJson');
const btnSaveProject = document.getElementById('btnSaveProject');
const btnLoadRun = document.getElementById('btnLoadRun');
const btnClear = document.getElementById('btnClear');
const btnSave = document.getElementById('btnSave');
const btnSaveOpenings = document.getElementById('btnSaveOpenings');
const btnExport3D = document.getElementById('btnExport3D');
const floorSelect = document.getElementById('floorSelect');
const chkShowAllFloors = document.getElementById('chkShowAllFloors');
const floorNameEl = document.getElementById('floorName');
const btnApplyFloorName = document.getElementById('btnApplyFloorName');
const aiValidatorControl = document.getElementById('aiValidatorControl');
const chkAiValidator = document.getElementById('chkAiValidator');
const brush = document.getElementById('brush');
const brushVal = document.getElementById('brushVal');
const mode = document.getElementById('mode');
const sectionStrip = document.getElementById('sectionStrip');
const toolStrip = document.getElementById('toolStrip');
const workspaceEl = document.getElementById('workspace');
const leftPanel = document.getElementById('leftPanel');
const rightPanel = document.getElementById('rightPanel');
const brushControl = document.getElementById('brushControl');
const maskActions = document.getElementById('maskActions');
const propsHintFloorplan = document.getElementById('propsHintFloorplan');
const propsHintElevations = document.getElementById('propsHintElevations');
const propsHintAligner = document.getElementById('propsHintAligner');
const propsHint3d = document.getElementById('propsHint3d');
const hintText = document.getElementById('hintText');
const statusText = document.getElementById('statusText');
const sizeText = document.getElementById('sizeText');
const emptyState = document.getElementById('emptyState');
const canvasWrap = document.getElementById('canvasWrap');
const threeWrap = document.getElementById('threeWrap');
const viewportEl = document.querySelector('.viewport');

const viewCanvas = document.getElementById('viewCanvas');
const maskCanvas = document.getElementById('maskCanvas');
const cursorCanvas = document.getElementById('cursorCanvas');

const viewCtx = viewCanvas.getContext('2d');
const maskCtx = maskCanvas.getContext('2d');
const cursorCtx = cursorCanvas.getContext('2d');

// Surface fatal JS errors so the app never becomes "dead" silently.
window.addEventListener('error', (evt) => {
  try {
    const msg = evt?.message ? String(evt.message) : 'Script error';
    setStatus('JS error: ' + msg);
  } catch {}
});
window.addEventListener('unhandledrejection', (evt) => {
  try {
    const msg = evt?.reason ? String(evt.reason) : 'Unhandled rejection';
    setStatus('JS error: ' + msg);
  } catch {}
});

// Prove the renderer is alive (and show it in the terminal via main.js).
try {
  if (window.api && typeof window.api.rendererReady === 'function') {
    window.api.rendererReady({ ts: Date.now(), href: location.href });
  }
} catch {}

// Openings hint mask: separate raster layer (transparent background, white strokes).
// We render a colored preview onto maskCanvas when in 'openings' mode.
const openingsHintCanvas = document.createElement('canvas');
const openingsHintCtx = openingsHintCanvas.getContext('2d', { willReadFrequently: true });

let imagePath = null;
let img = new Image();
let drawing = false;
let lastPt = null;
let currentCursorPt = null;
let cursorVisible = false;

let openingsDrawing = false;
let openingsLastPt = null;
let openingsErase = false; // right-click erases

// Run overlay + editable openings state
let runArtifacts = null;
let wallSegmentsForEdit = []; // [{a:{x,y}, b:{x,y}}]
let openingsEditable = []; // [{id, cls, name, conf, center, u, n, length, thickness, segIndex}]
let selectedOpeningId = null;
let editDrag = null; // {kind:'move'|'endA'|'endB', id, startPt, startCenter, startLength}

const OPENINGS_BOX_STROKE_PX = 3;
const HANDLE_R = 8;

let showAiValidatorOverlay = false;
let aiValidatorOverlayImg = null;
let aiValidatorOverlayCanvas = null;
let aiValidatorOverlayReady = false;
let aiValidatorOverlayUrl = null;
let aiValidatorOverlayOpacity = 0.55;

let _aiRunInFlight = false;

function _hasAiValidatorData() {
  // Currently the only "AI validator" artifacts we can render in plan are the run outputs.
  // Keep this permissive: if any runArtifacts exist, allow toggling the overlay.
  if (!runArtifacts) return false;
  const hasWalls = Boolean(runArtifacts?.walls?.features?.length) || Boolean(runArtifacts?.centerlines?.features?.length);
  const hasOpenings = Boolean(runArtifacts?.openings?.detections?.length);
  const hasReport = Boolean(runArtifacts?.report);
  return hasWalls || hasOpenings || hasReport;
}

function _setAiOverlayFromRunPaths(paths) {
  aiValidatorOverlayImg = null;
  aiValidatorOverlayCanvas = null;
  aiValidatorOverlayReady = false;
  aiValidatorOverlayUrl = null;

  // Prefer a pure walls mask so it reads clearly as a "layer" over the original.
  const preferred =
    (typeof paths?.finalWallsMaskPng === 'string' && paths.finalWallsMaskPng) ||
    (typeof paths?.overlayPng === 'string' && paths.overlayPng) ||
    null;
  if (!preferred) return;
  if (!window.api || typeof window.api.toFileUrl !== 'function') return;

  const url = window.api.toFileUrl(preferred);
  aiValidatorOverlayUrl = url;
  const im = new Image();
  aiValidatorOverlayImg = im;

  im.onload = () => {
    // If this is a mask image, convert it into a tinted transparent overlay.
    const isMask = preferred === paths?.finalWallsMaskPng;
    if (isMask) {
      try {
        const w = im.naturalWidth || viewCanvas.width;
        const h = im.naturalHeight || viewCanvas.height;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(im, 0, 0);
        const id = ctx.getImageData(0, 0, w, h);
        const d = id.data;

        // Tint visible pixels cyan-ish; treat dark background as transparent.
        // This avoids the common "black rectangle" issue with masks.
        const r = 0;
        const g = 180;
        const b = 255;
        for (let i = 0; i < d.length; i += 4) {
          const v = d[i];
          if (v <= 20) {
            d[i + 3] = 0;
          } else {
            d[i] = r;
            d[i + 1] = g;
            d[i + 2] = b;
            d[i + 3] = Math.min(255, Math.max(0, v));
          }
        }
        ctx.putImageData(id, 0, 0);
        aiValidatorOverlayCanvas = c;
      } catch (e) {
        console.warn('AI overlay mask tint failed', e);
        aiValidatorOverlayCanvas = null;
      }
    }

    aiValidatorOverlayReady = true;
    drawStabilizedCursor(currentCursorPt);
    if (!currentCursorPt) drawStabilizedCursor(null);
  };
  im.onerror = () => {
    aiValidatorOverlayReady = false;
  };
  im.src = url;
}

function _syncAiValidatorUiVisibility() {
  const canShow = _hasAiValidatorData();
  if (aiValidatorControl) _setHidden(aiValidatorControl, !canShow);
  if (!canShow) {
    showAiValidatorOverlay = false;
    if (chkAiValidator) chkAiValidator.checked = false;
  } else {
    if (chkAiValidator) chkAiValidator.checked = showAiValidatorOverlay;
  }
}

async function _loadRunOutputsFromDialog() {
  if (!imagePath) {
    setStatus('Load run: open an image first');
    return false;
  }
  if (!window.api || typeof window.api.openRun !== 'function') {
    setStatus('Load run failed: window.api missing');
    console.error('window.api missing', window.api);
    return false;
  }

  setStatus('Loading run...');
  const res = await window.api.openRun();
  if (!res) {
    setStatus('Load run canceled');
    return false;
  }

  runArtifacts = res;
  wallSegmentsForEdit = _geojsonToSegments(res.centerlines || res.walls);

  const thicknessPx =
    (res.report && typeof res.report.thickness_px === 'number' ? res.report.thickness_px : null) ?? 22;
  openingsEditable = _buildOpeningsEditable(res.openings, thicknessPx);
  selectedOpeningId = openingsEditable.length ? openingsEditable[0].id : null;
  btnSaveOpenings.disabled = openingsEditable.length === 0;

  if (view3dActive) {
    btnExport3D.disabled = false;
    _setThreeModelFromCurrentData();
  }

  setModeStatus(`loaded ${openingsEditable.length} openings`);
  _syncAiValidatorUiVisibility();
  drawStabilizedCursor(currentCursorPt);
  if (!currentCursorPt) drawStabilizedCursor(null);
  return true;
}

// Walls (nodes) tool state
let wallCurrentNode = null;
let wallStart = null;
let wallPreviewEnd = null;
let wallNodes = [];
let wallSegments = [];
let wallOpenings = []; // openings marked during wall tracing: [{a:{x,y}, b:{x,y}, w:number}]
let wallOpeningStart = null; // {x,y,w}
const WALL_SNAP_PX = 14;
let wallLockAxis = null; // 'h' | 'v' | null (hard-locked per drag)
let wallTracing = false; // click-to-trace mode (no holding)
let wallPointerId = null;
let qHeld = false;
let altHeld = false;
let tHeld = false;
// Edge-lock side for T-mode.
// Defined relative to the current segment direction (wallStart -> wallPreviewEnd):
//   -1 => RIGHT side, +1 => LEFT side, 0 => CENTERED
let wallEdgeLockSide = 0;

// Whether the current wallStart should be drawn/stamped as a node.
// Opening cuts create a non-node split point (thin slice indicator only).
let wallStartIsNode = true;

const WALL_OPENING_COLOR = 'rgba(0, 120, 255, 0.95)';

// Floor aligner demo (synthetic rectangles). Goal: transparent stacking and
// "drag a corner to a side" snapping (translation-only) to align floors.
let floorAlignerActive = false;
let floorAlignerLayout = 'split'; // 'split' | '3d'
let _prevMaskOpacity = null;
let _prevCursorOpacity = null;
let _prevMaskCursor = null;

let elevationsViewActive = false;
let _prevElevMaskOpacity = null;
let _prevElevCursorOpacity = null;
let _prevElevMaskCursor = null;

let view3dActive = false;
let _prev3DMaskOpacity = null;
let _prev3DCursorOpacity = null;
let _prev3DMaskCursor = null;

let _three = null;

let project3d = null; // {sourcePath, story_height_m, walls:[{a:{x,y},b:{x,y},t_m}], openings:[{a,b,t_m}]}

let projectFloorsSorted = []; // [{id,name,z0_m,story_height_m,...}]
let activeFloorId = null;
let showAllFloors = true;

function _restoreRasterViewportToImage() {
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  viewCanvas.width = img.naturalWidth;
  viewCanvas.height = img.naturalHeight;
  maskCanvas.width = img.naturalWidth;
  maskCanvas.height = img.naturalHeight;
  cursorCanvas.width = img.naturalWidth;
  cursorCanvas.height = img.naturalHeight;
  openingsHintCanvas.width = img.naturalWidth;
  openingsHintCanvas.height = img.naturalHeight;

  viewCanvas.style.width = 'min(1200px, 100%)';
  viewCanvas.style.height = 'auto';
  maskCanvas.style.width = viewCanvas.style.width;
  maskCanvas.style.height = viewCanvas.style.height;
  cursorCanvas.style.width = viewCanvas.style.width;
  cursorCanvas.style.height = viewCanvas.style.height;
}

function _ensureProjectV1ForImage() {
  // If the user is working from just an image (no loaded Project v1),
  // create a minimal Project v1 so floors/elevations work.
  if (!imagePath) return;
  const raw = project3d?._rawProject;
  if (raw && raw.version === 1 && raw.units === 'm' && Array.isArray(raw.floors) && raw.floors.length) return;

  const newRaw = {
    version: 1,
    units: 'm',
    floors: [
      {
        id: 'floor0',
        name: 'Ground',
        z0_m: 0,
        story_height_m: 2.7,
        walls: [],
        openings: [],
      },
    ],
    elevations: [],
  };

  project3d = {
    sourcePath: imagePath,
    story_height_m: 2.7,
    walls: [],
    openings: [],
    _rawProject: newRaw,
    _activeFloorId: 'floor0',
  };

  activeFloorId = 'floor0';
  _syncFloorControlsFromProject();
  if (btnSaveProject) btnSaveProject.disabled = false;
}

function _syncManualWallsIntoActiveFloor() {
  const raw = project3d?._rawProject;
  if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) return;

  const floor = _activeFloorFromRaw(raw);
  if (!floor) return;

  const ppm = _pxPerMFromWalls();
  const toM = (p) => ({ x: Number(p.x) / ppm, y: Number(p.y) / ppm });

  const wallsOut = [];
  if (Array.isArray(wallSegments)) {
    for (let i = 0; i < wallSegments.length; i++) {
      const s = wallSegments[i];
      if (!s || !s.a || !s.b) continue;
      const wPx = Number(s.w ?? brush?.value ?? 22);
      const t_m = Math.max(0.05, (Number.isFinite(wPx) ? wPx : 22) / ppm);
      const c = _renderedCenterlineForSegment(s);
      const aM = toM(c.a);
      const bM = toM(c.b);
      if (![aM.x, aM.y, bM.x, bM.y].every((v) => Number.isFinite(v))) continue;
      wallsOut.push({
        id: `w${i}`,
        a: [aM.x, aM.y],
        b: [bM.x, bM.y],
        thickness_m: t_m,
      });
    }
  }

  floor.walls = wallsOut;

  // Derive a best-effort exterior footprint polygon from the wall loop.
  // This is what elevations should use (not an AABB).
  if (wallsOut.length) {
    const poly = _wallsToOrderedFootprintPolygonMeters(wallsOut, 0.05);
    if (Array.isArray(poly) && poly.length >= 3) {
      floor.footprint = poly.map((p) => [p.x, p.y]);
    } else {
      // Fallback (keeps tools usable even when walls are not a closed loop).
      let xMin = Infinity,
        xMax = -Infinity,
        yMin = Infinity,
        yMax = -Infinity;
      for (const w of wallsOut) {
        const ax = Number(w.a?.[0]);
        const ay = Number(w.a?.[1]);
        const bx = Number(w.b?.[0]);
        const by = Number(w.b?.[1]);
        if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;
        xMin = Math.min(xMin, ax, bx);
        xMax = Math.max(xMax, ax, bx);
        yMin = Math.min(yMin, ay, by);
        yMax = Math.max(yMax, ay, by);
      }
      if ([xMin, xMax, yMin, yMax].every((v) => Number.isFinite(v)) && xMax - xMin > 1e-4 && yMax - yMin > 1e-4) {
        floor.footprint = [
          [xMin, yMin],
          [xMax, yMin],
          [xMax, yMax],
          [xMin, yMax],
        ];
      }
    }
  }

  // Keep multi-floor controls in sync.
  _syncFloorControlsFromProject();
}

function _syncFloorControlsFromProject() {
  const raw = project3d?._rawProject;
  if (!floorSelect || !chkShowAllFloors) return;

  projectFloorsSorted = [];
  if (raw && Array.isArray(raw.floors) && raw.floors.length) {
    projectFloorsSorted = [...raw.floors]
      .filter((f) => f && typeof f.id === 'string')
      .sort((a, b) => Number(a.z0_m ?? 0) - Number(b.z0_m ?? 0));
  }

  floorSelect.innerHTML = '';
  if (!projectFloorsSorted.length) {
    floorSelect.disabled = true;
    chkShowAllFloors.disabled = true;
    showAllFloors = true;
    chkShowAllFloors.checked = true;
    activeFloorId = null;
    return;
  }

  for (const f of projectFloorsSorted) {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = f.name ? String(f.name) : f.id;
    floorSelect.appendChild(opt);
  }

  chkShowAllFloors.disabled = false;
  showAllFloors = chkShowAllFloors.checked !== false;

  // Keep current selection if possible, otherwise choose ground floor.
  const desired =
    (typeof activeFloorId === 'string' && projectFloorsSorted.some((f) => f.id === activeFloorId) && activeFloorId) ||
    (typeof project3d?._activeFloorId === 'string' && project3d._activeFloorId) ||
    projectFloorsSorted[0].id;

  activeFloorId = desired;
  floorSelect.value = desired;
  floorSelect.disabled = false;

  if (floorNameEl && btnApplyFloorName) {
    const f = projectFloorsSorted.find((x) => x && x.id === activeFloorId) || projectFloorsSorted[0];
    floorNameEl.value = f?.name ? String(f.name) : '';
    btnApplyFloorName.disabled = false;
  }
}

if (floorSelect) {
  floorSelect.addEventListener('change', () => {
    activeFloorId = floorSelect.value || null;
    const raw = project3d?._rawProject;
    if (raw && floorNameEl) {
      const f = raw.floors?.find((x) => x && x.id === activeFloorId) || raw.floors?.[0];
      floorNameEl.value = f?.name ? String(f.name) : '';
    }
    if (view3dActive) _setThreeModelFromCurrentData();
    if (elevationsViewActive) _drawElevationsView();
  });
}

if (btnApplyFloorName) {
  btnApplyFloorName.addEventListener('click', async () => {
    const raw = project3d?._rawProject;
    if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) return;
    const floor = _activeFloorFromRaw(raw);
    if (!floor) return;
    const next = floorNameEl ? String(floorNameEl.value || '').trim() : '';
    floor.name = next || floor.name || floor.id;
    _syncFloorControlsFromProject();
    if (elevationsViewActive) _drawElevationsView();
    if (view3dActive) _setThreeModelFromCurrentData();

     // UX: Apply should RUN the AI pipeline and show its overlay as a transparent layer.
     if (_aiRunInFlight) return;
     if (!imagePath) {
       setStatus('AI validator: open an image first');
       return;
     }
     if (!window.api || typeof window.api.runMvp !== 'function') {
       setStatus('AI validator failed: window.api missing');
       console.error('window.api missing', window.api);
       return;
     }

     try {
       _aiRunInFlight = true;
       setStatus('AI validator: running...');
       showAiValidatorOverlay = true;
       if (chkAiValidator) chkAiValidator.checked = true;

       const res = await window.api.runMvp({ imagePath, outRoot: 'artifacts_runs', wallgenDevice: 'cpu', alignSearch: 8 });
       if (!res || !res.data) {
         setStatus('AI validator: canceled/failed');
         return;
       }

       runArtifacts = res.data;
       wallSegmentsForEdit = _geojsonToSegments(runArtifacts.centerlines || runArtifacts.walls);

       const thicknessPx =
         (runArtifacts.report && typeof runArtifacts.report.thickness_px === 'number' ? runArtifacts.report.thickness_px : null) ?? 22;
       openingsEditable = _buildOpeningsEditable(runArtifacts.openings, thicknessPx);
       selectedOpeningId = openingsEditable.length ? openingsEditable[0].id : null;
       btnSaveOpenings.disabled = openingsEditable.length === 0;

       _setAiOverlayFromRunPaths(runArtifacts.paths);
       _syncAiValidatorUiVisibility();
       drawStabilizedCursor(currentCursorPt);
       if (!currentCursorPt) drawStabilizedCursor(null);
      const runDir = typeof res.runDir === 'string' ? res.runDir : null;
      setStatus('AI validator: ready' + (runDir ? ' (' + runDir.split(/[/\\]/).slice(-1)[0] + ')' : ''));
     } catch (e) {
       console.error(e);
      setStatus('AI validator failed (see console)');
     } finally {
       _aiRunInFlight = false;
     }
  });
}

if (chkAiValidator) {
  chkAiValidator.addEventListener('change', () => {
    showAiValidatorOverlay = chkAiValidator.checked === true;
    drawStabilizedCursor(currentCursorPt);
    if (!currentCursorPt) drawStabilizedCursor(null);
  });
}

if (chkShowAllFloors) {
  chkShowAllFloors.addEventListener('change', () => {
    showAllFloors = chkShowAllFloors.checked !== false;
    if (view3dActive) _setThreeModelFromCurrentData();
    if (elevationsViewActive) _drawElevationsView();
  });
}

function _b64FromArrayBuffer(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function _pxPerMFromWalls() {
  // Heuristic: treat typical wall thickness as 0.20m.
  const assumedWallT_m = 0.2;

  // Prefer run artifacts thickness.
  const t0 =
    runArtifacts?.walls?.features?.[0]?.properties?.wall_thickness_px ??
    runArtifacts?.report?.thickness_px ??
    null;
  if (typeof t0 === 'number' && t0 > 0) return t0 / assumedWallT_m;

  // Fall back to median manual segment thickness.
  if (Array.isArray(wallSegments) && wallSegments.length) {
    const ws = wallSegments.map((s) => Number(s.w)).filter((x) => Number.isFinite(x) && x > 0);
    if (ws.length) {
      ws.sort((a, b) => a - b);
      const mid = ws[Math.floor(ws.length / 2)];
      return mid / assumedWallT_m;
    }
  }

  return 100; // 100px per meter default
}

function _geojsonMultiPolygonToMeshes(mp, material, pxPerM, wallH_m) {
  if (!THREE) return [];
  // GeoJSON MultiPolygon coords: [ [ [ [x,y],... ] outer, [hole...], ... ], ...polygons ]
  const meshes = [];
  if (!mp || mp.type !== 'MultiPolygon' || !Array.isArray(mp.coordinates)) return meshes;

  for (const poly of mp.coordinates) {
    if (!Array.isArray(poly) || poly.length === 0) continue;
    const outer = poly[0];
    if (!Array.isArray(outer) || outer.length < 3) continue;

    const shape = new THREE.Shape();
    for (let i = 0; i < outer.length; i++) {
      const pt = outer[i];
      if (!pt || pt.length < 2) continue;
      const x = Number(pt[0]) / pxPerM;
      const z = -Number(pt[1]) / pxPerM;
      if (i === 0) shape.moveTo(x, z);
      else shape.lineTo(x, z);
    }

    // Holes
    for (let r = 1; r < poly.length; r++) {
      const ring = poly[r];
      if (!Array.isArray(ring) || ring.length < 3) continue;
      const path = new THREE.Path();
      for (let i = 0; i < ring.length; i++) {
        const pt = ring[i];
        if (!pt || pt.length < 2) continue;
        const x = Number(pt[0]) / pxPerM;
        const z = -Number(pt[1]) / pxPerM;
        if (i === 0) path.moveTo(x, z);
        else path.lineTo(x, z);
      }
      shape.holes.push(path);
    }

    // Extrude along +Y: ExtrudeGeometry extrudes along +Z, so we treat shape coords as (X,Z)
    // and then rotate so extrusion depth becomes Y.
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: wallH_m,
      bevelEnabled: false,
      curveSegments: 1,
      steps: 1,
    });
    geom.rotateX(-Math.PI / 2);

    const mesh = new THREE.Mesh(geom, material);
    meshes.push(mesh);
  }

  return meshes;
}

function _segmentsToMeshes(segments, material, pxPerM, wallH_m) {
  if (!THREE) return [];
  const meshes = [];
  if (!Array.isArray(segments) || !segments.length) return meshes;

  for (const s of segments) {
    const a = s?.a;
    const b = s?.b;
    if (!a || !b) continue;
    const ax = Number(a.x);
    const ay = Number(a.y);
    const bx = Number(b.x);
    const by = Number(b.y);
    if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;

    const dx = bx - ax;
    const dy = by - ay;
    const lenPx = Math.sqrt(dx * dx + dy * dy);
    if (lenPx < 1) continue;

    const wPx = Number(s.w) || 22;
    const len = lenPx / pxPerM;
    const t = wPx / pxPerM;

    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;
    const x = midX / pxPerM;
    const z = -midY / pxPerM;

    const yaw = Math.atan2(-dy, dx); // -dy because we map image y-down to z-up-ish

    const geom = new THREE.BoxGeometry(len, wallH_m, t);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x, wallH_m * 0.5, z);
    mesh.rotation.y = yaw;
    meshes.push(mesh);
  }

  return meshes;
}

function _segmentsMetersToMeshes(segmentsM, material, wallH_m) {
  if (!THREE) return [];
  const meshes = [];
  if (!Array.isArray(segmentsM) || !segmentsM.length) return meshes;

  for (const s of segmentsM) {
    const a = s?.a;
    const b = s?.b;
    if (!a || !b) continue;
    const ax = Number(a.x);
    const ay = Number(a.y);
    const bx = Number(b.x);
    const by = Number(b.y);
    if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;

    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-4) continue;

    const t = Number(s.t_m) || 0.2;
    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;
    const x = midX;
    const z = -midY;
    const yaw = Math.atan2(-dy, dx);

    const geom = new THREE.BoxGeometry(len, wallH_m, t);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x, wallH_m * 0.5, z);
    mesh.rotation.y = yaw;
    meshes.push(mesh);
  }

  return meshes;
}

function _segmentsMetersToMeshesWithOpenings(segmentsM, openingsM, material, wallH_m) {
  if (!THREE) return [];
  const meshes = [];
  if (!Array.isArray(segmentsM) || !segmentsM.length) return meshes;

  const openings = Array.isArray(openingsM) ? openingsM : [];

  const minLen = 0.05;
  const minH = 0.05;

  function addBox(a, b, yaw, t, l0, l1, y0, y1, yBase) {
    const lenSeg = l1 - l0;
    const hSeg = y1 - y0;
    if (!(lenSeg > minLen) || !(hSeg > minH) || !(t > 0)) return;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.sqrt(dx * dx + dy * dy);
    if (!(L > 1e-6)) return;
    const ux = dx / L;
    const uy = dy / L;

    const sMid = (l0 + l1) * 0.5;
    const cx = a.x + ux * sMid;
    const cy = a.y + uy * sMid;
    const x = cx;
    const z = -cy;

    const base = Number(yBase || 0);
    const yMid = base + (y0 + y1) * 0.5;
    const geom = new THREE.BoxGeometry(lenSeg, hSeg, t);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x, yMid, z);
    mesh.rotation.y = yaw;
    meshes.push(mesh);
  }

  function openingDefaults(kind, H) {
    const kk = String(kind || '').toLowerCase();
    if (kk === 'window') {
      const sill = Math.max(0.0, Math.min(H, 0.9));
      const head = Math.max(sill + 0.15, Math.min(H, 2.1));
      return { kind: 'window', sill_m: sill, head_m: head };
    }
    // door (default)
    const doorH = Math.max(0.2, Math.min(H, 2.1));
    return { kind: 'door', height_m: doorH };
  }

  const yBase = Number(material?.userData?.yBase ?? 0);

  for (const s of segmentsM) {
    const a = s?.a;
    const b = s?.b;
    if (!a || !b) continue;
    const ax = Number(a.x);
    const ay = Number(a.y);
    const bx = Number(b.x);
    const by = Number(b.y);
    if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;

    const dx = bx - ax;
    const dy = by - ay;
    const L = Math.sqrt(dx * dx + dy * dy);
    if (L < 1e-4) continue;

    const t = Number(s.t_m) || 0.2;
    const yaw = Math.atan2(-dy, dx);

    // Assign openings to this wall by collinearity + projection overlap.
    const ux = dx / L;
    const uy = dy / L;
    const eps = Math.max(0.04, t * 0.35);

    const assigned = [];
    for (const o of openings) {
      const oa = o?.a;
      const ob = o?.b;
      if (!oa || !ob) continue;
      const ox0 = Number(oa.x);
      const oy0 = Number(oa.y);
      const ox1 = Number(ob.x);
      const oy1 = Number(ob.y);
      if (![ox0, oy0, ox1, oy1].every((v) => Number.isFinite(v))) continue;

      const pax0 = ox0 - ax;
      const pay0 = oy0 - ay;
      const pax1 = ox1 - ax;
      const pay1 = oy1 - ay;

      const dPerp0 = Math.abs(pax0 * uy - pay0 * ux);
      const dPerp1 = Math.abs(pax1 * uy - pay1 * ux);
      if (dPerp0 > eps || dPerp1 > eps) continue;

      // Prefer openings intended for this wall thickness.
      const ot = Number(o.t_m);
      if (Number.isFinite(ot)) {
        const tolT = Math.max(0.08, t * 0.6);
        if (Math.abs(ot - t) > tolT) continue;
      }

      const s0 = pax0 * ux + pay0 * uy;
      const s1 = pax1 * ux + pay1 * uy;
      let lo = Math.min(s0, s1);
      let hi = Math.max(s0, s1);
      if (hi < 0 || lo > L) continue;
      lo = Math.max(0, Math.min(L, lo));
      hi = Math.max(0, Math.min(L, hi));
      if (hi - lo < minLen) continue;

      const rawKind = o.kind;
      const defs = openingDefaults(rawKind, wallH_m);

      // Allow explicit overrides when present.
      let kind = defs.kind;
      let sill_m = defs.sill_m;
      let head_m = defs.head_m;
      let height_m = defs.height_m;
      if (kind === 'window') {
        if (Number.isFinite(Number(o.sill_m))) sill_m = Math.max(0, Math.min(wallH_m, Number(o.sill_m)));
        if (Number.isFinite(Number(o.head_m))) head_m = Math.max(0, Math.min(wallH_m, Number(o.head_m)));
        if (!(head_m > sill_m + 0.1)) head_m = Math.min(wallH_m, sill_m + 0.4);
      } else {
        if (Number.isFinite(Number(o.height_m))) height_m = Math.max(0.2, Math.min(wallH_m, Number(o.height_m)));
      }

      assigned.push({ lo, hi, kind, sill_m, head_m, height_m });
    }

    if (!assigned.length) {
      // No openings: single wall prism.
      addBox({ x: ax, y: ay }, { x: bx, y: by }, yaw, t, 0, L, 0, wallH_m, yBase);
      continue;
    }

    // Sort + merge overlaps (union length intervals; expand void heights).
    assigned.sort((p, q) => p.lo - q.lo);
    const merged = [];
    for (const cur of assigned) {
      const curVoid0 = cur.kind === 'window' ? Number(cur.sill_m ?? 0) : 0;
      const curVoid1 = cur.kind === 'window' ? Number(cur.head_m ?? wallH_m) : Number(cur.height_m ?? wallH_m);
      const v0 = Number.isFinite(curVoid0) ? Math.max(0, Math.min(wallH_m, curVoid0)) : 0;
      const v1 = Number.isFinite(curVoid1) ? Math.max(0, Math.min(wallH_m, curVoid1)) : wallH_m;
      const loV = Math.min(v0, v1);
      const hiV = Math.max(v0, v1);

      const last = merged[merged.length - 1];
      if (!last || cur.lo > last.hi + 1e-4) {
        merged.push({ lo: cur.lo, hi: cur.hi, void0: loV, void1: hiV });
      } else {
        last.hi = Math.max(last.hi, cur.hi);
        last.void0 = Math.min(last.void0, loV);
        last.void1 = Math.max(last.void1, hiV);
      }
    }

    // Split the wall along opening boundaries and emit boxes for the remaining wall volume.
    const breaks = [0, L];
    for (const m of merged) {
      const lo = Math.max(0, Math.min(L, Number(m.lo)));
      const hi = Math.max(0, Math.min(L, Number(m.hi)));
      if (Number.isFinite(lo)) breaks.push(lo);
      if (Number.isFinite(hi)) breaks.push(hi);
    }
    breaks.sort((a, b) => a - b);

    const uniq = [];
    for (const v of breaks) {
      if (!Number.isFinite(v)) continue;
      if (!uniq.length || Math.abs(v - uniq[uniq.length - 1]) > 1e-6) uniq.push(v);
    }

    for (let i = 0; i + 1 < uniq.length; i++) {
      const l0 = uniq[i];
      const l1 = uniq[i + 1];
      if (!(l1 - l0 > minLen)) continue;

      const mid = (l0 + l1) * 0.5;
      const active = merged.find((m) => mid >= m.lo - 1e-6 && mid <= m.hi + 1e-6) || null;

      if (!active) {
        addBox({ x: ax, y: ay }, { x: bx, y: by }, yaw, t, l0, l1, 0, wallH_m, yBase);
        continue;
      }

      const v0 = Math.max(0, Math.min(wallH_m, Number(active.void0) || 0));
      const v1 = Math.max(0, Math.min(wallH_m, Number(active.void1) || 0));
      const loV = Math.min(v0, v1);
      const hiV = Math.max(v0, v1);

      // Below the void.
      if (loV > minH) addBox({ x: ax, y: ay }, { x: bx, y: by }, yaw, t, l0, l1, 0, loV, yBase);
      // Above the void.
      if (wallH_m - hiV > minH) addBox({ x: ax, y: ay }, { x: bx, y: by }, yaw, t, l0, l1, hiV, wallH_m, yBase);
    }
  }

  return meshes;
}

function _triMesh(v0, v1, v2, material) {
  const g = new THREE.BufferGeometry();
  const positions = new Float32Array([
    v0.x, v0.y, v0.z,
    v1.x, v1.y, v1.z,
    v2.x, v2.y, v2.z,
  ]);
  const indices = [0, 1, 2];
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

function _rectBoundsFromFootprint(footprint) {
  // MVP: support axis-aligned rectangles only.
  if (!Array.isArray(footprint) || footprint.length < 4) return null;
  const pts = footprint
    .map((p) => (Array.isArray(p) && p.length >= 2 ? { x: Number(p[0]), y: Number(p[1]) } : null))
    .filter(Boolean);
  if (pts.length < 4) return null;

  const xs = pts.map((p) => p.x).filter((v) => Number.isFinite(v));
  const ys = pts.map((p) => p.y).filter((v) => Number.isFinite(v));
  if (!xs.length || !ys.length) return null;

  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  if (!(xMax > xMin) || !(yMax > yMin)) return null;

  // Confirm all points lie on the rectangle boundary (axis-aligned).
  const eps = 1e-6;
  for (const p of pts) {
    const onX = Math.abs(p.x - xMin) <= eps || Math.abs(p.x - xMax) <= eps;
    const onY = Math.abs(p.y - yMin) <= eps || Math.abs(p.y - yMax) <= eps;
    if (!onX && !onY) return null;
  }

  return { xMin, xMax, yMin, yMax };
}

function _boundsFromFloorFloorplan(floor) {
  // Compute plan bounds from footprint if present, else from walls.
  let pts = [];
  if (Array.isArray(floor?.footprint) && floor.footprint.length >= 3) {
    pts = floor.footprint
      .map((p) => (Array.isArray(p) && p.length >= 2 ? { x: Number(p[0]), y: Number(p[1]) } : null))
      .filter(Boolean);
  }
  if (!pts.length && Array.isArray(floor?.walls)) {
    for (const w of floor.walls) {
      if (Array.isArray(w?.a) && w.a.length >= 2) pts.push({ x: Number(w.a[0]), y: Number(w.a[1]) });
      if (Array.isArray(w?.b) && w.b.length >= 2) pts.push({ x: Number(w.b[0]), y: Number(w.b[1]) });
    }
  }
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x).filter((v) => Number.isFinite(v));
  const ys = pts.map((p) => p.y).filter((v) => Number.isFinite(v));
  if (!xs.length || !ys.length) return null;
  return {
    xMin: Math.min(...xs),
    xMax: Math.max(...xs),
    yMin: Math.min(...ys),
    yMax: Math.max(...ys),
  };
}

function _polygonArea2(poly) {
  // Returns signed area * 2
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let a2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a2 += Number(p.x) * Number(q.y) - Number(q.x) * Number(p.y);
  }
  return a2;
}

function _normalizePolyPoints(poly) {
  // Ensure [{x,y},...] with finite coords and no duplicate closing vertex.
  if (!Array.isArray(poly)) return [];
  const out = [];
  for (const p of poly) {
    const x = Array.isArray(p) ? Number(p[0]) : Number(p?.x);
    const y = Array.isArray(p) ? Number(p[1]) : Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push({ x, y });
  }
  if (out.length >= 3) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9) out.pop();
  }
  return out;
}

function _wallsToOrderedFootprintPolygonMeters(walls, tol = 0.05) {
  // Best-effort: reconstruct a closed loop from wall segment order.
  // Returns [{x,y}, ...] or null.
  if (!Array.isArray(walls) || walls.length < 3) return null;

  const quant = (p) => {
    const x = Number(p?.x);
    const y = Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const qx = Math.round(x / tol) * tol;
    const qy = Math.round(y / tol) * tol;
    return { x: qx, y: qy, _k: `${qx.toFixed(4)},${qy.toFixed(4)}` };
  };

  const edges = [];
  for (const w of walls) {
    const a0 = Array.isArray(w?.a) ? { x: Number(w.a[0]), y: Number(w.a[1]) } : null;
    const b0 = Array.isArray(w?.b) ? { x: Number(w.b[0]), y: Number(w.b[1]) } : null;
    const a = quant(a0);
    const b = quant(b0);
    if (!a || !b) continue;
    if (a._k === b._k) continue;
    edges.push({ a, b });
  }
  if (edges.length < 3) return null;

  const path = [edges[0].a, edges[0].b];
  let remaining = edges.slice(1);
  let progressed = true;
  while (progressed && remaining.length) {
    progressed = false;
    const headK = path[0]._k;
    const tailK = path[path.length - 1]._k;
    const nextRemaining = [];
    for (const e of remaining) {
      if (e.a._k === tailK) {
        path.push(e.b);
        progressed = true;
        continue;
      }
      if (e.b._k === tailK) {
        path.push(e.a);
        progressed = true;
        continue;
      }
      if (e.a._k === headK) {
        path.unshift(e.b);
        progressed = true;
        continue;
      }
      if (e.b._k === headK) {
        path.unshift(e.a);
        progressed = true;
        continue;
      }
      nextRemaining.push(e);
    }
    remaining = nextRemaining;
  }

  // Closed?
  if (path.length >= 4 && path[0]._k === path[path.length - 1]._k) {
    path.pop();
  }
  if (path.length < 3) return null;

  // Must form a reasonably closed loop.
  const dx = path[0].x - path[path.length - 1].x;
  const dy = path[0].y - path[path.length - 1].y;
  const endDist = Math.hypot(dx, dy);
  if (endDist > tol * 1.5) return null;

  // Remove internal key field.
  const poly = path.map((p) => ({ x: p.x, y: p.y }));
  if (Math.abs(_polygonArea2(poly)) < 1e-3) return null;
  return poly;
}

function _cutsMetersToMeshes(cutsM, material, wallH_m) {
  if (!THREE) return [];
  // Represent opening spans as a visible gap marker (semi-transparent) so it's obvious the cut exists.
  // The actual wall splitting is already encoded in the JSON wall segmentation (user controls it).
  const meshes = [];
  if (!Array.isArray(cutsM) || !cutsM.length) return meshes;
  for (const c of cutsM) {
    const a = c?.a;
    const b = c?.b;
    if (!a || !b) continue;
    const ax = Number(a.x);
    const ay = Number(a.y);
    const bx = Number(b.x);
    const by = Number(b.y);
    if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-4) continue;
    const t = Number(c.t_m) || 0.2;

    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;
    const x = midX;
    const z = -midY;
    const yaw = Math.atan2(-dy, dx);

    const h = Math.min(2.1, wallH_m * 0.78);
    const geom = new THREE.BoxGeometry(len, h, t * 1.05);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x, h * 0.5, z);
    mesh.rotation.y = yaw;
    meshes.push(mesh);
  }
  return meshes;
}

function _buildHouseGroup() {
  if (!THREE) return { group: null, pxPerM: 1 };
  const wallH_m = project3d?.story_height_m ?? 2.7;
  const pxPerM = _pxPerMFromWalls();

  const group = new THREE.Group();
  group.name = 'house';

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.9, metalness: 0.0 });

  // If we loaded a full Project v1, build all floors (stacked).
  const rawProject = project3d?._rawProject;
  if (rawProject && Array.isArray(rawProject.floors) && rawProject.floors.length) {
    const floorsSorted = [...rawProject.floors]
      .map((f) => ({ ...f }))
      .filter((f) => Number.isFinite(Number(f.z0_m)) && Number.isFinite(Number(f.story_height_m)));
    floorsSorted.sort((a, b) => Number(a.z0_m) - Number(b.z0_m));

    const filteredFloors = showAllFloors
      ? floorsSorted
      : floorsSorted.filter((f) => (activeFloorId ? f.id === activeFloorId : true));

    for (const floor of filteredFloors) {
      const storyH = Number(floor.story_height_m);
      const z0m = Number(floor.z0_m);

      const walls = (floor.walls || [])
        .map((w) => {
          const a = w?.a;
          const b = w?.b;
          if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return null;
          return { a: { x: Number(a[0]), y: Number(a[1]) }, b: { x: Number(b[0]), y: Number(b[1]) }, t_m: Number(w.thickness_m ?? 0.2) };
        })
        .filter(Boolean);

      const openings = (floor.openings || [])
        .map((o) => {
          const a = o?.a;
          const b = o?.b;
          if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return null;
          return {
            a: { x: Number(a[0]), y: Number(a[1]) },
            b: { x: Number(b[0]), y: Number(b[1]) },
            t_m: Number((o.thickness_m ?? undefined) || 0.2),
            kind: typeof o.kind === 'string' ? o.kind : undefined,
            sill_m: Number.isFinite(Number(o.sill_m)) ? Number(o.sill_m) : undefined,
            head_m: Number.isFinite(Number(o.head_m)) ? Number(o.head_m) : undefined,
            height_m: Number.isFinite(Number(o.height_m)) ? Number(o.height_m) : undefined,
          };
        })
        .filter(Boolean);

      // Encode per-floor base height via material.userData (cheap & avoids changing call sites).
      const mat = wallMat.clone();
      mat.userData = { ...(mat.userData || {}), yBase: z0m };

      const meshes = _segmentsMetersToMeshesWithOpenings(walls, openings, mat, storyH);
      for (const m of meshes) group.add(m);

      // Roof meshes (safe no-op if missing/invalid).
      try {
        const roofMeshes = buildRoofMeshesForFloor(THREE, floor);
        for (const rm of roofMeshes) group.add(rm);
      } catch {}

      // Add a simple floor slab for each story based on its plan bounds.
      const b = _boundsFromFloorFloorplan(floor);
      if (b) {
        const slabH = Math.max(0.04, Number(floor.floor_thickness_m ?? 0.08));
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(Math.max(0.5, b.xMax - b.xMin), slabH, Math.max(0.5, b.yMax - b.yMin)),
          new THREE.MeshStandardMaterial({ color: 0xe0e0e0, roughness: 1.0, metalness: 0.0 }),
        );
        const cx = (b.xMin + b.xMax) * 0.5;
        const cy = (b.yMin + b.yMax) * 0.5;
        slab.position.set(cx, z0m + slabH * 0.5, -cy);
        group.add(slab);
      }
    }

    // Additional top geometry (roof) is built only when roof data exists.
  }

  // 1) Prefer a loaded 3D JSON project (meters).
  if (!rawProject && project3d && Array.isArray(project3d.walls) && project3d.walls.length) {
    const meshes = _segmentsMetersToMeshesWithOpenings(project3d.walls, project3d.openings || [], wallMat, wallH_m);
    for (const m of meshes) group.add(m);
  }

  // 2) Otherwise prefer run wall polygons when available.
  const wallFeat = runArtifacts?.walls?.features?.[0];
  const geom = wallFeat?.geometry;
  if ((!project3d || !(project3d.walls || []).length) && geom && geom.type === 'MultiPolygon') {
    const meshes = _geojsonMultiPolygonToMeshes(geom, wallMat, pxPerM, wallH_m);
    for (const m of meshes) group.add(m);
  } else if ((!project3d || !(project3d.walls || []).length) && Array.isArray(wallSegments) && wallSegments.length) {
    const meshes = _segmentsToMeshes(wallSegments, wallMat, pxPerM, wallH_m);
    for (const m of meshes) group.add(m);
  } else if ((!project3d || !(project3d.walls || []).length) && Array.isArray(wallSegmentsForEdit) && wallSegmentsForEdit.length) {
    const meshes = _segmentsToMeshes(
      wallSegmentsForEdit.map((s) => ({ a: s.a, b: s.b, w: runArtifacts?.report?.thickness_px ?? 22 })),
      wallMat,
      pxPerM,
      wallH_m,
    );
    for (const m of meshes) group.add(m);
  }

  // Add a simple bounding slab as a "ground" so the model reads as a house.
  const box = new THREE.Box3().setFromObject(group);
  if (Number.isFinite(box.min.x) && Number.isFinite(box.max.x)) {
    const w = Math.max(0.5, box.max.x - box.min.x);
    const d = Math.max(0.5, box.max.z - box.min.z);
    const cx = (box.min.x + box.max.x) * 0.5;
    const cz = (box.min.z + box.max.z) * 0.5;
    const slabH = 0.06;
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.4, slabH, d + 0.4),
      new THREE.MeshStandardMaterial({ color: 0xe0e0e0, roughness: 1.0, metalness: 0.0 }),
    );
    // Put slab on the ground plane (y=0 is the buildable floor reference).
    slab.position.set(cx, slabH * 0.5, cz);
    group.add(slab);
  }

  // Center group around origin (X/Z only) for nicer orbit controls.
  // Keep the buildable base at y=0 (avoid vertical centering).
  const box2 = new THREE.Box3().setFromObject(group);
  const c = new THREE.Vector3();
  box2.getCenter(c);
  group.position.x -= c.x;
  group.position.z -= c.z;

  return { group, pxPerM };
}

function _ensureThreeScene() {
  if (!THREE || !OrbitControls) return null;
  if (_three) return _three;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: false });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setClearColor(0xf7f7f7, 1);

  threeWrap.innerHTML = '';
  threeWrap.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 2000);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, 1.2, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 0.75));
  const sun = new THREE.DirectionalLight(0xffffff, 0.65);
  sun.position.set(5, 10, 7);
  scene.add(sun);

  const grid = new THREE.GridHelper(50, 50, 0xcccccc, 0xdddddd);
  grid.position.y = 0;
  scene.add(grid);

  const modelRoot = new THREE.Group();
  modelRoot.name = 'modelRoot';
  scene.add(modelRoot);

  function resize() {
    const w = Math.max(10, threeWrap.clientWidth);
    const h = Math.max(10, threeWrap.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  let resizeRaf = 0;
  const ro = new ResizeObserver(() => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      resize();
    });
  });
  ro.observe(threeWrap);
  resize();

  let raf = 0;
  function tick() {
    controls.update();
    renderer.render(scene, camera);
    raf = requestAnimationFrame(tick);
  }
  tick();

  _three = { renderer, scene, camera, controls, modelRoot, ro, raf, grid };
  return _three;
}

function _setThreeModelFromCurrentData() {
  const t = _ensureThreeScene();
  if (!t) return;
  // Clear previous
  while (t.modelRoot.children.length) t.modelRoot.remove(t.modelRoot.children[0]);

  const { group } = _buildHouseGroup();
  if (!group) return;
  t.modelRoot.add(group);

  const box = new THREE.Box3().setFromObject(group);
  const size = new THREE.Vector3();
  box.getSize(size);
  const radius = Math.max(1, size.length() * 0.5);

  t.controls.target.set(0, 1.2, 0);
  t.camera.position.set(radius * 1.2, radius * 0.9 + 1.5, radius * 1.2);
  t.camera.lookAt(t.controls.target);
  t.controls.update();
}

function _refresh3DIfVisible() {
  if (view3dActive) {
    try {
      _setThreeModelFromCurrentData();
    } catch (e) {
      console.error(e);
    }
  }
}

let _threeRefreshTimer = null;
function _schedule3DRefresh() {
  if (!view3dActive) return;
  if (_threeRefreshTimer) return;
  _threeRefreshTimer = setTimeout(() => {
    _threeRefreshTimer = null;
    _refresh3DIfVisible();
  }, 120);
}

async function _enter3DView() {
  view3dActive = true;

  // Hide the raster canvases and show the WebGL viewport.
  if (_prev3DMaskOpacity == null) _prev3DMaskOpacity = maskCanvas.style.opacity;
  if (_prev3DCursorOpacity == null) _prev3DCursorOpacity = cursorCanvas.style.opacity;
  if (_prev3DMaskCursor == null) _prev3DMaskCursor = maskCanvas.style.cursor;
  maskCanvas.style.opacity = '0';
  cursorCanvas.style.opacity = '0';
  maskCanvas.style.cursor = 'default';

  canvasWrap.hidden = true;
  emptyState.hidden = true;
  threeWrap.hidden = false;

  btnClear.disabled = true;
  btnSave.disabled = true;
  if (btnLoadRun) btnLoadRun.disabled = false;
  if (btnSaveOpenings) btnSaveOpenings.disabled = true;

  // Enable export if we have something to export.
  const hasAnyWalls =
    Boolean(project3d?.walls?.length) ||
    Boolean(runArtifacts?.walls?.features?.length) ||
    Boolean((wallSegments && wallSegments.length) || (wallSegmentsForEdit && wallSegmentsForEdit.length));
  btnExport3D.disabled = !hasAnyWalls;

  try {
    await _ensureThreeModules();
    _setThreeModelFromCurrentData();
    sizeText.textContent = '3D view (WebGL)';
  } catch (e) {
    console.error(e);
    setStatus('3D failed to load (see console)');
    sizeText.textContent = '3D view (failed to load)';
  }
}

function _exit3DView() {
  if (!view3dActive) return;
  view3dActive = false;

  if (_prev3DMaskOpacity != null) maskCanvas.style.opacity = _prev3DMaskOpacity;
  if (_prev3DCursorOpacity != null) cursorCanvas.style.opacity = _prev3DCursorOpacity;
  if (_prev3DMaskCursor != null) maskCanvas.style.cursor = _prev3DMaskCursor;
  _prev3DMaskOpacity = null;
  _prev3DCursorOpacity = null;
  _prev3DMaskCursor = null;

  threeWrap.hidden = true;
  btnExport3D.disabled = true;

  // Do not destroy the renderer; keep it warm for fast toggles.
}

let activeSection = 'floorplan';
let lastFloorplanTool = 'walls';

function _setHidden(el, hidden) {
  if (!el) return;
  if (hidden) el.setAttribute('hidden', '');
  else el.removeAttribute('hidden');
}

function _syncDockedUI() {
  // Drive visibility off activeSection, so the UI stays clean even if
  // different internal modes reuse the same canvases.
  const sec = activeSection || 'floorplan';

  // Layout: keep viewport centered; collapse left column when unused.
  if (workspaceEl) workspaceEl.classList.toggle('noLeft', sec !== 'floorplan');

  // Left tools panel: only meaningful for floorplan tools.
  if (leftPanel) _setHidden(leftPanel, sec !== 'floorplan');

  // Tool strip lives in left panel; keep the old logic as a backstop.
  if (toolStrip) toolStrip.style.display = sec === 'floorplan' ? '' : 'none';

  // Properties panel always stays, but show/hide controls that don't apply.
  const showBrush = sec === 'floorplan';
  const showMaskActions = sec === 'floorplan';
  _setHidden(brushControl, !showBrush);
  _setHidden(maskActions, !showMaskActions);

  _setHidden(propsHintFloorplan, sec !== 'floorplan');
  _setHidden(propsHintElevations, sec !== 'elevations');
  _setHidden(propsHintAligner, sec !== 'aligner');
  _setHidden(propsHint3d, sec !== 'view3d');

  // Top secondary hint line: keep it short and mode-specific.
  if (hintText) {
    if (sec === 'floorplan') {
      if (mode?.value === 'roof_ridge') {
        hintText.textContent = 'Roof ridge: click to add points, drag points to move. Elevations controls ridge height.';
      } else {
        hintText.textContent =
          'Walls: red overlay. Tab cycles edge-lock (M/L/R). Hold T disables snapping. Hold Alt bypasses axis lock.';
      }
    } else if (sec === 'elevations') {
      hintText.textContent = 'Elevations: click tile label to choose photo; drag handles to set heights.';
    } else if (sec === 'aligner') {
      hintText.textContent = 'Aligner: drag overlay corners to align floors (demo).';
    } else if (sec === 'view3d') {
      hintText.textContent = '3D: orbit/pan/zoom. Export GLB from the top bar.';
    } else {
      hintText.textContent = '';
    }
  }
}

function _activeFloorFromRaw(raw) {
  if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) return null;
  if (typeof activeFloorId === 'string') {
    return raw.floors.find((f) => f && f.id === activeFloorId) || raw.floors[0];
  }
  return raw.floors[0];
}

function _topFloorFromRaw(raw) {
  if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) return null;
  let best = raw.floors[0];
  let bestZ = Number(best?.z0_m ?? 0);
  for (const f of raw.floors) {
    const z = Number(f?.z0_m ?? 0);
    if (Number.isFinite(z) && z >= bestZ) {
      bestZ = z;
      best = f;
    }
  }
  return best;
}



const FLOOR_ALIGNER = {
  pxPerMeter: 500,
  base: { x: 140, y: 120, w: 1000, h: 700 },
  upper: { x: 360, y: 220, w: 700, h: 500 },
  drag: null, // {kind:'corner'|'move', cornerIndex?:number, startPt:{x,y}, startRect:{x,y}}
  upperAlpha: 0.42,
  // Story heights for the 3D preview (meters).
  groundH_m: 3.0,
  upperH_m: 3.0,
};

function _floorAlignerPaneSplitX() {
  if (floorAlignerLayout === '3d') return 0;
  return Math.floor(viewCanvas.width * 0.5);
}

function _floorAlignerIn2DPane(p) {
  if (floorAlignerLayout === '3d') return false;
  return p.x <= _floorAlignerPaneSplitX();
}

function _projectIso(xm, ym, zm, originX, originY, scaleXY, scaleZ) {
  // Simple isometric projection.
  // sx = (x - y) * cos(30)
  // sy = (x + y) * sin(30) - z
  const cos30 = 0.8660254037844386;
  const sin30 = 0.5;
  const sx = originX + (xm - ym) * scaleXY * cos30;
  const sy = originY + (xm + ym) * scaleXY * sin30 - zm * scaleZ;
  return { x: sx, y: sy };
}

function _rectToMeters(r) {
  const ppm = FLOOR_ALIGNER.pxPerMeter;
  return {
    x: r.x / ppm,
    y: r.y / ppm,
    w: r.w / ppm,
    h: r.h / ppm,
  };
}

function _drawIsoBox(rectM, z0, z1, originX, originY, fill, stroke) {
  // Box corners in meter-space (axis-aligned in plan).
  const x0 = rectM.x;
  const y0 = rectM.y;
  const x1 = rectM.x + rectM.w;
  const y1 = rectM.y + rectM.h;

  const scaleXY = 180; // px per meter (in the 3D pane)
  const scaleZ = 140; // px per meter (vertical)

  const p = {
    // top (z1)
    t00: _projectIso(x0, y0, z1, originX, originY, scaleXY, scaleZ),
    t10: _projectIso(x1, y0, z1, originX, originY, scaleXY, scaleZ),
    t11: _projectIso(x1, y1, z1, originX, originY, scaleXY, scaleZ),
    t01: _projectIso(x0, y1, z1, originX, originY, scaleXY, scaleZ),
    // bottom (z0)
    b00: _projectIso(x0, y0, z0, originX, originY, scaleXY, scaleZ),
    b10: _projectIso(x1, y0, z0, originX, originY, scaleXY, scaleZ),
    b11: _projectIso(x1, y1, z0, originX, originY, scaleXY, scaleZ),
    b01: _projectIso(x0, y1, z0, originX, originY, scaleXY, scaleZ),
  };

  // Draw order: side faces first, then top.
  // Right face: b10-b11-t11-t10
  viewCtx.save();
  viewCtx.lineWidth = 2;
  viewCtx.strokeStyle = stroke;
  viewCtx.fillStyle = fill;

  const drawPoly = (pts) => {
    viewCtx.beginPath();
    viewCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) viewCtx.lineTo(pts[i].x, pts[i].y);
    viewCtx.closePath();
    viewCtx.fill();
    viewCtx.stroke();
  };

  // Left face: b00-b01-t01-t00
  drawPoly([p.b00, p.b01, p.t01, p.t00]);
  // Right face
  drawPoly([p.b10, p.b11, p.t11, p.t10]);
  // Front face (y0): b00-b10-t10-t00
  drawPoly([p.b00, p.b10, p.t10, p.t00]);

  // Top
  drawPoly([p.t00, p.t10, p.t11, p.t01]);
  viewCtx.restore();
}

function _rectCorners(r) {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
}

function _closestPointOnSegment(p, a, b) {
  const ab = _sub(b, a);
  const ap = _sub(p, a);
  const denom = _dot(ab, ab);
  if (denom <= 1e-6) return { q: { x: a.x, y: a.y }, t: 0 };
  let t = _dot(ap, ab) / denom;
  t = clamp(t, 0, 1);
  return { q: _add(a, _mul(ab, t)), t };
}

function _closestPointOnRectBoundary(p, r) {
  const tl = { x: r.x, y: r.y };
  const tr = { x: r.x + r.w, y: r.y };
  const br = { x: r.x + r.w, y: r.y + r.h };
  const bl = { x: r.x, y: r.y + r.h };

  const c0 = _closestPointOnSegment(p, tl, tr).q;
  const c1 = _closestPointOnSegment(p, tr, br).q;
  const c2 = _closestPointOnSegment(p, br, bl).q;
  const c3 = _closestPointOnSegment(p, bl, tl).q;

  const d0 = dist(p, c0);
  const d1 = dist(p, c1);
  const d2 = dist(p, c2);
  const d3 = dist(p, c3);

  let best = c0;
  let bestD = d0;
  if (d1 < bestD) {
    best = c1;
    bestD = d1;
  }
  if (d2 < bestD) {
    best = c2;
    bestD = d2;
  }
  if (d3 < bestD) {
    best = c3;
    bestD = d3;
  }
  return best;
}

function _hitCorner(p, corners, rPx) {
  for (let i = 0; i < corners.length; i++) {
    if (dist(p, corners[i]) <= rPx) return i;
  }
  return -1;
}

function _pointInRect(p, r) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function _drawFloorAligner() {
  // Demo removed: keep section as a placeholder but don't render fake boxes.
  viewCtx.save();
  viewCtx.clearRect(0, 0, viewCanvas.width, viewCanvas.height);
  viewCtx.fillStyle = '#f7f7f7';
  viewCtx.fillRect(0, 0, viewCanvas.width, viewCanvas.height);
  viewCtx.fillStyle = '#333';
  viewCtx.font = '14px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
  viewCtx.fillText('Aligner is not implemented yet.', 24, 32);
  viewCtx.restore();
  return;

  const splitX = _floorAlignerPaneSplitX();

  viewCtx.save();
  viewCtx.clearRect(0, 0, viewCanvas.width, viewCanvas.height);
  viewCtx.fillStyle = '#f7f7f7';
  viewCtx.fillRect(0, 0, viewCanvas.width, viewCanvas.height);

  if (floorAlignerLayout === 'split') {
    // Divider
    viewCtx.strokeStyle = '#ddd';
    viewCtx.lineWidth = 2;
    viewCtx.beginPath();
    viewCtx.moveTo(splitX + 0.5, 0);
    viewCtx.lineTo(splitX + 0.5, viewCanvas.height);
    viewCtx.stroke();
  }

  if (floorAlignerLayout === 'split') {
    // 2D pane (left)
    viewCtx.save();
    viewCtx.beginPath();
    viewCtx.rect(0, 0, splitX, viewCanvas.height);
    viewCtx.clip();

    // Base (ground floor)
    viewCtx.fillStyle = '#e6e6e6';
    viewCtx.strokeStyle = '#333';
    viewCtx.lineWidth = 3;
    viewCtx.fillRect(FLOOR_ALIGNER.base.x, FLOOR_ALIGNER.base.y, FLOOR_ALIGNER.base.w, FLOOR_ALIGNER.base.h);
    viewCtx.strokeRect(FLOOR_ALIGNER.base.x, FLOOR_ALIGNER.base.y, FLOOR_ALIGNER.base.w, FLOOR_ALIGNER.base.h);

    // Upper (second floor)
    viewCtx.fillStyle = `rgba(0, 120, 255, ${FLOOR_ALIGNER.upperAlpha})`;
    viewCtx.strokeStyle = 'rgba(0, 120, 255, 0.95)';
    viewCtx.lineWidth = 3;
    viewCtx.fillRect(FLOOR_ALIGNER.upper.x, FLOOR_ALIGNER.upper.y, FLOOR_ALIGNER.upper.w, FLOOR_ALIGNER.upper.h);
    viewCtx.strokeRect(FLOOR_ALIGNER.upper.x, FLOOR_ALIGNER.upper.y, FLOOR_ALIGNER.upper.w, FLOOR_ALIGNER.upper.h);

    // Corner handles
    const corners = _rectCorners(FLOOR_ALIGNER.upper);
    viewCtx.fillStyle = 'rgba(0, 120, 255, 0.95)';
    for (const c of corners) {
      viewCtx.fillRect(c.x - 6, c.y - 6, 12, 12);
    }

    // Labels
    viewCtx.fillStyle = '#111';
    viewCtx.font = '14px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
    viewCtx.fillText('2D Align', 12, 22);
    viewCtx.restore();
  }

  // 3D pane (right or full)
  viewCtx.save();
  const paneX = floorAlignerLayout === 'split' ? splitX : 0;
  const paneW = floorAlignerLayout === 'split' ? viewCanvas.width - splitX : viewCanvas.width;
  viewCtx.beginPath();
  viewCtx.rect(paneX, 0, paneW, viewCanvas.height);
  viewCtx.clip();

  viewCtx.fillStyle = '#111';
  viewCtx.font = '14px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
  viewCtx.fillText('3D Preview', paneX + 12, 22);

  // Center the 3D model within the pane.
  const baseM = _rectToMeters(FLOOR_ALIGNER.base);
  const upperM = _rectToMeters(FLOOR_ALIGNER.upper);
  const cx = paneX + paneW * 0.55;
  const cy = viewCanvas.height * 0.8;

  // Choose origins so XY shifts feel stable.
  const originX = cx;
  const originY = cy;
  const z0 = 0;
  const z1 = FLOOR_ALIGNER.groundH_m;
  const z2 = z1 + FLOOR_ALIGNER.upperH_m;

  // Draw ground volume then upper volume.
  _drawIsoBox(baseM, z0, z1, originX, originY, 'rgba(120,120,120,0.22)', 'rgba(60,60,60,0.9)');
  _drawIsoBox(upperM, z1, z2, originX, originY, 'rgba(0,120,255,0.20)', 'rgba(0,120,255,0.95)');

  viewCtx.restore();
  viewCtx.restore();
}

function _enterElevationsView() {
  elevationsViewActive = true;

  // Elevations is a Project v1 editor/view; ensure we have a project and walls.
  _ensureProjectV1ForImage();
  _syncManualWallsIntoActiveFloor();

  const W = 1300;
  const H = 900;
  viewCanvas.width = W;
  viewCanvas.height = H;
  maskCanvas.width = W;
  maskCanvas.height = H;
  cursorCanvas.width = W;
  cursorCanvas.height = H;

  viewCanvas.style.width = 'min(1200px, 100%)';
  viewCanvas.style.height = 'auto';
  maskCanvas.style.width = viewCanvas.style.width;
  maskCanvas.style.height = viewCanvas.style.height;
  cursorCanvas.style.width = viewCanvas.style.width;
  cursorCanvas.style.height = viewCanvas.style.height;

  emptyState.hidden = true;
  canvasWrap.hidden = false;

  if (_prevElevMaskOpacity == null) _prevElevMaskOpacity = maskCanvas.style.opacity;
  if (_prevElevCursorOpacity == null) _prevElevCursorOpacity = cursorCanvas.style.opacity;
  if (_prevElevMaskCursor == null) _prevElevMaskCursor = maskCanvas.style.cursor;
  maskCanvas.style.opacity = '0';
  cursorCanvas.style.opacity = '0';
  maskCanvas.style.cursor = 'pointer';

  btnClear.disabled = true;
  btnSave.disabled = true;
  if (btnLoadRun) btnLoadRun.disabled = true;
  if (btnSaveOpenings) btnSaveOpenings.disabled = true;

  sizeText.textContent = 'Elevations: click label to set photo; drag handles to edit heights; placement comes from Floor plan';
  setModeStatus('');
  _drawElevationsView();
}

function _elevPickHit(cache, p) {
  if (!cache) return null;
  const tol = 6;

  // Openings first.
  if (Array.isArray(cache.items)) {
    for (let i = cache.items.length - 1; i >= 0; i--) {
      const it = cache.items[i];
      if (!it || it.type !== 'opening') continue;
      const r = it.rect;
      if (!r) continue;
      const inRect = p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
      const th = it.topHandle;
      const bh = it.bottomHandle;
      const inTop = th && p.x >= th.x && p.x <= th.x + th.s && p.y >= th.y && p.y <= th.y + th.s;
      const inBot = bh && p.x >= bh.x && p.x <= bh.x + bh.s && p.y >= bh.y && p.y <= bh.y + bh.s;
      if (inTop) return { type: 'opening', side: cache.side, floorId: it.floorId, openingId: it.openingId, handle: 'top' };
      if (inBot) return { type: 'opening', side: cache.side, floorId: it.floorId, openingId: it.openingId, handle: 'bottom' };
      if (inRect) return { type: 'opening', side: cache.side, floorId: it.floorId, openingId: it.openingId, handle: 'body' };
    }
  }

  // Story-top lines.
  if (Array.isArray(cache.storyLines)) {
    for (const l of cache.storyLines) {
      if (!l || (l.type !== 'storyTop' && l.type !== 'ridgeTop')) continue;
      if (p.x < l.x0 || p.x > l.x1) continue;
      if (Math.abs(p.y - l.y) <= tol) return { type: l.type, side: cache.side, floorId: l.floorId };
    }
  }

  return null;
}

function _exitElevationsView() {
  if (!elevationsViewActive) return;
  elevationsViewActive = false;

  if (_prevElevMaskOpacity != null) maskCanvas.style.opacity = _prevElevMaskOpacity;
  if (_prevElevCursorOpacity != null) cursorCanvas.style.opacity = _prevElevCursorOpacity;
  if (_prevElevMaskCursor != null) maskCanvas.style.cursor = _prevElevMaskCursor;
  _prevElevMaskOpacity = null;
  _prevElevCursorOpacity = null;
  _prevElevMaskCursor = null;

  if (!imagePath) {
    canvasWrap.hidden = true;
    emptyState.hidden = false;
    sizeText.textContent = '';
    setStatus('Idle');
  } else {
    btnClear.disabled = false;
    btnSave.disabled = false;
    if (btnLoadRun) btnLoadRun.disabled = false;
    if (btnSaveOpenings) btnSaveOpenings.disabled = true;
    clearCursorOverlay();
    drawBaseImage();
    setModeStatus();
  }
}

const ELEV_SIDES = ['north', 'east', 'south', 'west'];
const ELEV_SIDE_LABEL = {
  north: 'North',
  east: 'East',
  south: 'South',
  west: 'West',
};

let _elevTiles = null;
const _elevImageCache = new Map();

const ELEV_LABEL_H = 28;
const ELEV_HANDLE_SIZE = 8;

let elevActiveSide = 'north';
let elevSelection = null; // { type:'opening'|'storyTop'|'ridgeTop', side, floorId, openingId, handle? }
let elevDrag = null;

let roofRidgeDrag = null; // { floorId, idx, startPt:{x,y} }
let roofFlatDrag = null; // { floorId, startPx:{x,y}, curPx:{x,y} }

import { pointInPolygonOrOnEdge } from './roof/roof_geom.js';

function _activeFloorRawProject() {
  const raw = project3d?._rawProject;
  if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) return null;
  return _activeFloorFromRaw(raw);
}

function _ensureActiveFloorRoof() {
  const f = _activeFloorRawProject();
  if (!f) return null;
  return ensureFloorRoof(f);
}

function _ridgePtsPxForFloor(f, pxPerM) {
  const ptsM = getFloorRidgePolylineMeters(f);
  return ptsM.map((p) => ({ x: p[0] * pxPerM, y: p[1] * pxPerM }));
}

function _setRidgePtsPxForFloor(f, pxPerM, ptsPx) {
  if (!f) return false;
  const ptsM = (ptsPx || []).map((p) => [Number(p.x) / pxPerM, Number(p.y) / pxPerM]);
  return setFloorRidgePolylineMeters(f, ptsM);
}

function _pickRidgePointIdx(ptsPx, p, tol = 10) {
  if (!Array.isArray(ptsPx)) return -1;
  for (let i = ptsPx.length - 1; i >= 0; i--) {
    const q = ptsPx[i];
    if (!q) continue;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    if (dx * dx + dy * dy <= tol * tol) return i;
  }
  return -1;
}

function _drawRoofRidgeOverlay() {
  if (!imagePath) return;
  const raw = project3d?._rawProject;
  if (!raw) return;
  const f = _activeFloorFromRaw(raw);
  if (!f) return;

  const pxPerM = _pxPerMFromWalls();
  const pts = _ridgePtsPxForFloor(f, pxPerM);
  if (pts.length < 1) return;

  cursorCtx.save();
  cursorCtx.globalCompositeOperation = 'source-over';
  cursorCtx.lineWidth = 3;
  cursorCtx.strokeStyle = 'rgba(255, 140, 0, 0.95)';
  cursorCtx.fillStyle = 'rgba(255, 140, 0, 0.95)';

  if (pts.length >= 2) {
    cursorCtx.beginPath();
    cursorCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) cursorCtx.lineTo(pts[i].x, pts[i].y);
    cursorCtx.stroke();
  }

  const showHandles = mode?.value === 'roof_ridge';
  if (showHandles) {
    for (const p of pts) {
      cursorCtx.beginPath();
      cursorCtx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      cursorCtx.fill();
      cursorCtx.save();
      cursorCtx.strokeStyle = 'rgba(0,0,0,0.55)';
      cursorCtx.lineWidth = 1;
      cursorCtx.stroke();
      cursorCtx.restore();
    }
  }

  cursorCtx.restore();
}

function _getFlatRoofRectsMetersForFloor(f) {
  const roof = ensureFloorRoof(f);
  const rects = Array.isArray(roof?.flat_rects_m) ? roof.flat_rects_m : [];
  const out = [];
  for (const r of rects) {
    const x0 = Number(r?.x0);
    const y0 = Number(r?.y0);
    const x1 = Number(r?.x1);
    const y1 = Number(r?.y1);
    if (![x0, y0, x1, y1].every(Number.isFinite)) continue;
    out.push({ x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) });
  }
  return out;
}

function _setFlatRoofRectsMetersForFloor(f, rects) {
  const roof = ensureFloorRoof(f);
  if (!roof) return false;
  if (!Array.isArray(rects)) {
    roof.flat_rects_m = [];
    return true;
  }
  roof.flat_rects_m = rects
    .map((r) => ({
      x0: Math.min(Number(r?.x0), Number(r?.x1)),
      y0: Math.min(Number(r?.y0), Number(r?.y1)),
      x1: Math.max(Number(r?.x0), Number(r?.x1)),
      y1: Math.max(Number(r?.y0), Number(r?.y1)),
    }))
    .filter((r) => [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite));
  return true;
}

function _rectUnionCellsAxisAligned(rects) {
  // Decompose the union of axis-aligned rectangles into a set of non-overlapping rectangles.
  // Used for UI overlay so overlapping painted boxes render as one region.
  if (!Array.isArray(rects) || rects.length === 0) return [];

  const xs = [];
  for (const r of rects) {
    if (!r) continue;
    const x0 = Number(r.x0);
    const x1 = Number(r.x1);
    const y0 = Number(r.y0);
    const y1 = Number(r.y1);
    if (![x0, x1, y0, y1].every(Number.isFinite)) continue;
    const a = Math.min(x0, x1);
    const b = Math.max(x0, x1);
    if (b - a <= 1e-9) continue;
    xs.push(a, b);
  }
  if (xs.length < 2) return [];
  xs.sort((a, b) => a - b);

  const uniqX = [];
  for (const x of xs) {
    if (!uniqX.length || Math.abs(x - uniqX[uniqX.length - 1]) > 1e-9) uniqX.push(x);
  }
  if (uniqX.length < 2) return [];

  const cells = [];
  for (let i = 0; i < uniqX.length - 1; i++) {
    const xL = uniqX[i];
    const xR = uniqX[i + 1];
    if (xR - xL <= 1e-9) continue;

    const ys = [];
    for (const r of rects) {
      if (!r) continue;
      const rx0 = Math.min(Number(r.x0), Number(r.x1));
      const rx1 = Math.max(Number(r.x0), Number(r.x1));
      const ry0 = Math.min(Number(r.y0), Number(r.y1));
      const ry1 = Math.max(Number(r.y0), Number(r.y1));
      if (![rx0, rx1, ry0, ry1].every(Number.isFinite)) continue;
      if (rx1 - rx0 <= 1e-9 || ry1 - ry0 <= 1e-9) continue;
      if (!(rx0 < xR - 1e-12 && rx1 > xL + 1e-12)) continue;
      ys.push([ry0, ry1]);
    }
    if (!ys.length) continue;

    ys.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const seg of ys) {
      const y0 = seg[0];
      const y1 = seg[1];
      if (!merged.length) {
        merged.push([y0, y1]);
      } else {
        const last = merged[merged.length - 1];
        if (y0 <= last[1] + 1e-12) last[1] = Math.max(last[1], y1);
        else merged.push([y0, y1]);
      }
    }

    for (const m of merged) {
      const y0 = m[0];
      const y1 = m[1];
      if (y1 - y0 <= 1e-9) continue;
      cells.push({ x0: xL, y0, x1: xR, y1 });
    }
  }
  return cells;
}

function _drawRoofFlatOverlay() {
  if (!imagePath) return;
  const raw = project3d?._rawProject;
  if (!raw) return;
  const f = _activeFloorFromRaw(raw);
  if (!f) return;

  const pxPerM = _pxPerMFromWalls();
  const rects = _getFlatRoofRectsMetersForFloor(f);
  const mergedRects = _rectUnionCellsAxisAligned(rects);
  const drawRects = mergedRects.length ? mergedRects : rects;

  const fmt = (v) => {
    // stable-ish key for float coordinates
    return Number(v).toFixed(6);
  };

  const addEdge = (edgeMap, ax, ay, bx, by) => {
    const a = `${fmt(ax)},${fmt(ay)}`;
    const b = `${fmt(bx)},${fmt(by)}`;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    edgeMap.set(key, (edgeMap.get(key) || 0) + 1);
  };

  cursorCtx.save();
  cursorCtx.globalCompositeOperation = 'source-over';
  cursorCtx.lineWidth = 2;
  cursorCtx.strokeStyle = 'rgba(0, 120, 255, 0.85)';
  cursorCtx.fillStyle = 'rgba(0, 120, 255, 0.18)';

  // Fill as solid blocks (no strokes per-cell to avoid interior seam lines).
  // Then compute and stroke only the outer boundary.
  const edgeMap = new Map();

  for (const r of drawRects) {
    // Snap to pixel grid to avoid anti-aliased seams between adjacent fills.
    const x0 = Math.round(r.x0 * pxPerM);
    const y0 = Math.round(r.y0 * pxPerM);
    const x1 = Math.round(r.x1 * pxPerM);
    const y1 = Math.round(r.y1 * pxPerM);
    const w = x1 - x0;
    const h = y1 - y0;
    if (![x0, y0, x1, y1, w, h].every(Number.isFinite)) continue;
    if (w <= 0 || h <= 0) continue;

    cursorCtx.fillRect(x0, y0, w, h);

    addEdge(edgeMap, x0, y0, x1, y0);
    addEdge(edgeMap, x1, y0, x1, y1);
    addEdge(edgeMap, x1, y1, x0, y1);
    addEdge(edgeMap, x0, y1, x0, y0);
  }

  // Extract boundary edges (those that are not shared by 2 cells).
  const edges = [];
  for (const [key, count] of edgeMap.entries()) {
    if ((count % 2) !== 1) continue;
    const parts = key.split('|');
    if (parts.length !== 2) continue;
    const [ax, ay] = parts[0].split(',').map(Number);
    const [bx, by] = parts[1].split(',').map(Number);
    if (![ax, ay, bx, by].every(Number.isFinite)) continue;
    edges.push({ a: { x: ax, y: ay }, b: { x: bx, y: by }, key });
  }

  // Build adjacency for boundary tracing.
  const adj = new Map();
  const pKey = (p) => `${fmt(p.x)},${fmt(p.y)}`;
  const addAdj = (pk, ek) => {
    if (!adj.has(pk)) adj.set(pk, []);
    adj.get(pk).push(ek);
  };
  for (const e of edges) {
    addAdj(pKey(e.a), e.key);
    addAdj(pKey(e.b), e.key);
  }

  const edgeByKey = new Map(edges.map((e) => [e.key, e]));
  const used = new Set();

  const traceLoop = (startEdgeKey) => {
    const first = edgeByKey.get(startEdgeKey);
    if (!first) return null;
    used.add(startEdgeKey);
    const path = [first.a, first.b];
    let prev = first.a;
    let cur = first.b;

    // Walk until we return to the start point.
    let guard = 0;
    while (guard++ < 100000) {
      const curKey = pKey(cur);
      const list = adj.get(curKey) || [];
      let nextEdgeKey = null;
      for (const ek of list) {
        if (used.has(ek)) continue;
        const e = edgeByKey.get(ek);
        if (!e) continue;
        const a = pKey(e.a);
        const b = pKey(e.b);
        const prevKey = pKey(prev);
        // Choose edge that continues from cur and doesn't go back to prev.
        if (a === curKey && b !== prevKey) {
          nextEdgeKey = ek;
          break;
        }
        if (b === curKey && a !== prevKey) {
          nextEdgeKey = ek;
          break;
        }
      }

      // If we can't find a non-backtracking edge, allow backtracking as last resort.
      if (!nextEdgeKey) {
        for (const ek of list) {
          if (used.has(ek)) continue;
          nextEdgeKey = ek;
          break;
        }
      }

      if (!nextEdgeKey) break;
      const e = edgeByKey.get(nextEdgeKey);
      used.add(nextEdgeKey);
      const next = pKey(e.a) === curKey ? e.b : e.a;
      prev = cur;
      cur = next;
      path.push(cur);
      if (pKey(cur) === pKey(path[0])) return path;
    }
    return null;
  };

  // Trace and stroke all boundary loops.
  cursorCtx.save();
  cursorCtx.beginPath();
  for (const e of edges) {
    if (used.has(e.key)) continue;
    const loop = traceLoop(e.key);
    if (!loop || loop.length < 3) continue;
    cursorCtx.moveTo(loop[0].x, loop[0].y);
    for (let i = 1; i < loop.length; i++) cursorCtx.lineTo(loop[i].x, loop[i].y);
    cursorCtx.closePath();
  }
  cursorCtx.stroke();
  cursorCtx.restore();

  // Drag preview
  if (roofFlatDrag && roofFlatDrag.curPx && roofFlatDrag.startPx) {
    const x0 = roofFlatDrag.startPx.x;
    const y0 = roofFlatDrag.startPx.y;
    const x1 = roofFlatDrag.curPx.x;
    const y1 = roofFlatDrag.curPx.y;
    const x = Math.min(x0, x1);
    const y = Math.min(y0, y1);
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    cursorCtx.save();
    cursorCtx.setLineDash([6, 4]);
    cursorCtx.strokeStyle = 'rgba(0, 120, 255, 0.95)';
    cursorCtx.fillStyle = 'rgba(0, 120, 255, 0.10)';
    cursorCtx.fillRect(x, y, w, h);
    cursorCtx.strokeRect(x, y, w, h);
    cursorCtx.restore();
  }

  cursorCtx.restore();
}

// side -> { tile, inner, U,V, invU, invV, items:[], storyLines:[] }
const _elevRenderCache = new Map();

function _computeElevationTiles() {
  const pad = 28;
  const gap = 18;
  const w = (viewCanvas.width - pad * 2 - gap) / 2;
  const h = (viewCanvas.height - pad * 2 - gap) / 2;
  _elevTiles = [
    { side: 'north', name: 'North', x: pad, y: pad, w, h },
    { side: 'east', name: 'East', x: pad + w + gap, y: pad, w, h },
    { side: 'south', name: 'South', x: pad, y: pad + h + gap, w, h },
    { side: 'west', name: 'West', x: pad + w + gap, y: pad + h + gap, w, h },
  ];
  return _elevTiles;
}

function _pickElevationTile(p) {
  const tiles = _elevTiles || _computeElevationTiles();
  for (const t of tiles) {
    if (p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) return t;
  }
  return null;
}

function _drawImageContain(ctx, img, x, y, w, h) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const s = Math.min(w / iw, h / ih);
  const dw = iw * s;
  const dh = ih * s;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function _getOrLoadElevationImage(path) {
  if (!path || typeof path !== 'string') return null;
  const cached = _elevImageCache.get(path);
  if (cached?.status === 'loaded') return cached.img;
  if (cached?.status === 'loading') return null;
  const img = new Image();
  _elevImageCache.set(path, { status: 'loading', img });
  img.onload = () => {
    _elevImageCache.set(path, { status: 'loaded', img });
    if (elevationsViewActive) _drawElevationsView();
  };
  img.onerror = () => {
    _elevImageCache.set(path, { status: 'error', img: null });
    if (elevationsViewActive) _drawElevationsView();
  };
  try {
    img.src = window.api?.toFileUrl ? window.api.toFileUrl(path) : path;
  } catch {
    img.src = path;
  }
  return null;
}

function _ensureProjectElevation(rawProject, side) {
  if (!rawProject || typeof rawProject !== 'object') return null;
  if (!Array.isArray(rawProject.elevations)) rawProject.elevations = [];
  let e = rawProject.elevations.find((x) => x && x.side === side);
  if (!e) {
    e = { id: `e_${side}`, side };
    rawProject.elevations.push(e);
  }
  return e;
}

function _projectBoundsAllFloors(rawProject) {
  if (!rawProject || !Array.isArray(rawProject.floors)) return null;
  let xMin = Infinity,
    xMax = -Infinity,
    yMin = Infinity,
    yMax = -Infinity;
  let vMax = 0;
  for (const f of rawProject.floors) {
    const b = _boundsFromFloorFloorplan(f);
    if (!b) continue;
    xMin = Math.min(xMin, b.xMin);
    xMax = Math.max(xMax, b.xMax);
    yMin = Math.min(yMin, b.yMin);
    yMax = Math.max(yMax, b.yMax);
    const top = Number(f?.z0_m ?? 0) + Number(f?.story_height_m ?? 0);
    if (Number.isFinite(top)) vMax = Math.max(vMax, top);
  }
  if (![xMin, xMax, yMin, yMax].every((v) => Number.isFinite(v))) return null;
  return { xMin, xMax, yMin, yMax, vMax };
}

function _elevActiveFloor(rawProject) {
  if (!rawProject || !Array.isArray(rawProject.floors) || !rawProject.floors.length) return null;
  if (typeof activeFloorId === 'string') {
    const f = rawProject.floors.find((x) => x && x.id === activeFloorId);
    if (f) return f;
  }
  return rawProject.floors[0];
}

function _elevTopFloor(rawProject) {
  if (!rawProject || !Array.isArray(rawProject.floors) || !rawProject.floors.length) return null;
  let best = rawProject.floors[0];
  let bestTop = -Infinity;
  for (const f of rawProject.floors) {
    const z0 = Number(f?.z0_m ?? 0);
    const h = Number(f?.story_height_m ?? 0);
    const top = z0 + h;
    if (Number.isFinite(top) && top > bestTop) {
      bestTop = top;
      best = f;
    }
  }
  return best;
}

function _elevGetFloorById(rawProject, floorId) {
  if (!rawProject || !Array.isArray(rawProject.floors)) return null;
  return rawProject.floors.find((x) => x && x.id === floorId) || null;
}

function _elevDeleteOpening(rawProject, floorId, openingId) {
  const f = _elevGetFloorById(rawProject, floorId);
  if (!f || !Array.isArray(f.openings)) return false;
  const before = f.openings.length;
  f.openings = f.openings.filter((o) => o && o.id !== openingId);
  return f.openings.length !== before;
}

function _elevWallSideForWallOnBounds(wall, bounds, eps = 1e-3) {
  if (!wall || !bounds) return null;
  const ax = Array.isArray(wall.a) ? Number(wall.a[0]) : NaN;
  const ay = Array.isArray(wall.a) ? Number(wall.a[1]) : NaN;
  const bx = Array.isArray(wall.b) ? Number(wall.b[0]) : NaN;
  const by = Array.isArray(wall.b) ? Number(wall.b[1]) : NaN;
  if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) return null;
  const isH = Math.abs(by - ay) <= eps && Math.abs(bx - ax) > eps;
  const isV = Math.abs(bx - ax) <= eps && Math.abs(by - ay) > eps;
  if (isH) {
    if (Math.abs(ay - bounds.yMin) <= eps && Math.abs(by - bounds.yMin) <= eps) return 'south';
    if (Math.abs(ay - bounds.yMax) <= eps && Math.abs(by - bounds.yMax) <= eps) return 'north';
  }
  if (isV) {
    if (Math.abs(ax - bounds.xMin) <= eps && Math.abs(bx - bounds.xMin) <= eps) return 'west';
    if (Math.abs(ax - bounds.xMax) <= eps && Math.abs(bx - bounds.xMax) <= eps) return 'east';
  }
  return null;
}

function _elevFindExteriorWallForSide(floor, side, u0, u1) {
  const b = _boundsFromFloorFloorplan(floor);
  if (!b || !Array.isArray(floor?.walls)) return null;
  const lo = Math.min(u0, u1);
  const hi = Math.max(u0, u1);
  let best = null;
  let bestOverlap = 0;
  for (const w of floor.walls) {
    if (!w || typeof w.id !== 'string') continue;
    const ws = _elevWallSideForWallOnBounds(w, b);
    if (ws !== side) continue;
    const ax = Array.isArray(w.a) ? Number(w.a[0]) : NaN;
    const ay = Array.isArray(w.a) ? Number(w.a[1]) : NaN;
    const bx = Array.isArray(w.b) ? Number(w.b[0]) : NaN;
    const by = Array.isArray(w.b) ? Number(w.b[1]) : NaN;
    if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;

    const wallU0 = side === 'east' || side === 'west' ? Math.min(ay, by) : Math.min(ax, bx);
    const wallU1 = side === 'east' || side === 'west' ? Math.max(ay, by) : Math.max(ax, bx);
    const overlap = Math.max(0, Math.min(hi, wallU1) - Math.max(lo, wallU0));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = w;
    }
  }
  return best;
}

function _elevEnsureUniqueOpeningId(floor, prefix = 'o') {
  const existing = new Set(Array.isArray(floor?.openings) ? floor.openings.map((o) => o?.id).filter(Boolean) : []);
  for (let i = 0; i < 9999; i++) {
    const id = `${prefix}${i}`;
    if (!existing.has(id)) return id;
  }
  return `${prefix}${Date.now()}`;
}

function _elevApplyOpeningFromUV(floor, opening, side, u0, u1, v0Abs, v1Abs) {
  const b = _boundsFromFloorFloorplan(floor);
  if (!b) return false;

  const loU = Math.min(u0, u1);
  const hiU = Math.max(u0, u1);

  const z0 = Number(floor.z0_m ?? 0);
  let v0 = Math.min(v0Abs, v1Abs);
  let v1 = Math.max(v0Abs, v1Abs);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return false;

  // Clamp a bit so it stays within plausible story range.
  const top = z0 + Number(floor.story_height_m ?? 2.7);
  if (Number.isFinite(top)) {
    v0 = Math.max(z0, Math.min(v0, top));
    v1 = Math.max(z0, Math.min(v1, top));
  }

  // Plan coords on the boundary line.
  const xConst = side === 'west' ? b.xMin : side === 'east' ? b.xMax : null;
  const yConst = side === 'south' ? b.yMin : side === 'north' ? b.yMax : null;

  if (side === 'north' || side === 'south') {
    opening.a = [loU, yConst];
    opening.b = [hiU, yConst];
  } else {
    opening.a = [xConst, loU];
    opening.b = [xConst, hiU];
  }

  const kind = opening.kind === 'door' ? 'door' : 'window';
  if (kind === 'door') {
    // Door bottom locked to floor.
    opening.height_m = Math.max(0.5, v1 - z0);
  } else {
    const sill = Math.max(0, v0 - z0);
    let head = Math.max(sill + 0.2, v1 - z0);
    // Avoid tiny windows.
    if (head - sill < 0.4) head = sill + 0.9;
    opening.sill_m = sill;
    opening.head_m = head;
  }

  return true;
}

function _elevApplyOpeningHeightsOnly(floor, opening, v0Abs, v1Abs) {
  if (!floor || !opening) return false;
  const z0 = Number(floor.z0_m ?? 0);

  let v0 = Math.min(v0Abs, v1Abs);
  let v1 = Math.max(v0Abs, v1Abs);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return false;

  // Clamp to story range.
  const top = z0 + Number(floor.story_height_m ?? 2.7);
  if (Number.isFinite(top)) {
    v0 = Math.max(z0, Math.min(v0, top));
    v1 = Math.max(z0, Math.min(v1, top));
  }

  if (opening.kind === 'door') {
    opening.height_m = Math.max(0.5, v1 - z0);
    return true;
  }

  const sill = Math.max(0, v0 - z0);
  let head = Math.max(sill + 0.2, v1 - z0);
  if (head - sill < 0.4) head = sill + 0.9;
  opening.sill_m = sill;
  opening.head_m = head;
  return true;
}

function _drawElevationOverlay(rawProject, side, x, y, w, h) {
  const pb = _projectBoundsAllFloors(rawProject);
  if (!pb) return;

  const labelH = 28;
  const pad = 14;
  const innerX = x + pad;
  const innerY = y + labelH + pad;
  const innerW = Math.max(1, w - pad * 2);
  const innerH = Math.max(1, h - labelH - pad * 2);

  const uMin = side === 'east' || side === 'west' ? pb.yMin : pb.xMin;
  const uMax = side === 'east' || side === 'west' ? pb.yMax : pb.xMax;
  const uSpan = Math.max(1e-6, uMax - uMin);

  // Elevations are an openings/story-height editor (vertical-only).
  let vMin = 0;
  let vMax = pb.vMax;

  const vSpan = Math.max(1e-6, vMax - vMin);
  const s = Math.min(innerW / uSpan, innerH / vSpan);
  const ox = innerX + (innerW - uSpan * s) / 2;
  const oy = innerY + (innerH - vSpan * s) / 2;

  const U = (u) => ox + (u - uMin) * s;
  const V = (v) => oy + innerH - (v - vMin) * s;
  const invU = (px) => uMin + (px - ox) / s;
  const invV = (py) => vMin + (oy + innerH - py) / s;

  const cache = {
    side,
    tile: { x, y, w, h },
    inner: { x: innerX, y: innerY, w: innerW, h: innerH },
    uMin,
    uMax,
    vMin,
    vMax,
    s,
    ox,
    oy,
    U,
    V,
    invU,
    invV,
    items: [],
    storyLines: [],
  };
  _elevRenderCache.set(side, cache);

  // Frame
  viewCtx.save();
  viewCtx.strokeStyle = '#ddd';
  viewCtx.lineWidth = 1;
  viewCtx.strokeRect(innerX, innerY, innerW, innerH);

  // Stories
  if (Array.isArray(rawProject.floors)) {
    for (const f of rawProject.floors) {
      const b = _boundsFromFloorFloorplan(f);
      if (!b) continue;
      const z0 = Number(f.z0_m ?? 0);
      const z1 = z0 + Number(f.story_height_m ?? 0);
      if (![z0, z1].every((v) => Number.isFinite(v))) continue;

      const fuMin = side === 'east' || side === 'west' ? b.yMin : b.xMin;
      const fuMax = side === 'east' || side === 'west' ? b.yMax : b.xMax;

      const x0 = U(Math.min(fuMin, fuMax));
      const x1 = U(Math.max(fuMin, fuMax));
      const y0 = V(z1);
      const y1 = V(z0);

      viewCtx.fillStyle = '#fff';
      viewCtx.strokeStyle = '#333';
      viewCtx.lineWidth = 2;
      viewCtx.fillRect(x0, y0, x1 - x0, y1 - y0);
      viewCtx.strokeRect(x0, y0, x1 - x0, y1 - y0);

      // Draggable story-top line
      const yTop = V(z1);
      viewCtx.save();
      viewCtx.setLineDash([5, 5]);
      viewCtx.strokeStyle = '#777';
      viewCtx.lineWidth = 1;
      viewCtx.beginPath();
      viewCtx.moveTo(x0, yTop);
      viewCtx.lineTo(x1, yTop);
      viewCtx.stroke();
      viewCtx.restore();

      cache.storyLines.push({ type: 'storyTop', side, floorId: f.id, x0, x1, y: yTop });
    }
  }

  // Roof ridge height (top floor only): vertical-only edit handle.
  const topFloor = _elevTopFloor(rawProject);
  if (topFloor && topFloor.roof) {
    const roof = ensureFloorRoof(topFloor);
    const ridgeAbs = Number(topFloor.z0_m ?? 0) + Number(roof?.ridge_y_m);
    if (Number.isFinite(ridgeAbs)) {
      const b = _boundsFromFloorFloorplan(topFloor);
      if (b) {
        const fuMin = side === 'east' || side === 'west' ? b.yMin : b.xMin;
        const fuMax = side === 'east' || side === 'west' ? b.yMax : b.xMax;
        const x0 = U(Math.min(fuMin, fuMax));
        const x1 = U(Math.max(fuMin, fuMax));
        const yR = V(ridgeAbs);

        viewCtx.save();
        viewCtx.setLineDash([8, 6]);
        viewCtx.strokeStyle = 'rgba(255, 140, 0, 0.95)';
        viewCtx.lineWidth = 2;
        viewCtx.beginPath();
        viewCtx.moveTo(x0, yR);
        viewCtx.lineTo(x1, yR);
        viewCtx.stroke();
        viewCtx.restore();

        cache.storyLines.push({ type: 'ridgeTop', side, floorId: topFloor.id, x0, x1, y: yR });
      }
    }
  }

  // Openings (axis-aligned exterior only)
  if (Array.isArray(rawProject.floors)) {
    for (const f of rawProject.floors) {
      const b = _boundsFromFloorFloorplan(f);
      if (!b) continue;

      const zBase = Number(f.z0_m ?? 0);
      const wallById = new Map();
      if (Array.isArray(f.walls)) {
        for (const wl of f.walls) if (wl && typeof wl.id === 'string') wallById.set(wl.id, wl);
      }
      if (!Array.isArray(f.openings)) continue;

      const eps = 1e-3;
      for (const o of f.openings) {
        const wl = wallById.get(o?.wall_id);
        if (!wl || !Array.isArray(o?.a) || !Array.isArray(o?.b)) continue;
        const ax = Number(o.a[0]);
        const ay = Number(o.a[1]);
        const bx = Number(o.b[0]);
        const by = Number(o.b[1]);
        if (![ax, ay, bx, by].every((v) => Number.isFinite(v))) continue;

        const wx0 = Array.isArray(wl.a) ? Number(wl.a[0]) : NaN;
        const wy0 = Array.isArray(wl.a) ? Number(wl.a[1]) : NaN;
        const wx1 = Array.isArray(wl.b) ? Number(wl.b[0]) : NaN;
        const wy1 = Array.isArray(wl.b) ? Number(wl.b[1]) : NaN;
        if (![wx0, wy0, wx1, wy1].every((v) => Number.isFinite(v))) continue;

        const isH = Math.abs(wy1 - wy0) <= eps && Math.abs(wx1 - wx0) > eps;
        const isV = Math.abs(wx1 - wx0) <= eps && Math.abs(wy1 - wy0) > eps;
        if (!isH && !isV) continue;

        let wallSide = null;
        if (isH) {
          if (Math.abs(wy0 - b.yMin) <= eps && Math.abs(wy1 - b.yMin) <= eps) wallSide = 'south';
          if (Math.abs(wy0 - b.yMax) <= eps && Math.abs(wy1 - b.yMax) <= eps) wallSide = 'north';
        } else if (isV) {
          if (Math.abs(wx0 - b.xMin) <= eps && Math.abs(wx1 - b.xMin) <= eps) wallSide = 'west';
          if (Math.abs(wx0 - b.xMax) <= eps && Math.abs(wx1 - b.xMax) <= eps) wallSide = 'east';
        }
        if (wallSide !== side) continue;

        const ou0 = side === 'east' || side === 'west' ? ay : ax;
        const ou1 = side === 'east' || side === 'west' ? by : bx;
        const u0 = Math.min(ou0, ou1);
        const u1 = Math.max(ou0, ou1);

        const kind = o.kind === 'door' ? 'door' : 'window';
        let v0 = zBase;
        let v1 = zBase + 2.1;
        if (kind === 'door') {
          const h0 = Number(o.height_m ?? 2.1);
          if (Number.isFinite(h0)) v1 = zBase + h0;
        } else {
          const sill = Number(o.sill_m ?? 0.9);
          const head = Number(o.head_m ?? 2.1);
          if (Number.isFinite(sill)) v0 = zBase + Math.max(0, sill);
          if (Number.isFinite(head)) v1 = zBase + head;
        }

        const rx0 = U(u0);
        const rx1 = U(u1);
        const ry0 = V(v1);
        const ry1 = V(v0);
        const rw = Math.max(1, rx1 - rx0);
        const rh = Math.max(1, ry1 - ry0);

        const isSelected =
          elevSelection &&
          elevSelection.type === 'opening' &&
          elevSelection.side === side &&
          elevSelection.floorId === f.id &&
          elevSelection.openingId === o.id;

        viewCtx.fillStyle = '#f7f7f7';
        viewCtx.strokeStyle = isSelected ? 'rgba(0,120,255,1)' : '#333';
        viewCtx.lineWidth = isSelected ? 3 : 2;
        viewCtx.fillRect(rx0, ry0, rw, rh);
        viewCtx.strokeRect(rx0, ry0, rw, rh);

        // Handles: top + bottom (bottom is still drawn for doors; dragging bottom does nothing).
        const hx = rx0 + rw * 0.5;
        const topH = { x: hx - ELEV_HANDLE_SIZE / 2, y: ry0 - ELEV_HANDLE_SIZE / 2, s: ELEV_HANDLE_SIZE };
        const botH = { x: hx - ELEV_HANDLE_SIZE / 2, y: ry0 + rh - ELEV_HANDLE_SIZE / 2, s: ELEV_HANDLE_SIZE };
        viewCtx.fillStyle = isSelected ? 'rgba(0,120,255,1)' : '#333';
        viewCtx.fillRect(topH.x, topH.y, topH.s, topH.s);
        viewCtx.fillRect(botH.x, botH.y, botH.s, botH.s);

        cache.items.push({
          type: 'opening',
          side,
          floorId: f.id,
          openingId: o.id,
          kind,
          u0,
          u1,
          v0,
          v1,
          rect: { x0: rx0, y0: ry0, x1: rx0 + rw, y1: ry0 + rh },
          topHandle: topH,
          bottomHandle: botH,
        });
      }
    }
  }

  viewCtx.restore();
}

function _drawElevationsView() {
  viewCtx.save();
  viewCtx.clearRect(0, 0, viewCanvas.width, viewCanvas.height);
  viewCtx.fillStyle = '#f7f7f7';
  viewCtx.fillRect(0, 0, viewCanvas.width, viewCanvas.height);

  const tiles = _computeElevationTiles();
  const raw = project3d?._rawProject;

  viewCtx.lineWidth = 2;
  viewCtx.strokeStyle = '#ddd';
  viewCtx.fillStyle = '#fff';
  viewCtx.font = '14px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';

  for (const t of tiles) {
    // Tile background
    viewCtx.fillStyle = '#fff';
    viewCtx.fillRect(t.x, t.y, t.w, t.h);
    viewCtx.strokeRect(t.x, t.y, t.w, t.h);

    // Label
    viewCtx.fillStyle = '#333';
    viewCtx.fillText(t.name, t.x + 10, t.y + 20);

    // Optional photo background
    const imgPath = raw?.elevations?.find((e) => e && e.side === t.side)?.image_path;
    if (imgPath) {
      const img = _getOrLoadElevationImage(imgPath);
      if (img) {
        viewCtx.save();
        // Keep photo inside tile, below label.
        const labelH = 28;
        viewCtx.beginPath();
        viewCtx.rect(t.x, t.y + labelH, t.w, t.h - labelH);
        viewCtx.clip();
        _drawImageContain(viewCtx, img, t.x, t.y + labelH, t.w, t.h - labelH);
        viewCtx.restore();
      }
    }

    // Generated elevation overlay
    if (raw && Array.isArray(raw.floors) && raw.floors.length) {
      _drawElevationOverlay(raw, t.side, t.x, t.y, t.w, t.h);

      // No add/move preview here; floor plan controls placement.
    } else {
      viewCtx.fillStyle = '#555';
      viewCtx.font = '12px system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
      viewCtx.fillText('Load a Project v1 JSON to render.', t.x + 10, t.y + 44);
    }
  }

  viewCtx.restore();
}

function _setActiveButton(stripEl, attr, value) {
  if (!stripEl) return;
  const btns = Array.from(stripEl.querySelectorAll('button'));
  for (const b of btns) {
    const on = b.getAttribute(attr) === value;
    if (on) b.classList.add('active');
    else b.classList.remove('active');
  }
}

function _syncStripsFromMode() {
  if (!mode) return;

  const tool = mode.value;
  const isFloorplanTool = ['walls', 'draw', 'erase', 'openings', 'edit_openings', 'roof_ridge', 'roof_flat'].includes(tool);

  if (tool === 'align_floors') activeSection = 'aligner';
  else if (tool === 'view3d') activeSection = 'view3d';
  else if (tool === 'elevations_view') activeSection = 'elevations';
  else activeSection = 'floorplan';

  _setActiveButton(sectionStrip, 'data-section', activeSection);
  _syncDockedUI();

  if (activeSection === 'floorplan' && isFloorplanTool) {
    lastFloorplanTool = tool;
    _setActiveButton(toolStrip, 'data-tool', tool);
  }
}

function _setToolMode(tool) {
  if (!mode) return;
  if (mode.value === tool) return;
  mode.value = tool;
  // Keep last floorplan tool for when user returns to Floor plan section.
  if (toolStrip && ['walls', 'draw', 'erase', 'openings', 'edit_openings', 'roof_ridge', 'roof_flat'].includes(tool)) {
    lastFloorplanTool = tool;
    _setActiveButton(toolStrip, 'data-tool', tool);
  }
  mode.dispatchEvent(new Event('change'));
}

function _setSection(section, floorplanToolOverride = null) {
  activeSection = section;
  _setActiveButton(sectionStrip, 'data-section', section);

  _syncDockedUI();

  const isFloorplan = section === 'floorplan';
  if (toolStrip) toolStrip.style.display = isFloorplan ? '' : 'none';

  if (section === 'floorplan') {
    _setToolMode(floorplanToolOverride || lastFloorplanTool || 'walls');
    return;
  }
  if (section === 'elevations') {
    _ensureProjectV1ForImage();
    _syncManualWallsIntoActiveFloor();
    _setToolMode('elevations_view');
    return;
  }
  if (section === 'aligner') {
    _setToolMode('align_floors');
    return;
  }
  if (section === 'view3d') {
    _setToolMode('view3d');
    return;
  }
}

if (sectionStrip) {
  sectionStrip.addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-section]');
    if (!btn) return;
    const section = btn.getAttribute('data-section');
    if (!section) return;
    _setSection(section);
  });
}

if (toolStrip) {
  toolStrip.addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-tool]');
    if (!btn) return;
    const tool = btn.getAttribute('data-tool');
    if (!tool) return;
    _setSection('floorplan', tool);
  });
}

// Initial strip state (in case restored mode differs from HTML defaults).
_syncStripsFromMode();

// Strip UI wiring
if (sectionStrip) {
  sectionStrip.addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-section]');
    if (!btn) return;
    _setSection(btn.getAttribute('data-section'));
  });
}

if (toolStrip) {
  toolStrip.addEventListener('click', (evt) => {
    const btn = evt.target.closest('button[data-tool]');
    if (!btn) return;

    // Tool strip is only meaningful in Floor plan section.
    activeSection = 'floorplan';
    _setActiveButton(sectionStrip, 'data-section', 'floorplan');
    toolStrip.style.display = '';
    _setToolMode(btn.getAttribute('data-tool'));
  });
}

// Initialize UI state from the hidden <select>.
_syncStripsFromMode();

function _enterFloorAlignerDemo() {
  floorAlignerActive = true;

  // If no image is loaded, create a synthetic canvas so the app is usable.
  const W = 1300;
  const H = 900;
  viewCanvas.width = W;
  viewCanvas.height = H;
  maskCanvas.width = W;
  maskCanvas.height = H;
  cursorCanvas.width = W;
  cursorCanvas.height = H;

  viewCanvas.style.width = 'min(1200px, 100%)';
  viewCanvas.style.height = 'auto';
  maskCanvas.style.width = viewCanvas.style.width;
  maskCanvas.style.height = viewCanvas.style.height;
  cursorCanvas.style.width = viewCanvas.style.width;
  cursorCanvas.style.height = viewCanvas.style.height;

  emptyState.hidden = true;
  canvasWrap.hidden = false;

  // Make the event-capturing canvas visually invisible.
  if (_prevMaskOpacity == null) _prevMaskOpacity = maskCanvas.style.opacity;
  if (_prevCursorOpacity == null) _prevCursorOpacity = cursorCanvas.style.opacity;
  if (_prevMaskCursor == null) _prevMaskCursor = maskCanvas.style.cursor;
  maskCanvas.style.opacity = '0';
  cursorCanvas.style.opacity = '0';
  maskCanvas.style.cursor = 'default';

  // Disable actions that don't make sense in demo mode.
  btnClear.disabled = true;
  btnSave.disabled = true;
  if (btnLoadRun) btnLoadRun.disabled = true;
  if (btnSaveOpenings) btnSaveOpenings.disabled = true;

  sizeText.textContent = `Floor aligner demo: 500px = 1m (2D left, 3D right)`;
  setModeStatus('drag overlay corner to base side');
  _drawFloorAligner();
}

function _exitFloorAlignerDemo() {
  if (!floorAlignerActive) return;
  floorAlignerActive = false;
  FLOOR_ALIGNER.drag = null;

  if (_prevMaskOpacity != null) maskCanvas.style.opacity = _prevMaskOpacity;
  if (_prevCursorOpacity != null) cursorCanvas.style.opacity = _prevCursorOpacity;
  if (_prevMaskCursor != null) maskCanvas.style.cursor = _prevMaskCursor;
  _prevMaskOpacity = null;
  _prevCursorOpacity = null;
  _prevMaskCursor = null;

  // If no real image is loaded, go back to empty.
  if (!imagePath) {
    canvasWrap.hidden = true;
    emptyState.hidden = false;
    sizeText.textContent = '';
    setStatus('Idle');
  } else {
    btnClear.disabled = false;
    btnSave.disabled = false;
    if (btnLoadRun) btnLoadRun.disabled = false;
    if (btnSaveOpenings) btnSaveOpenings.disabled = true;
    clearCursorOverlay();
    drawBaseImage();
    setModeStatus();
  }
}

function _floorAlignerPointerDown(p0, evt) {
  // Only interact in the 2D pane.
  if (!_floorAlignerIn2DPane(p0)) return false;
  const corners = _rectCorners(FLOOR_ALIGNER.upper);
  const hit = _hitCorner(p0, corners, 14);
  if (hit >= 0) {
    FLOOR_ALIGNER.drag = {
      kind: 'corner',
      cornerIndex: hit,
      startPt: { x: p0.x, y: p0.y },
      startRect: { x: FLOOR_ALIGNER.upper.x, y: FLOOR_ALIGNER.upper.y },
    };
    try {
      maskCanvas.setPointerCapture(evt.pointerId);
    } catch {}
    return true;
  }
  if (_pointInRect(p0, FLOOR_ALIGNER.upper)) {
    FLOOR_ALIGNER.drag = {
      kind: 'move',
      startPt: { x: p0.x, y: p0.y },
      startRect: { x: FLOOR_ALIGNER.upper.x, y: FLOOR_ALIGNER.upper.y },
    };
    try {
      maskCanvas.setPointerCapture(evt.pointerId);
    } catch {}
    return true;
  }
  return false;
}

function _floorAlignerPointerMove(p, evt) {
  if (!FLOOR_ALIGNER.drag) return false;
  if (FLOOR_ALIGNER.drag.kind === 'move') {
    const dx = p.x - FLOOR_ALIGNER.drag.startPt.x;
    const dy = p.y - FLOOR_ALIGNER.drag.startPt.y;
    FLOOR_ALIGNER.upper.x = Math.round(FLOOR_ALIGNER.drag.startRect.x + dx);
    FLOOR_ALIGNER.upper.y = Math.round(FLOOR_ALIGNER.drag.startRect.y + dy);
    _drawFloorAligner();
    return true;
  }
  if (FLOOR_ALIGNER.drag.kind === 'corner') {
    const corners = _rectCorners(FLOOR_ALIGNER.upper);
    const corner = corners[FLOOR_ALIGNER.drag.cornerIndex];
    const target = _closestPointOnRectBoundary(p, FLOOR_ALIGNER.base);
    const dx = target.x - corner.x;
    const dy = target.y - corner.y;
    FLOOR_ALIGNER.upper.x = Math.round(FLOOR_ALIGNER.upper.x + dx);
    FLOOR_ALIGNER.upper.y = Math.round(FLOOR_ALIGNER.upper.y + dy);
    _drawFloorAligner();
    return true;
  }
  return false;
}

function _floorAlignerPointerUp(evt) {
  if (!FLOOR_ALIGNER.drag) return false;
  FLOOR_ALIGNER.drag = null;
  try {
    maskCanvas.releasePointerCapture(evt.pointerId);
  } catch {}
  return true;
}

function _trimABForCaps(a, b, w, trimA, trimB) {
  const ww = Number(w || brush.value);
  const t = ww / 2;
  if ((!trimA && !trimB) || t <= 0) return { a, b };
  const u = _unitVec({ x: b.x - a.x, y: b.y - a.y });
  let aa = a;
  let bb = b;
  if (trimA) aa = { x: aa.x + u.x * t, y: aa.y + u.y * t };
  if (trimB) bb = { x: bb.x - u.x * t, y: bb.y - u.y * t };
  return { a: aa, b: bb };
}

function _strokeABForSegment(seg) {
  const c = _renderedCenterlineForSegment(seg || {});
  let a = c.a || seg?.a;
  let b = c.b || seg?.b;
  const w = Number(c.w || seg?.w || brush?.value || 22);

  if (seg && (seg.nodeA === false || seg.nodeB === false) && a && b) {
    const t = _trimABForCaps(a, b, w, seg.nodeA === false, seg.nodeB === false);
    a = t.a;
    b = t.b;
  }

  return { a, b, w };
}

function edgeLockLabel() {
  if (wallEdgeLockSide === 0) return 'M';
  return wallEdgeLockSide < 0 ? 'R' : 'L';
}

function quantizePoint(p) {
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

function binarizeCanvas(ctx, w, h) {
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  // Threshold fairly low because the source may have anti-aliased edges.
  const thr = 32;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // background is black; foreground is white-ish
    const v = (r + g + b) / 3;
    const on = v >= thr;
    data[i] = on ? 255 : 0;
    data[i + 1] = on ? 255 : 0;
    data[i + 2] = on ? 255 : 0;
    data[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

function renderWallsMaskTo(ctx, width, height) {
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, width, height);

  // Render from the stored segments rather than copying the on-screen canvas.
  // This avoids any artifacts from zooming, erasing, or partial alpha.
  for (const s of wallSegments) {
    const { a: aa, b: bb, w } = _strokeABForSegment(s);

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'white';
    ctx.lineWidth = w;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 10;
    ctx.beginPath();
    ctx.moveTo(aa.x, aa.y);
    ctx.lineTo(bb.x, bb.y);
    ctx.stroke();
    ctx.restore();

    // Stamp nodes (filled squares) at both ends.
    const ssz = Math.max(6, Math.round(w * 0.8));
    ctx.fillStyle = 'white';
    const nodeA = s.nodeA !== false;
    const nodeB = s.nodeB !== false;
    if (nodeA) ctx.fillRect(aa.x - ssz / 2, aa.y - ssz / 2, ssz, ssz);
    if (nodeB) ctx.fillRect(bb.x - ssz / 2, bb.y - ssz / 2, ssz, ssz);
  }

  ctx.restore();
}

function setStatus(msg) {
  statusText.textContent = msg;
}

function setModeStatus(extra) {
  const tool = mode?.value || 'unknown';
  if (tool === 'elevations_view') {
    setStatus(`Elevations: 4 sides (placeholders)${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'view3d') {
    setStatus(`3D view: preview only${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'align_floors') {
    setStatus(`Align floors: drag overlay corner to base side${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'walls') {
    const axis = wallLockAxis ? (wallLockAxis === 'h' ? 'H' : 'V') : '-';
    const t = wallTracing ? 'ON' : 'OFF';
    setStatus(`Walls(${t}): axis=${axis} edge=${edgeLockLabel()} (RMB=opening start/end)${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'openings') {
    setStatus(`Openings hint: LMB=paint RMB=erase${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'edit_openings') {
    setStatus(`Edit openings: drag=move along wall, drag handle=resize${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'roof_ridge') {
    setStatus(`Roof ridge: click=add point, drag=move point${extra ? ' | ' + extra : ''}`);
    return;
  }
  if (tool === 'roof_flat') {
    setStatus(`Flat roof: drag=paint rectangle (inside footprint), RMB=clear${extra ? ' | ' + extra : ''}`);
    return;
  }
  setStatus(`${tool === 'draw' ? 'Draw' : tool === 'erase' ? 'Erase' : tool}${extra ? ' | ' + extra : ''}`);
}

function setBrushLabel() {
  brushVal.textContent = String(brush.value);
}

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function _dot(a, b) {
  return a.x * b.x + a.y * b.y;
}

function _sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y };
}

function _add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y };
}

function _mul(a, s) {
  return { x: a.x * s, y: a.y * s };
}

function _len(v) {
  return Math.sqrt(v.x * v.x + v.y * v.y);
}

function _unitVec(v) {
  const l = _len(v);
  if (l <= 1e-6) return { x: 1, y: 0 };
  return { x: v.x / l, y: v.y / l };
}

function _normalFromU(u) {
  return { x: -u.y, y: u.x };
}

function _closestPointOnSegment2(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const denom = vx * vx + vy * vy;
  if (denom <= 1e-6) return { q: { x: a.x, y: a.y }, t: 0 };
  const t = clamp((wx * vx + wy * vy) / denom, 0, 1);
  return { q: { x: a.x + vx * t, y: a.y + vy * t }, t };
}

function _nearestWallSegment(p) {
  let bestIdx = -1;
  let bestD2 = Infinity;
  let bestQ = null;
  let bestT = 0;
  for (let i = 0; i < wallSegmentsForEdit.length; i++) {
    const s = wallSegmentsForEdit[i];
    const { q, t } = _closestPointOnSegment2(p, s.a, s.b);
    const dx = p.x - q.x;
    const dy = p.y - q.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
      bestQ = q;
      bestT = t;
    }
  }
  return { segIndex: bestIdx, q: bestQ, t: bestT, d2: bestD2 };
}

function _openingHandles(o) {
  const hl = o.length * 0.5;
  const a = _add(o.center, _mul(o.u, -hl));
  const b = _add(o.center, _mul(o.u, +hl));
  return { a, b };
}

function _orientedRectCorners(o) {
  const u = o.u;
  const n = o.n;
  const hl = o.length * 0.5;
  const ht = o.thickness * 0.5;
  const c = o.center;
  const p0 = _add(_add(c, _mul(u, -hl)), _mul(n, -ht));
  const p1 = _add(_add(c, _mul(u, +hl)), _mul(n, -ht));
  const p2 = _add(_add(c, _mul(u, +hl)), _mul(n, +ht));
  const p3 = _add(_add(c, _mul(u, -hl)), _mul(n, +ht));
  return [p0, p1, p2, p3];
}

function _pointInOpening(p, o) {
  const d = _sub(p, o.center);
  const lx = _dot(d, o.u);
  const ly = _dot(d, o.n);
  return Math.abs(lx) <= o.length * 0.5 && Math.abs(ly) <= o.thickness * 0.5;
}

function _pickOpeningAt(p) {
  // Prioritize handles, then body.
  for (let i = openingsEditable.length - 1; i >= 0; i--) {
    const o = openingsEditable[i];
    const h = _openingHandles(o);
    if (dist(p, h.a) <= HANDLE_R + 2) return { id: o.id, kind: 'endA' };
    if (dist(p, h.b) <= HANDLE_R + 2) return { id: o.id, kind: 'endB' };
  }
  for (let i = openingsEditable.length - 1; i >= 0; i--) {
    const o = openingsEditable[i];
    if (_pointInOpening(p, o)) return { id: o.id, kind: 'move' };
  }
  return null;
}

function _geojsonToSegments(gj) {
  const segs = [];
  if (!gj || !gj.features) return segs;

  for (const f of gj.features) {
    const g = f && f.geometry;
    if (!g) continue;

    if (g.type === 'LineString' && Array.isArray(g.coordinates)) {
      const c = g.coordinates;
      for (let i = 0; i < c.length - 1; i++) {
        const a = c[i];
        const b = c[i + 1];
        if (!a || !b) continue;
        segs.push({ a: { x: Number(a[0]), y: Number(a[1]) }, b: { x: Number(b[0]), y: Number(b[1]) } });
      }
    } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
      for (const line of g.coordinates) {
        if (!Array.isArray(line)) continue;
        for (let i = 0; i < line.length - 1; i++) {
          const a = line[i];
          const b = line[i + 1];
          if (!a || !b) continue;
          segs.push({ a: { x: Number(a[0]), y: Number(a[1]) }, b: { x: Number(b[0]), y: Number(b[1]) } });
        }
      }
    }
  }

  return segs;
}

function _buildOpeningsEditable(openingsJson, thicknessPx) {
  const dets = openingsJson && openingsJson.detections ? openingsJson.detections : [];
  const out = [];
  for (let i = 0; i < dets.length; i++) {
    const d = dets[i];
    const xyxy = d.xyxy;
    if (!xyxy || xyxy.length !== 4) continue;
    const x0 = Number(xyxy[0]);
    const y0 = Number(xyxy[1]);
    const x1 = Number(xyxy[2]);
    const y1 = Number(xyxy[3]);
    const center = { x: (x0 + x1) * 0.5, y: (y0 + y1) * 0.5 };
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const length = Math.max(10, Math.max(w, h));

    const nearest = _nearestWallSegment(center);
    let u = { x: 1, y: 0 };
    let segIndex = -1;
    if (nearest.segIndex >= 0) {
      segIndex = nearest.segIndex;
      const s = wallSegmentsForEdit[segIndex];
      u = _unitVec(_sub(s.b, s.a));
    }
    const n = _normalFromU(u);

    out.push({
      id: `o${i}`,
      cls: Number(d.cls ?? 0),
      name: String(d.name ?? d.cls ?? 'opening'),
      conf: Number(d.conf ?? 0),
      center,
      u,
      n,
      length,
      thickness: Number(thicknessPx),
      segIndex,
    });
  }
  return out;
}

function _drawRunOverlay() {
  if (!runArtifacts) return;
  if (!showAiValidatorOverlay) return;

  // Prefer the engine-provided overlay.png (already an image representation of AI output).
  if ((aiValidatorOverlayCanvas || aiValidatorOverlayImg) && aiValidatorOverlayReady) {
    cursorCtx.save();
    cursorCtx.globalCompositeOperation = 'source-over';
    cursorCtx.globalAlpha = clamp(Number(aiValidatorOverlayOpacity) || 0.55, 0.05, 1.0);
    try {
      cursorCtx.drawImage(aiValidatorOverlayCanvas || aiValidatorOverlayImg, 0, 0);
    } catch {}
    cursorCtx.restore();
  }

  if (wallSegmentsForEdit.length) {
    cursorCtx.save();
    cursorCtx.globalCompositeOperation = 'source-over';
    cursorCtx.strokeStyle = 'rgba(0, 180, 255, 0.55)';
    cursorCtx.lineWidth = 2;
    for (const s of wallSegmentsForEdit) {
      cursorCtx.beginPath();
      cursorCtx.moveTo(s.a.x, s.a.y);
      cursorCtx.lineTo(s.b.x, s.b.y);
      cursorCtx.stroke();
    }
    cursorCtx.restore();
  }

  cursorCtx.save();
  cursorCtx.globalCompositeOperation = 'source-over';
  cursorCtx.lineWidth = OPENINGS_BOX_STROKE_PX;
  cursorCtx.textAlign = 'left';
  cursorCtx.textBaseline = 'top';
  cursorCtx.font = '12px sans-serif';

  for (const o of openingsEditable) {
    const corners = _orientedRectCorners(o);
    const isSel = o.id === selectedOpeningId;
    cursorCtx.beginPath();
    cursorCtx.strokeStyle = isSel ? 'rgba(255, 120, 0, 0.95)' : 'rgba(255, 140, 0, 0.75)';
    cursorCtx.moveTo(corners[0].x, corners[0].y);
    for (let k = 1; k < corners.length; k++) cursorCtx.lineTo(corners[k].x, corners[k].y);
    cursorCtx.closePath();
    cursorCtx.stroke();

    if (isSel) {
      const h2 = _openingHandles(o);
      cursorCtx.fillStyle = 'rgba(255, 120, 0, 0.95)';
      cursorCtx.beginPath();
      cursorCtx.arc(h2.a.x, h2.a.y, HANDLE_R, 0, Math.PI * 2);
      cursorCtx.fill();
      cursorCtx.beginPath();
      cursorCtx.arc(h2.b.x, h2.b.y, HANDLE_R, 0, Math.PI * 2);
      cursorCtx.fill();
    }
  }

  cursorCtx.restore();
}

function closestPointOnSegment(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const denom = vx * vx + vy * vy;
  if (denom <= 1e-6) return { x: a.x, y: a.y };
  const t = clamp((wx * vx + wy * vy) / denom, 0, 1);
  return { x: a.x + vx * t, y: a.y + vy * t };
}

function _unit(vx, vy) {
  const l = Math.sqrt(vx * vx + vy * vy);
  if (l <= 1e-6) return { x: 1, y: 0 };
  return { x: vx / l, y: vy / l };
}

function _normalFromAB(a, b) {
  const u = _unit(b.x - a.x, b.y - a.y);
  return { x: -u.y, y: u.x };
}

function _closestPointOnOffsetEdge(p, seg, sideSign) {
  const c = _renderedCenterlineForSegment(seg);
  let a = c.a;
  let b = c.b;
  const w = Number(c.w || seg.w || brush.value);
  if (seg.nodeA === false || seg.nodeB === false) {
    const t = _trimABForCaps(a, b, w, seg.nodeA === false, seg.nodeB === false);
    a = t.a;
    b = t.b;
  }
  const n = _normalFromAB(a, b);
  const off = (w / 2) * Number(sideSign || 1);
  const aa = { x: a.x + n.x * off, y: a.y + n.y * off };
  const bb = { x: b.x + n.x * off, y: b.y + n.y * off };
  return closestPointOnSegment(p, aa, bb);
}

function snapPoint(p, opts) {
  const allowNodes = opts?.allowNodes !== false;
  if (wallNodes.length === 0 && wallSegments.length === 0) return p;

  let best = null;
  let bestD = Infinity;

  if (allowNodes) {
    for (const n of wallNodes) {
      const d = dist(p, n);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
  }

  // Snap to wall EDGES (not centerlines) so different thicknesses align correctly.
  for (const s of wallSegments) {
    const q1 = _closestPointOnOffsetEdge(p, s, +1);
    const d1 = dist(p, q1);
    if (d1 < bestD) {
      bestD = d1;
      best = q1;
    }
    const q2 = _closestPointOnOffsetEdge(p, s, -1);
    const d2 = dist(p, q2);
    if (d2 < bestD) {
      bestD = d2;
      best = q2;
    }
  }

  if (best && bestD <= WALL_SNAP_PX) return { x: best.x, y: best.y };
  return p;
}

function _renderedCenterlineForSegment(seg) {
  const w = Number(seg.w || brush.value);
  if (seg.anchor === 'side') {
    // seg.a/seg.b are the FIXED EDGE; shift by +/- w/2 to get the stroke centerline.
    const off = _offsetABForSide(seg.a, seg.b, w, seg.sideSign || 1);
    return { a: off.a, b: off.b, w };
  }
  return { a: seg.a, b: seg.b, w };
}

function _segmentEdgesFor(seg) {
  const c = _renderedCenterlineForSegment(seg);
  const n = _normalFromAB(c.a, c.b);
  const off = c.w / 2;
  return {
    plus: {
      a: { x: c.a.x + n.x * off, y: c.a.y + n.y * off },
      b: { x: c.b.x + n.x * off, y: c.b.y + n.y * off },
    },
    minus: {
      a: { x: c.a.x - n.x * off, y: c.a.y - n.y * off },
      b: { x: c.b.x - n.x * off, y: c.b.y - n.y * off },
    },
  };
}

function _isCollinear(a0, b0, a1, b1) {
  const u0 = _unit(b0.x - a0.x, b0.y - a0.y);
  const u1 = _unit(b1.x - a1.x, b1.y - a1.y);
  // |cross| ~= 0 for collinear
  const cross = u0.x * u1.y - u0.y * u1.x;
  return Math.abs(cross) <= 0.18; // ~10 degrees
}

function _computeEdgeLockedSideSegment(start, end, cursorRaw, wNew) {
  // Try to lock the new segment's FIXED EDGE to an existing connected wall edge.
  // Returns: { a, b, sideSign } where a/b are FIXED-EDGE endpoints.
  if (!start || !end) return null;
  if (dist(start, end) < 1) return null;

  // Desired side is controlled by Tab, not by mouse.
  // Centered mode means "no edge-lock".
  if (wallEdgeLockSide === 0) return null;
  const desiredSide = wallEdgeLockSide < 0 ? -1 : 1;

  let best = null;
  let bestScore = Infinity;

  const nNew = _normalFromAB(start, end);

  for (const seg of wallSegments) {
    const c = _renderedCenterlineForSegment(seg);

    // Candidate must be connected at the start (near an endpoint).
    const dEnd = Math.min(dist(start, seg.a), dist(start, seg.b), dist(start, c.a), dist(start, c.b));
    if (dEnd > WALL_SNAP_PX * 1.75) continue;

    // Candidate must be roughly collinear with the new segment.
    if (!_isCollinear(start, end, c.a, c.b)) continue;

    const edges = _segmentEdgesFor(seg);
    const qPlus = closestPointOnSegment(start, edges.plus.a, edges.plus.b);
    const qMinus = closestPointOnSegment(start, edges.minus.a, edges.minus.b);

    // Determine which candidate edge lies on LEFT/RIGHT side of the NEW segment direction.
    const dotPlus = nNew.x * (qPlus.x - start.x) + nNew.y * (qPlus.y - start.y);
    const dotMinus = nNew.x * (qMinus.x - start.x) + nNew.y * (qMinus.y - start.y);
    const sidePlus = dotPlus >= 0 ? +1 : -1;
    const sideMinus = dotMinus >= 0 ? +1 : -1;

    // Require the start to be reasonably near at least one edge at the start location.
    const dStartPlus = dist(start, qPlus);
    const dStartMinus = dist(start, qMinus);
    if (Math.min(dStartPlus, dStartMinus) > WALL_SNAP_PX * 1.75) continue;

    let pickedQ;
    let pickedStartD;
    if (sidePlus === desiredSide && sideMinus !== desiredSide) {
      pickedQ = qPlus;
      pickedStartD = dStartPlus;
    } else if (sideMinus === desiredSide && sidePlus !== desiredSide) {
      pickedQ = qMinus;
      pickedStartD = dStartMinus;
    } else {
      // Fallback: just take the closer edge at the start.
      if (dStartPlus <= dStartMinus) {
        pickedQ = qPlus;
        pickedStartD = dStartPlus;
      } else {
        pickedQ = qMinus;
        pickedStartD = dStartMinus;
      }
    }

    // Prefer candidates where the chosen edge is close at the start.
    const score = pickedStartD;

    if (score < bestScore) {
      bestScore = score;
      best = {
        targetEdgePoint: pickedQ,
        // sideSign is the sign used by anchor==='side' to shift edge->centerline.
        // If we want the FIXED EDGE on desiredSide, then the shift is opposite.
        sideSign: -desiredSide,
      };
    }
  }

  if (!best) return null;

  // Shift the fixed-edge endpoints so the fixed edge passes through targetEdgePoint.
  const dx = best.targetEdgePoint.x - start.x;
  const dy = best.targetEdgePoint.y - start.y;

  const aEdge = { x: start.x + dx, y: start.y + dy };
  const bEdge = { x: end.x + dx, y: end.y + dy };

  return { a: aEdge, b: bEdge, sideSign: best.sideSign };
}

function resetWallTool() {
  wallCurrentNode = null;
  wallStart = null;
  wallPreviewEnd = null;
  wallNodes = [];
  wallSegments = [];
  wallOpenings = [];
  wallOpeningStart = null;
  wallLockAxis = null;
  wallTracing = false;
  wallPointerId = null;
  wallStartIsNode = true;
}

function clearCursorOverlay() {
  cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
}

function _redForWidth(w) {
  const ww = Number(w);
  const a = Math.max(0.28, Math.min(0.9, 0.28 + (ww / 80) * 0.6));
  return `rgba(255,0,0,${a})`;
}

function _sideSignForCursor(a, b, cursorRaw) {
  const n = _normalFromAB(a, b);
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const dot = n.x * (cursorRaw.x - mx) + n.y * (cursorRaw.y - my);
  return dot >= 0 ? 1 : -1;
}

function _offsetABForSide(a, b, w, sideSign) {
  const n = _normalFromAB(a, b);
  const off = (Number(w) / 2) * Number(sideSign || 1);
  return {
    a: { x: a.x + n.x * off, y: a.y + n.y * off },
    b: { x: b.x + n.x * off, y: b.y + n.y * off },
  };
}

function drawWallsOverlay() {
  if (!imagePath) return;
  if (!wallSegments || wallSegments.length === 0) return;

  cursorCtx.save();
  cursorCtx.textAlign = 'center';
  cursorCtx.textBaseline = 'middle';
  cursorCtx.font = '16px sans-serif';

  for (let i = 0; i < wallSegments.length; i++) {
    const s = wallSegments[i];
    const { a, b, w } = _strokeABForSegment(s);

    // Stroke
    cursorCtx.beginPath();
    cursorCtx.strokeStyle = _redForWidth(w);
    cursorCtx.lineWidth = w;
    cursorCtx.lineCap = 'square';
    cursorCtx.lineJoin = 'miter';
    cursorCtx.miterLimit = 10;
    cursorCtx.moveTo(a.x, a.y);
    cursorCtx.lineTo(b.x, b.y);
    cursorCtx.stroke();

    // Node markers
    const r = Math.max(5, Math.min(12, w * 0.25));
    const nodeA = s.nodeA !== false;
    const nodeB = s.nodeB !== false;
    for (const item of [
      { p: a, draw: nodeA },
      { p: b, draw: nodeB },
    ]) {
      if (!item.draw) continue;
      const p = item.p;
      cursorCtx.beginPath();
      cursorCtx.strokeStyle = 'rgba(255,255,255,0.95)';
      cursorCtx.lineWidth = 3;
      cursorCtx.arc(p.x, p.y, r + 1, 0, Math.PI * 2);
      cursorCtx.stroke();

      cursorCtx.beginPath();
      cursorCtx.fillStyle = 'rgba(255,0,0,0.95)';
      cursorCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
      cursorCtx.fill();
    }

    // Label
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const label = `Wall ${i + 1}`;
    cursorCtx.lineWidth = 4;
    cursorCtx.strokeStyle = 'rgba(0,0,0,0.85)';
    cursorCtx.strokeText(label, mx, my);
    cursorCtx.fillStyle = 'rgba(255,0,0,0.95)';
    cursorCtx.fillText(label, mx, my);
  }

  cursorCtx.restore();
}

function _drawOpeningCutAt(p, u, w) {
  const uu = u ? _unitVec(u) : { x: 1, y: 0 };
  const n = _normalFromU(uu);
  // Thin slice indicator across the wall.
  // Make it longer than the wall thickness so it clearly hits the outer edges.
  const ww = Number(w || brush.value);
  const half = Math.max(8, ww * 0.65 + 3);
  const a = { x: p.x - n.x * half, y: p.y - n.y * half };
  const b = { x: p.x + n.x * half, y: p.y + n.y * half };

  cursorCtx.save();
  cursorCtx.globalCompositeOperation = 'source-over';
  cursorCtx.lineWidth = 2;
  cursorCtx.strokeStyle = WALL_OPENING_COLOR;
  cursorCtx.beginPath();
  cursorCtx.moveTo(a.x, a.y);
  cursorCtx.lineTo(b.x, b.y);
  cursorCtx.stroke();
  cursorCtx.restore();
}

function drawWallOpeningsOverlay() {
  if (!imagePath) return;
  if ((!wallOpenings || wallOpenings.length === 0) && !wallOpeningStart) return;

  // Use current tracing direction if available; otherwise fall back to last segment direction.
  let u = null;
  if (wallStart && wallPreviewEnd && dist(wallStart, wallPreviewEnd) >= 1) {
    u = { x: wallPreviewEnd.x - wallStart.x, y: wallPreviewEnd.y - wallStart.y };
  } else if (wallSegments && wallSegments.length) {
    const s = wallSegments[wallSegments.length - 1];
    const c = _renderedCenterlineForSegment(s);
    u = { x: c.b.x - c.a.x, y: c.b.y - c.a.y };
  }

  // Committed openings: draw start/end cuts.
  for (const o of wallOpenings) {
    const w = Number(o.w || brush.value);

    // Keep the opening visible: blue overlay across the opening span.
    cursorCtx.save();
    cursorCtx.globalCompositeOperation = 'source-over';
    cursorCtx.strokeStyle = 'rgba(0, 120, 255, 0.55)';
    cursorCtx.lineWidth = w;
    // Use butt caps so the blue span starts/ends exactly at the boundary.
    cursorCtx.lineCap = 'butt';
    cursorCtx.lineJoin = 'miter';
    cursorCtx.beginPath();
    cursorCtx.moveTo(o.a.x, o.a.y);
    cursorCtx.lineTo(o.b.x, o.b.y);
    cursorCtx.stroke();
    cursorCtx.restore();

    _drawOpeningCutAt(o.a, u, w);
    _drawOpeningCutAt(o.b, u, w);
  }

  // In-progress opening start.
  if (wallOpeningStart) {
    _drawOpeningCutAt(wallOpeningStart, u, Number(wallOpeningStart.w || brush.value));
  }
}

function _wallDirectionUnitForCursor() {
  // Determine a stable axis-aligned cursor direction for interpreting
  // the "leading edge" of the square cursor (used for opening boundary).
  let v = null;

  if (wallStart && wallPreviewEnd && dist(wallStart, wallPreviewEnd) >= 1) {
    v = { x: wallPreviewEnd.x - wallStart.x, y: wallPreviewEnd.y - wallStart.y };
  } else if (wallSegments && wallSegments.length) {
    const s = wallSegments[wallSegments.length - 1];
    const c = _renderedCenterlineForSegment(s);
    v = { x: c.b.x - c.a.x, y: c.b.y - c.a.y };
  } else if (wallStart && currentCursorPt && dist(wallStart, currentCursorPt) >= 1) {
    v = { x: currentCursorPt.x - wallStart.x, y: currentCursorPt.y - wallStart.y };
  }

  const u = _unitVec(v || { x: 1, y: 0 });

  // If axis-lock is active, honor it for deterministic edge selection.
  if (wallLockAxis === 'h') return { x: u.x >= 0 ? 1 : -1, y: 0 };
  if (wallLockAxis === 'v') return { x: 0, y: u.y >= 0 ? 1 : -1 };

  // Otherwise snap to dominant axis.
  if (Math.abs(u.x) >= Math.abs(u.y)) return { x: u.x >= 0 ? 1 : -1, y: 0 };
  return { x: 0, y: u.y >= 0 ? 1 : -1 };
}

function _wallActiveEdgePoint(cursorCenterPt, w) {
  // Convert a square-cursor center point into the boundary point on the active edge.
  const ww = Number(w || brush.value);
  const half = ww / 2;
  const u = _wallDirectionUnitForCursor();
  const isHoriz = Math.abs(u.x) >= Math.abs(u.y);
  if (isHoriz) {
    const sign = u.x >= 0 ? 1 : -1;
    return { x: cursorCenterPt.x + sign * half, y: cursorCenterPt.y };
  }
  const sign = u.y >= 0 ? 1 : -1;
  return { x: cursorCenterPt.x, y: cursorCenterPt.y + sign * half };
}

function drawStabilizedCursor(pt) {
  clearCursorOverlay();
  // Always redraw overlays first.
  // Walls are authoritative plan geometry; keep them visible even when the
  // active tool is not the Walls tool.
  drawWallsOverlay();
  drawWallOpeningsOverlay();
  _drawRunOverlay();
  _drawRoofFlatOverlay();
  _drawRoofRidgeOverlay();

  if (!pt) return;

  const r = Number(brush.value) / 2;
  const x = pt.x;
  const y = pt.y;

  cursorCtx.save();
  cursorCtx.lineWidth = 1;

  // Walls tool preview segment
  if (mode.value === 'walls' && wallTracing && wallStart && wallPreviewEnd) {
    const w = Number(brush.value);

    let a = wallStart;
    let b = wallPreviewEnd;
    if (!tHeld && dist(a, b) >= 1) {
      // Default: preview true edge-lock when continuing a wall.
      // Holding T disables snapping/edge-lock (free positioning).
      const locked = _computeEdgeLockedSideSegment(a, b, pt, w);
      if (locked) {
        const aa = quantizePoint(locked.a);
        const bb = quantizePoint(locked.b);
        const off = _offsetABForSide(aa, bb, w, locked.sideSign);
        a = off.a;
        b = off.b;
      }
    }

    // width preview (subtle) so you can see the segment before committing a node
    const isOpeningPreview = Boolean(wallOpeningStart);
    const mainColor = isOpeningPreview ? WALL_OPENING_COLOR : _redForWidth(w);
    const outlineColor = isOpeningPreview ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.25)';

    cursorCtx.beginPath();
    cursorCtx.strokeStyle = outlineColor;
    cursorCtx.lineWidth = w + 2;
    cursorCtx.lineCap = isOpeningPreview ? 'butt' : 'square';
    cursorCtx.lineJoin = 'miter';
    cursorCtx.moveTo(a.x, a.y);
    cursorCtx.lineTo(b.x, b.y);
    cursorCtx.stroke();

    cursorCtx.beginPath();
    cursorCtx.strokeStyle = mainColor;
    cursorCtx.lineWidth = w;
    cursorCtx.lineCap = isOpeningPreview ? 'butt' : 'square';
    cursorCtx.lineJoin = 'miter';
    cursorCtx.moveTo(a.x, a.y);
    cursorCtx.lineTo(b.x, b.y);
    cursorCtx.stroke();

    // crisp centerline on top
    cursorCtx.beginPath();
    cursorCtx.strokeStyle = 'rgba(255,255,255,0.85)';
    cursorCtx.lineWidth = 2;
    cursorCtx.moveTo(a.x, a.y);
    cursorCtx.lineTo(b.x, b.y);
    cursorCtx.stroke();

    cursorCtx.beginPath();
    cursorCtx.strokeStyle = 'rgba(0,0,0,0.6)';
    cursorCtx.lineWidth = 1;
    cursorCtx.moveTo(a.x, a.y);
    cursorCtx.lineTo(b.x, b.y);
    cursorCtx.stroke();
  }

  // Brush radius circle is only for paint/erase style tools.
  // For drafting-style tools (Walls / Edit openings), a brush circle is misleading.
  const showBrushCircle = mode.value !== 'walls' && mode.value !== 'edit_openings';
  if (showBrushCircle) {
    cursorCtx.beginPath();
    cursorCtx.strokeStyle = 'rgba(0,0,0,0.85)';
    cursorCtx.arc(x, y, r, 0, Math.PI * 2);
    cursorCtx.stroke();
    cursorCtx.beginPath();
    cursorCtx.strokeStyle = 'rgba(255,255,255,0.9)';
    cursorCtx.arc(x, y, r + 0.5, 0, Math.PI * 2);
    cursorCtx.stroke();
  }

  // Crosshair: short arms
  const arm = Math.max(6, Math.min(18, r));
  cursorCtx.beginPath();
  cursorCtx.strokeStyle = 'rgba(0,0,0,0.9)';
  cursorCtx.moveTo(x - arm, y);
  cursorCtx.lineTo(x + arm, y);
  cursorCtx.moveTo(x, y - arm);
  cursorCtx.lineTo(x, y + arm);
  cursorCtx.stroke();
  cursorCtx.beginPath();
  cursorCtx.strokeStyle = 'rgba(255,255,255,0.95)';
  cursorCtx.moveTo(x - arm, y);
  cursorCtx.lineTo(x + arm, y);
  cursorCtx.moveTo(x, y - arm);
  cursorCtx.lineTo(x, y + arm);
  cursorCtx.stroke();

  cursorCtx.restore();

  // Walls mode: square cursor indicator (matches rectangular wall geometry)
  if (mode.value === 'walls') {
    const w = Number(brush.value);
    const half = w / 2;
    const cx = x;
    const cy = y;

    // Square outline
    cursorCtx.save();
    cursorCtx.globalCompositeOperation = 'source-over';
    cursorCtx.lineWidth = 2;
    cursorCtx.strokeStyle = 'rgba(0,0,0,0.65)';
    cursorCtx.strokeRect(cx - half, cy - half, w, w);
    cursorCtx.strokeStyle = 'rgba(255,255,255,0.75)';
    cursorCtx.strokeRect(cx - half + 0.5, cy - half + 0.5, w - 1, w - 1);

    // Highlight the active edge (the edge we interpret as the opening boundary)
    const u = _wallDirectionUnitForCursor();
    const isHoriz = Math.abs(u.x) >= Math.abs(u.y);
    const edgeColor = wallOpeningStart ? WALL_OPENING_COLOR : 'rgba(255,0,0,0.95)';
    cursorCtx.strokeStyle = edgeColor;
    cursorCtx.lineWidth = 4;
    if (isHoriz) {
      const sign = u.x >= 0 ? 1 : -1;
      const ex = cx + sign * half;
      cursorCtx.beginPath();
      cursorCtx.moveTo(ex, cy - half);
      cursorCtx.lineTo(ex, cy + half);
      cursorCtx.stroke();
    } else {
      const sign = u.y >= 0 ? 1 : -1;
      const ey = cy + sign * half;
      cursorCtx.beginPath();
      cursorCtx.moveTo(cx - half, ey);
      cursorCtx.lineTo(cx + half, ey);
      cursorCtx.stroke();
    }
    cursorCtx.restore();
  }
}

function isAltDown(evt) {
  return Boolean(evt && evt.altKey);
}

function applyWallHardAxisLock(rawPt, startPt, evt) {
  // Alt => bypass axis lock for diagonals.
  if (isAltDown(evt)) return rawPt;

  const dx = rawPt.x - startPt.x;
  const dy = rawPt.y - startPt.y;

  const adx = Math.abs(dx);
  const ady = Math.abs(dy);

  // Fixed threshold feels consistent; brush size shouldn't affect axis choice.
  const deadzone = 8;
  const pickRatio = 1.15; // small bias to avoid flip-flopping near diagonal
  const switchRatio = 1.45; // hysteresis: require clear intent to switch
  const switchMin = 12; // must move meaningfully on the new axis

  // If we haven't moved enough, don't pick/lock anything yet.
  if (!wallLockAxis) {
    if (adx < deadzone && ady < deadzone) return rawPt;

    // Pick axis once movement is clear enough.
    if (adx >= ady * pickRatio) wallLockAxis = 'h';
    else if (ady >= adx * pickRatio) wallLockAxis = 'v';
    else wallLockAxis = adx >= ady ? 'h' : 'v';
  } else {
    // Allow switching if the user clearly changes direction.
    if (wallLockAxis === 'h') {
      if (ady >= switchMin && ady >= adx * switchRatio) wallLockAxis = 'v';
    } else {
      if (adx >= switchMin && adx >= ady * switchRatio) wallLockAxis = 'h';
    }
  }

  return wallLockAxis === 'h'
    ? { x: rawPt.x, y: startPt.y }
    : { x: startPt.x, y: rawPt.y };
}

function drawWallNodeOverlay(p, w) {
  const r = Math.max(5, Math.min(12, Number(w) * 0.25));
  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  // Outer white ring
  maskCtx.beginPath();
  maskCtx.strokeStyle = 'rgba(255,255,255,0.95)';
  maskCtx.lineWidth = 3;
  maskCtx.arc(p.x, p.y, r + 1, 0, Math.PI * 2);
  maskCtx.stroke();
  // Inner red dot
  maskCtx.beginPath();
  maskCtx.fillStyle = 'rgba(255,0,0,0.95)';
  maskCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
  maskCtx.fill();
  maskCtx.restore();
}

function drawWallLabelOverlay(a, b, idx) {
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const label = `Wall ${idx}`;

  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.textAlign = 'center';
  maskCtx.textBaseline = 'middle';
  maskCtx.font = '16px sans-serif';

  maskCtx.lineWidth = 4;
  maskCtx.strokeStyle = 'rgba(0,0,0,0.85)';
  maskCtx.strokeText(label, mx, my);
  maskCtx.fillStyle = 'rgba(255,0,0,0.95)';
  maskCtx.fillText(label, mx, my);

  maskCtx.restore();
}

function drawWallSegmentOverlay(a0, b0, w, idx, anchor, sideSign) {
  let a = a0;
  let b = b0;
  if (anchor === 'side') {
    const off = _offsetABForSide(a0, b0, w, sideSign || 1);
    a = off.a;
    b = off.b;
  }

  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.strokeStyle = _redForWidth(w);
  maskCtx.lineWidth = Number(w);
  maskCtx.lineCap = 'square';
  maskCtx.lineJoin = 'miter';
  maskCtx.miterLimit = 10;

  maskCtx.beginPath();
  maskCtx.moveTo(a.x, a.y);
  maskCtx.lineTo(b.x, b.y);
  maskCtx.stroke();
  maskCtx.restore();

  drawWallNodeOverlay(a, w);
  drawWallNodeOverlay(b, w);
  drawWallLabelOverlay(a, b, idx);
}

function clearMask() {
  // Keep mask transparent; we add black background only when exporting.
  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  maskCtx.restore();
}

function clearOpeningsHint() {
  openingsHintCtx.save();
  openingsHintCtx.globalCompositeOperation = 'source-over';
  openingsHintCtx.clearRect(0, 0, openingsHintCanvas.width, openingsHintCanvas.height);
  openingsHintCtx.restore();
}

function redrawOpeningsHintPreview() {
  // Render openings hint strokes as a cyan overlay on the visible mask canvas.
  clearMask();
  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.drawImage(openingsHintCanvas, 0, 0);
  // Colorize only where the hint has alpha.
  maskCtx.globalCompositeOperation = 'source-in';
  maskCtx.fillStyle = 'rgba(0,255,255,1)';
  maskCtx.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
  maskCtx.restore();
}

function drawOpeningsLine(a, b, erase) {
  const w = Number(brush.value);

  openingsHintCtx.save();
  openingsHintCtx.lineCap = 'square';
  openingsHintCtx.lineJoin = 'miter';
  openingsHintCtx.lineWidth = w;

  if (erase) {
    openingsHintCtx.globalCompositeOperation = 'destination-out';
    openingsHintCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    openingsHintCtx.globalCompositeOperation = 'source-over';
    openingsHintCtx.strokeStyle = 'rgba(255,255,255,1)';
  }

  openingsHintCtx.beginPath();
  openingsHintCtx.moveTo(a.x, a.y);
  openingsHintCtx.lineTo(b.x, b.y);
  openingsHintCtx.stroke();
  openingsHintCtx.restore();

  if (mode.value === 'openings') {
    redrawOpeningsHintPreview();
  }
}

function drawBaseImage() {
  if (!img || !img.complete) return;
  viewCtx.clearRect(0, 0, viewCanvas.width, viewCanvas.height);
  viewCtx.drawImage(img, 0, 0);
}

function getCanvasPoint(evt) {
  const rect = maskCanvas.getBoundingClientRect();
  const scaleX = maskCanvas.width / rect.width;
  const scaleY = maskCanvas.height / rect.height;

  const x = (evt.clientX - rect.left) * scaleX;
  const y = (evt.clientY - rect.top) * scaleY;
  return { x, y };
}

function drawLine(a, b) {
  const w = Number(brush.value);

  maskCtx.save();
  // Square edges (no half-circle caps) so corners/joins are cleaner.
  maskCtx.lineCap = 'square';
  maskCtx.lineJoin = 'miter';
  maskCtx.lineWidth = w;

  if (mode.value === 'erase') {
    // erase by removing alpha
    maskCtx.globalCompositeOperation = 'destination-out';
    maskCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.strokeStyle = 'white';
  }

  maskCtx.beginPath();
  maskCtx.moveTo(a.x, a.y);
  maskCtx.lineTo(b.x, b.y);
  maskCtx.stroke();
  maskCtx.restore();
}

function drawNodeMarker(p) {
  const w = Number(brush.value);
  // Make junctions unmistakable in the exported mask.
  // A small filled square is robust for downstream morphology.
  const s = Math.max(6, Math.round(w * 0.8));

  maskCtx.save();
  if (mode.value === 'erase') {
    maskCtx.globalCompositeOperation = 'destination-out';
    maskCtx.fillStyle = 'rgba(0,0,0,1)';
  } else {
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.fillStyle = 'white';
  }
  maskCtx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
  maskCtx.restore();
}

maskCanvas.addEventListener('pointerdown', async (evt) => {
  if (mode.value === 'elevations_view') {
    if (evt.button !== 0) return;
    evt.preventDefault();
    const p0 = getCanvasPoint(evt);
    const tile = _pickElevationTile(p0);
    if (!tile) return;

    elevActiveSide = tile.side;

    const raw = project3d?._rawProject;
    if (!raw || !Array.isArray(raw.floors) || !raw.floors.length) {
      setStatus('Load a Project v1 JSON first');
      return;
    }

    // Click on the tile label area => pick photo.
    if (p0.y <= tile.y + ELEV_LABEL_H && !evt.shiftKey) {
      const picked = await window.api.openImage();
      if (!picked) return;
      const e = _ensureProjectElevation(raw, tile.side);
      if (e) e.image_path = picked;
      setStatus(`${tile.name}: image set`);
      _drawElevationsView();
      return;
    }

    const cache = _elevRenderCache.get(tile.side);
    const hit = _elevPickHit(cache, p0);

    if (evt.shiftKey) {
      setStatus('Add/move openings in Floor plan; Elevations edits heights only');
      return;
    }

    // Select/drag existing items.
    if (hit) {
      elevSelection = hit;
      elevDrag = {
        kind: hit.type,
        side: hit.side,
        floorId: hit.floorId,
        openingId: hit.openingId,
        handle: hit.handle,
        startPt: { x: p0.x, y: p0.y },
      };
      // Snapshot original values so drag is stable.
      if (hit.type === 'opening') {
        const f = _elevGetFloorById(raw, hit.floorId);
        const o = f?.openings?.find((x) => x && x.id === hit.openingId);
        const z0 = Number(f?.z0_m ?? 0);
        if (o && f) {
          const ax = Array.isArray(o.a) ? Number(o.a[0]) : NaN;
          const ay = Array.isArray(o.a) ? Number(o.a[1]) : NaN;
          const bx = Array.isArray(o.b) ? Number(o.b[0]) : NaN;
          const by = Array.isArray(o.b) ? Number(o.b[1]) : NaN;
          const u0 = hit.side === 'east' || hit.side === 'west' ? ay : ax;
          const u1 = hit.side === 'east' || hit.side === 'west' ? by : bx;
          let v0 = z0;
          let v1 = z0 + 2.1;
          if (o.kind === 'door') {
            v1 = z0 + Number(o.height_m ?? 2.1);
          } else {
            v0 = z0 + Number(o.sill_m ?? 0.9);
            v1 = z0 + Number(o.head_m ?? 2.1);
          }
          elevDrag.startUV = { u0: Math.min(u0, u1), u1: Math.max(u0, u1), v0, v1 };
        }
      } else if (hit.type === 'storyTop') {
        const f = _elevGetFloorById(raw, hit.floorId);
        if (f) {
          const z0 = Number(f.z0_m ?? 0);
          const z1 = z0 + Number(f.story_height_m ?? 2.7);
          elevDrag.startStory = { z0, z1 };
        }
      } else if (hit.type === 'ridgeTop') {
        const f = _elevGetFloorById(raw, hit.floorId);
        if (f) {
          const roof = ensureFloorRoof(f);
          elevDrag.startRidge = {
            z0: Number(f.z0_m ?? 0),
            ridge_y_m: Number(roof?.ridge_y_m),
            story_height_m: Number(f.story_height_m ?? 2.7),
          };
        }
      }

      try {
        maskCanvas.setPointerCapture(evt.pointerId);
      } catch {}
      setModeStatus(hit.type === 'opening' ? `selected ${hit.handle}` : hit.type === 'storyTop' ? 'selected story height' : 'selected');
      _drawElevationsView();
      return;
    }

    elevSelection = null;
    setModeStatus('');
    _drawElevationsView();
    return;
  }

  if (mode.value === 'view3d') return;
  if (mode.value === 'align_floors') {
    const p0 = getCanvasPoint(evt);
    _floorAlignerPointerDown(p0, evt);
    setModeStatus(FLOOR_ALIGNER.drag ? 'dragging' : '');
    return;
  }

  if (!imagePath) return;
  const p0 = getCanvasPoint(evt);

  if (mode.value === 'roof_ridge') {
    if (evt.button !== 0) return;
    evt.preventDefault();

    const rawP = project3d?._rawProject;
    if (!rawP) {
      setStatus('Load or create a Project v1 first');
      return;
    }
    const f = _activeFloorFromRaw(rawP);
    if (!f) return;
    _ensureActiveFloorRoof();

    const pxPerM = _pxPerMFromWalls();
    const pts = _ridgePtsPxForFloor(f, pxPerM);
    const idx = _pickRidgePointIdx(pts, p0, 10);
    if (idx >= 0) {
      roofRidgeDrag = { floorId: f.id, idx, startPt: { x: p0.x, y: p0.y } };
      try {
        maskCanvas.setPointerCapture(evt.pointerId);
      } catch {}
      setModeStatus('drag point');
      drawStabilizedCursor(currentCursorPt);
      return;
    }

    pts.push({ x: p0.x, y: p0.y });
    _setRidgePtsPxForFloor(f, pxPerM, pts);
    setModeStatus(`points=${pts.length}`);
    drawStabilizedCursor(currentCursorPt);
    if (view3dActive) _setThreeModelFromCurrentData();
    return;
  }

  if (mode.value === 'roof_flat') {
    const rawP = project3d?._rawProject;
    if (!rawP) {
      setStatus('Load or create a Project v1 first');
      return;
    }
    const f = _activeFloorFromRaw(rawP);
    if (!f) return;
    const roof = _ensureActiveFloorRoof();
    if (!roof) return;

    // RMB clears painted flats.
    if (evt.button === 2) {
      evt.preventDefault();
      _setFlatRoofRectsMetersForFloor(f, []);
      setModeStatus('cleared');
      drawStabilizedCursor(currentCursorPt);
      if (view3dActive) _setThreeModelFromCurrentData();
      return;
    }

    if (evt.button !== 0) return;
    evt.preventDefault();

    const pxPerM = _pxPerMFromWalls();
    const p0m = [Number(p0.x) / pxPerM, Number(p0.y) / pxPerM];
    const footprint = Array.isArray(f.footprint) ? f.footprint : null;
    if (!Array.isArray(footprint) || footprint.length < 3) {
      setModeStatus('need footprint (draw a closed wall loop)');
      return;
    }
    // Enforce "can’t paint outside": start must be inside-or-on footprint.
    if (!pointInPolygonOrOnEdge(p0m, footprint, 1e-6)) {
      setModeStatus('outside footprint');
      return;
    }

    roofFlatDrag = { floorId: f.id, startPx: { x: p0.x, y: p0.y }, curPx: { x: p0.x, y: p0.y } };
    try {
      maskCanvas.setPointerCapture(evt.pointerId);
    } catch {}
    setModeStatus('dragging');
    drawStabilizedCursor(currentCursorPt);
    return;
  }

  if (mode.value === 'edit_openings') {
    if (!openingsEditable.length) return;
    const hit = _pickOpeningAt(p0);
    if (!hit) {
      selectedOpeningId = null;
      drawStabilizedCursor(currentCursorPt);
      return;
    }

    selectedOpeningId = hit.id;
    const o = openingsEditable.find((x) => x.id === hit.id);
    if (!o) return;

    editDrag = {
      kind: hit.kind,
      id: hit.id,
      startPt: p0,
      startCenter: { x: o.center.x, y: o.center.y },
      startLength: o.length,
    };
    try {
      maskCanvas.setPointerCapture(evt.pointerId);
    } catch {}
    setModeStatus(hit.kind);
    drawStabilizedCursor(currentCursorPt);
    return;
  }

  if (mode.value === 'walls') {
    // Right-click while tracing: mark opening start/end.
    if (evt.button === 2) {
      evt.preventDefault();
      if (!wallTracing || !wallStart) {
        setModeStatus('opening ignored (not tracing)');
        drawStabilizedCursor(currentCursorPt);
        return;
      }

      const w = Number(brush.value);

      // Use the already-locked preview end if available (keeps axis-lock stable).
      const pCandidate = wallPreviewEnd
        ? { x: wallPreviewEnd.x, y: wallPreviewEnd.y }
        : quantizePoint(!tHeld ? snapPoint(p0, { allowNodes: true }) : p0);

      // Interpret the cursor as a square: the boundary is the leading edge of that square.
      const pEdge = quantizePoint(_wallActiveEdgePoint(pCandidate, w));

      const minLen = 2;

      if (!wallOpeningStart) {
        // Start opening: first, commit the wall segment up to this point (no node at the cut).
        if (wallStart && dist(wallStart, pEdge) >= minLen) {
          const end = quantizePoint(pEdge);

          if (!tHeld) {
            const locked = _computeEdgeLockedSideSegment(wallStart, end, p0, w);
            if (locked) {
              const aEdge = quantizePoint(locked.a);
              const bEdge = quantizePoint(locked.b);
              const rendered = _renderedCenterlineForSegment({
                a: aEdge,
                b: bEdge,
                w,
                anchor: 'side',
                sideSign: locked.sideSign,
              });
              wallSegments.push({
                a: { x: aEdge.x, y: aEdge.y },
                b: { x: bEdge.x, y: bEdge.y },
                w,
                anchor: 'side',
                sideSign: locked.sideSign,
                nodeA: wallStartIsNode,
                nodeB: false,
              });
              wallCurrentNode = { x: rendered.b.x, y: rendered.b.y };
              wallStart = { x: rendered.b.x, y: rendered.b.y };
              wallPreviewEnd = { x: rendered.b.x, y: rendered.b.y };
            } else {
              wallSegments.push({
                a: { x: wallStart.x, y: wallStart.y },
                b: { x: end.x, y: end.y },
                w,
                anchor: 'center',
                sideSign: 0,
                nodeA: wallStartIsNode,
                nodeB: false,
              });
              wallCurrentNode = { x: end.x, y: end.y };
              wallStart = { x: end.x, y: end.y };
              wallPreviewEnd = { x: end.x, y: end.y };
            }
          } else {
            wallSegments.push({
              a: { x: wallStart.x, y: wallStart.y },
              b: { x: end.x, y: end.y },
              w,
              anchor: 'center',
              sideSign: 0,
              nodeA: wallStartIsNode,
              nodeB: false,
            });
            wallCurrentNode = { x: end.x, y: end.y };
            wallStart = { x: end.x, y: end.y };
            wallPreviewEnd = { x: end.x, y: end.y };
          }

          wallStartIsNode = false;
          wallLockAxis = null;
        }

        // Mark opening start at the current wallStart (post-commit).
        wallOpeningStart = { x: wallStart.x, y: wallStart.y, w };
        setModeStatus('opening start');
      } else {
        // End opening: commit the cut and continue wall from here (still non-node).
        const endP = quantizePoint(pEdge);
        wallOpenings.push({
          a: { x: wallOpeningStart.x, y: wallOpeningStart.y },
          b: { x: endP.x, y: endP.y },
          w: Number(wallOpeningStart.w || w),
        });
        wallOpeningStart = null;
        wallCurrentNode = { x: endP.x, y: endP.y };
        wallStart = { x: endP.x, y: endP.y };
        wallPreviewEnd = { x: endP.x, y: endP.y };
        wallStartIsNode = false;
        wallLockAxis = null;
        setModeStatus('opening end');
      }

      currentCursorPt = wallPreviewEnd || wallStart;
      cursorVisible = true;
      drawStabilizedCursor(currentCursorPt);
      _ensureProjectV1ForImage();
      _syncManualWallsIntoActiveFloor();
      return;
    }

    // Click-to-trace.
    if (!wallTracing) {
      // Capture pointer so we keep receiving move events even off-canvas.
      try {
        maskCanvas.setPointerCapture(evt.pointerId);
        wallPointerId = evt.pointerId;
      } catch {}

      // Start tracing from clicked point.
      // Default snaps to nodes+edges. Hold T to temporarily disable snapping.
      const snapping = !tHeld;
      const p = quantizePoint(snapping ? snapPoint(p0, { allowNodes: true }) : p0);
      wallCurrentNode = { x: p.x, y: p.y };
      wallStart = { x: p.x, y: p.y };
      wallPreviewEnd = { x: p.x, y: p.y };
      wallNodes.push({ x: p.x, y: p.y });
      wallStartIsNode = true;
      // Overlay is drawn on cursor canvas; mask export is rendered from wallSegments.
      wallLockAxis = null;
      wallTracing = true;
      setModeStatus('move mouse, click=commit, A=node, Esc=stop, T=no-snap');
    } else {
      // While tracing: left-click commits the current segment (node) AND resets direction selection.
      if (wallStart && wallPreviewEnd) {
        const minLen = 2;
        if (dist(wallStart, wallPreviewEnd) >= minLen) {
          const end = quantizePoint(wallPreviewEnd);
          const w = Number(brush.value);

          // Default behavior: attempt true edge-lock continuation when snapping is enabled.
          if (!tHeld) {
            const locked = _computeEdgeLockedSideSegment(wallStart, end, p0, w);
            if (locked) {
              const aEdge = quantizePoint(locked.a);
              const bEdge = quantizePoint(locked.b);
              const rendered = _renderedCenterlineForSegment({
                a: aEdge,
                b: bEdge,
                w,
                anchor: 'side',
                sideSign: locked.sideSign,
              });
              wallSegments.push({
                a: { x: aEdge.x, y: aEdge.y },
                b: { x: bEdge.x, y: bEdge.y },
                w,
                anchor: 'side',
                sideSign: locked.sideSign,
                nodeA: wallStartIsNode,
                nodeB: true,
              });
              wallNodes.push({ x: rendered.b.x, y: rendered.b.y });
              wallCurrentNode = { x: rendered.b.x, y: rendered.b.y };
              wallStart = { x: rendered.b.x, y: rendered.b.y };
              wallPreviewEnd = { x: rendered.b.x, y: rendered.b.y };
            } else {
              wallSegments.push({
                a: { x: wallStart.x, y: wallStart.y },
                b: { x: end.x, y: end.y },
                w,
                anchor: 'center',
                sideSign: 0,
                nodeA: wallStartIsNode,
                nodeB: true,
              });
              wallNodes.push({ x: end.x, y: end.y });
              wallCurrentNode = { x: end.x, y: end.y };
              wallStart = { x: end.x, y: end.y };
              wallPreviewEnd = { x: end.x, y: end.y };
            }
          } else {
            // T held => no-snap mode, so commit as a normal centerline segment.
            wallSegments.push({
              a: { x: wallStart.x, y: wallStart.y },
              b: { x: end.x, y: end.y },
              w,
              anchor: 'center',
              sideSign: 0,
              nodeA: wallStartIsNode,
              nodeB: true,
            });
            wallNodes.push({ x: end.x, y: end.y });
            wallCurrentNode = { x: end.x, y: end.y };
            wallStart = { x: end.x, y: end.y };
            wallPreviewEnd = { x: end.x, y: end.y };
          }

          wallStartIsNode = true;

          // New segment axis should depend on NEW mouse movement.
          wallLockAxis = null;
        }
      }

      setModeStatus('committed');
    }

    // Keep the Project v1 floor in sync so elevations/3D are coherent.
    _ensureProjectV1ForImage();
    _syncManualWallsIntoActiveFloor();

    currentCursorPt = wallStart || (!tHeld ? snapPoint(p0, { allowNodes: true }) : p0);
    cursorVisible = true;
    drawStabilizedCursor(currentCursorPt);
    return;
  }

  if (mode.value === 'openings') {
    openingsDrawing = true;
    openingsErase = evt.button === 2 || (evt.buttons & 2) === 2;
    try {
      maskCanvas.setPointerCapture(evt.pointerId);
    } catch {}

    openingsLastPt = p0;
    currentCursorPt = p0;
    cursorVisible = true;
    drawStabilizedCursor(p0);
    drawOpeningsLine(p0, p0, openingsErase);
    setModeStatus(openingsErase ? 'erasing' : 'painting');
    return;
  }

  // Freehand draw/erase (press-drag)
  drawing = true;
  maskCanvas.setPointerCapture(evt.pointerId);

  // Freehand draw/erase
  const p = p0;
  lastPt = p;
  currentCursorPt = p;
  cursorVisible = true;
  drawStabilizedCursor(p);
  drawLine(p, p);
  setModeStatus();
});

maskCanvas.addEventListener('lostpointercapture', () => {
  // If capture is lost (e.g., window focus changes), keep tracing state but stop forcing capture.
  wallPointerId = null;
});

maskCanvas.addEventListener('pointermove', (evt) => {
  if (mode.value === 'elevations_view') {
    if (!elevationsViewActive) return;
    if (!elevDrag) return;

    const raw = project3d?._rawProject;
    if (!raw) return;

    const p = getCanvasPoint(evt);
    const cache = _elevRenderCache.get(elevDrag.side);
    if (!cache) return;

    if (elevDrag.kind === 'storyTop') {
      const f = _elevGetFloorById(raw, elevDrag.floorId);
      if (!f) return;
      const z0 = Number(f.z0_m ?? 0);
      const z1 = cache.invV(p.y);
      const nextH = Math.max(0.8, z1 - z0);
      f.story_height_m = nextH;
      _drawElevationsView();
      return;
    }

    if (elevDrag.kind === 'ridgeTop') {
      const f = _elevGetFloorById(raw, elevDrag.floorId);
      if (!f) return;
      const roof = ensureFloorRoof(f);
      const z0 = Number(f.z0_m ?? 0);
      const vAbs = cache.invV(p.y);
      const rel = vAbs - z0;
      const minRel = Math.max(Number(f.story_height_m ?? 2.7) + 0.2, 0.8);
      roof.ridge_y_m = Math.max(minRel, rel);
      _drawElevationsView();
      if (view3dActive) _setThreeModelFromCurrentData();
      return;
    }

    if (elevDrag.kind === 'opening') {
      const f = _elevGetFloorById(raw, elevDrag.floorId);
      if (!f || !Array.isArray(f.openings)) return;
      const o = f.openings.find((x) => x && x.id === elevDrag.openingId);
      if (!o) return;

      const start = elevDrag.startUV;
      if (!start) return;
      const dv = cache.invV(p.y) - cache.invV(elevDrag.startPt.y);

      let v0 = start.v0;
      let v1 = start.v1;

      if (elevDrag.handle === 'body') {
        if (o.kind === 'door') {
          v1 = start.v1 + dv;
          v0 = start.v0;
        } else {
          v0 = start.v0 + dv;
          v1 = start.v1 + dv;
        }
      } else if (elevDrag.handle === 'top') {
        v1 = start.v1 + dv;
      } else if (elevDrag.handle === 'bottom') {
        if (o.kind === 'door') {
          // Door bottom stays at the floor.
          v0 = start.v0;
        } else {
          v0 = start.v0 + dv;
        }
      }

      // IMPORTANT: Elevations never changes plan placement (wall_id/a/b). Only heights.
      _elevApplyOpeningHeightsOnly(f, o, v0, v1);
      _drawElevationsView();
      return;
    }

    return;
  }

  if (mode.value === 'view3d') return;
  if (mode.value === 'align_floors') {
    const p = getCanvasPoint(evt);
    _floorAlignerPointerMove(p, evt);
    return;
  }

  if (!imagePath) return;
  const raw = getCanvasPoint(evt);

  if (mode.value === 'roof_ridge') {
    if (!roofRidgeDrag) {
      currentCursorPt = raw;
      cursorVisible = true;
      drawStabilizedCursor(raw);
      return;
    }

    const proj = project3d?._rawProject;
    const f = _activeFloorFromRaw(proj);
    if (!f) return;
    const pxPerM = _pxPerMFromWalls();
    const pts = _ridgePtsPxForFloor(f, pxPerM);
    const idx = roofRidgeDrag.idx;
    if (idx >= 0 && idx < pts.length) {
      pts[idx] = { x: raw.x, y: raw.y };
      _setRidgePtsPxForFloor(f, pxPerM, pts);
      drawStabilizedCursor(raw);
      if (view3dActive) _setThreeModelFromCurrentData();
    }
    return;
  }

  if (mode.value === 'roof_flat') {
    const raw = getCanvasPoint(evt);
    if (roofFlatDrag) {
      roofFlatDrag.curPx = { x: raw.x, y: raw.y };
      currentCursorPt = raw;
      cursorVisible = true;
      drawStabilizedCursor(raw);
      return;
    }
    currentCursorPt = raw;
    cursorVisible = true;
    drawStabilizedCursor(raw);
    return;
  }

  // Raw mouse movement (no stabilization).
  let cursorPt = raw;

  if (mode.value === 'walls') {
    if (wallTracing && wallStart) {
      // 1) lock (or bypass with Alt)
      let candidate = applyWallHardAxisLock(cursorPt, wallStart, evt);

      // 2) snap (but keep the locked coordinate pinned)
      // Default: snap to nodes+edges.
      // During opening placement (between RMB clicks), do NOT snap to edges;
      // it can shift the wall sideways and cause overlaps.
      const allowSnap = !tHeld && !wallOpeningStart;
      const snapped = allowSnap ? snapPoint(candidate, { allowNodes: true }) : candidate;
      if (!isAltDown(evt) && wallLockAxis && wallStart) {
        candidate = wallLockAxis === 'h'
          ? { x: snapped.x, y: wallStart.y }
          : { x: wallStart.x, y: snapped.y };
      } else {
        candidate = snapped;
      }

      candidate = quantizePoint(candidate);
      wallPreviewEnd = candidate;
      cursorPt = candidate;

      // Status makes it obvious whether axis lock engaged.
      setModeStatus(wallLockAxis ? 'locked' : 'choosing…');
    }

    currentCursorPt = cursorPt;
    cursorVisible = true;
    drawStabilizedCursor(cursorPt);
    return;
  }

  if (mode.value === 'openings') {
    if (openingsDrawing) {
      const minStep = Math.max(1, Number(brush.value) * 0.1);
      if (openingsLastPt && dist(openingsLastPt, cursorPt) >= minStep) {
        drawOpeningsLine(openingsLastPt, cursorPt, openingsErase);
        openingsLastPt = cursorPt;
      }
    }

    currentCursorPt = cursorPt;
    cursorVisible = true;
    drawStabilizedCursor(cursorPt);
    return;
  }

  if (mode.value === 'edit_openings') {
    if (editDrag) {
      const o = openingsEditable.find((x) => x.id === editDrag.id);
      if (o) {
        // Ensure we have a segment basis.
        if (o.segIndex == null || o.segIndex < 0) {
          const nn = _nearestWallSegment(o.center);
          if (nn.segIndex >= 0) {
            o.segIndex = nn.segIndex;
            const s = wallSegmentsForEdit[o.segIndex];
            o.u = _unitVec(_sub(s.b, s.a));
            o.n = _normalFromU(o.u);
          }
        }

        const u = o.u;
        const delta = _sub(cursorPt, editDrag.startPt);
        const du = _dot(delta, u);

        if (editDrag.kind === 'move') {
          let nextCenter = _add(editDrag.startCenter, _mul(u, du));
          if (o.segIndex != null && o.segIndex >= 0) {
            const s = wallSegmentsForEdit[o.segIndex];
            const { q } = _closestPointOnSegment2(nextCenter, s.a, s.b);
            nextCenter = q;
          }
          o.center = nextCenter;
        } else {
          const sign = editDrag.kind === 'endA' ? -1 : 1;
          const nextLen = Math.max(10, editDrag.startLength + sign * du * 2);
          o.length = nextLen;
        }
      }

      currentCursorPt = cursorPt;
      cursorVisible = true;
      drawStabilizedCursor(cursorPt);
      return;
    }

    currentCursorPt = cursorPt;
    cursorVisible = true;
    drawStabilizedCursor(cursorPt);
    return;
  }

  // Freehand draw/erase
  if (drawing) {
    const minStep = Math.max(1, Number(brush.value) * 0.1);
    if (lastPt && dist(lastPt, cursorPt) >= minStep) {
      drawLine(lastPt, cursorPt);
      lastPt = cursorPt;
    }
  }

  currentCursorPt = cursorPt;
  cursorVisible = true;
  drawStabilizedCursor(cursorPt);
});

maskCanvas.addEventListener('pointerup', (evt) => {
  if (mode.value === 'elevations_view') {
    elevDrag = null;
    try {
      maskCanvas.releasePointerCapture(evt.pointerId);
    } catch {}
    _drawElevationsView();
    return;
  }

  if (mode.value === 'view3d') return;
  if (mode.value === 'align_floors') {
    _floorAlignerPointerUp(evt);
    setModeStatus('');
    return;
  }
  if (mode.value === 'walls') return;

  if (mode.value === 'roof_ridge') {
    roofRidgeDrag = null;
    try {
      maskCanvas.releasePointerCapture(evt.pointerId);
    } catch {}
    setModeStatus('');
    drawStabilizedCursor(currentCursorPt);
    return;
  }

  if (mode.value === 'roof_flat') {
    if (!roofFlatDrag) {
      try {
        maskCanvas.releasePointerCapture(evt.pointerId);
      } catch {}
      return;
    }

    const rawP = project3d?._rawProject;
    const f = _activeFloorFromRaw(rawP);
    const pxPerM = _pxPerMFromWalls();
    const footprint = Array.isArray(f?.footprint) ? f.footprint : null;

    const a = roofFlatDrag.startPx;
    const b = roofFlatDrag.curPx;
    roofFlatDrag = null;

    try {
      maskCanvas.releasePointerCapture(evt.pointerId);
    } catch {}

    if (!f || !Array.isArray(footprint) || footprint.length < 3) {
      setModeStatus('');
      drawStabilizedCursor(currentCursorPt);
      return;
    }

    const x0 = Math.min(a.x, b.x) / pxPerM;
    const y0 = Math.min(a.y, b.y) / pxPerM;
    const x1 = Math.max(a.x, b.x) / pxPerM;
    const y1 = Math.max(a.y, b.y) / pxPerM;

    // Ignore tiny rectangles.
    if (Math.abs(x1 - x0) < 0.05 || Math.abs(y1 - y0) < 0.05) {
      setModeStatus('too small');
      drawStabilizedCursor(currentCursorPt);
      return;
    }

    const corners = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    const ok = corners.every((p) => pointInPolygonOrOnEdge(p, footprint, 1e-6));
    if (!ok) {
      setModeStatus('must be fully inside footprint');
      drawStabilizedCursor(currentCursorPt);
      return;
    }

    const rects = _getFlatRoofRectsMetersForFloor(f);
    rects.push({ x0, y0, x1, y1 });
    _setFlatRoofRectsMetersForFloor(f, rects);
    setModeStatus(`rects=${rects.length}`);
    drawStabilizedCursor(currentCursorPt);
    if (view3dActive) _setThreeModelFromCurrentData();
    return;
  }

  if (mode.value === 'openings') {
    openingsDrawing = false;
    openingsLastPt = null;
    openingsErase = false;
    try {
      maskCanvas.releasePointerCapture(evt.pointerId);
    } catch {}
    return;
  }

  if (mode.value === 'edit_openings') {
    editDrag = null;
    try {
      maskCanvas.releasePointerCapture(evt.pointerId);
    } catch {}
    setModeStatus('');
    drawStabilizedCursor(currentCursorPt);
    return;
  }

  drawing = false;
  lastPt = null;
  // Keep showing stabilized cursor when not drawing.
  try {
    maskCanvas.releasePointerCapture(evt.pointerId);
  } catch {}
});

// Disable right-click menu so RMB can be used as an eraser in openings mode.
maskCanvas.addEventListener('contextmenu', (evt) => {
  evt.preventDefault();
});

// Walls mode: press 'A' to commit a node (corner) at the current preview end.
window.addEventListener('keydown', (evt) => {
  if (evt.key === 'Alt') {
    altHeld = true;
  }
  if (evt.key === 't' || evt.key === 'T') {
    tHeld = true;
  }
  if (evt.key === 'q' || evt.key === 'Q') {
    qHeld = true;
    return;
  }
  if (evt.key === 'Tab') {
    if (mode.value === 'walls') {
      evt.preventDefault();
      // Cycle: Middle -> Left -> Right -> Middle ...
      wallEdgeLockSide = wallEdgeLockSide === 0 ? 1 : wallEdgeLockSide === 1 ? -1 : 0;
      setModeStatus('edge toggled');
      if (cursorVisible && currentCursorPt) drawStabilizedCursor(currentCursorPt);
    }
    return;
  }

  // Elevations editor hotkeys
  if (mode.value === 'elevations_view') {
    if (evt.key === 'Escape') {
      elevDrag = null;
      elevSelection = null;
      setModeStatus('');
      _drawElevationsView();
      return;
    }

    if (evt.key === 'Delete' || evt.key === 'Backspace') {
      // Keep elevations vertical-only: placement and membership come from Floor plan.
      if (elevSelection && elevSelection.type === 'opening') {
        evt.preventDefault();
        setStatus('Delete/move/add openings in Floor plan; Elevations edits heights only');
      }
      return;
    }
  }

  if (mode.value !== 'walls') return;
  if (!wallTracing || !wallStart || !wallPreviewEnd) return;

  if (evt.key === 'a' || evt.key === 'A') {
    evt.preventDefault();

    const minLen = 2;
    if (dist(wallStart, wallPreviewEnd) >= minLen) {
      const end = quantizePoint(wallPreviewEnd);
      const w = Number(brush.value);

      if (!tHeld) {
        const locked = _computeEdgeLockedSideSegment(wallStart, end, currentCursorPt || end, w);
        if (locked) {
          const aEdge = quantizePoint(locked.a);
          const bEdge = quantizePoint(locked.b);
          const rendered = _renderedCenterlineForSegment({
            a: aEdge,
            b: bEdge,
            w,
            anchor: 'side',
            sideSign: locked.sideSign,
          });
          wallSegments.push({
            a: { x: aEdge.x, y: aEdge.y },
            b: { x: bEdge.x, y: bEdge.y },
            w,
            anchor: 'side',
            sideSign: locked.sideSign,
            nodeA: wallStartIsNode,
            nodeB: true,
          });
          wallNodes.push({ x: rendered.b.x, y: rendered.b.y });
          wallCurrentNode = { x: rendered.b.x, y: rendered.b.y };
        } else {
          wallSegments.push({
            a: { x: wallStart.x, y: wallStart.y },
            b: { x: end.x, y: end.y },
            w,
            anchor: 'center',
            sideSign: 0,
            nodeA: wallStartIsNode,
            nodeB: true,
          });
          wallNodes.push({ x: end.x, y: end.y });
          wallCurrentNode = { x: end.x, y: end.y };
        }
      } else {
        wallSegments.push({
          a: { x: wallStart.x, y: wallStart.y },
          b: { x: end.x, y: end.y },
          w,
          anchor: 'center',
          sideSign: 0,
          nodeA: wallStartIsNode,
          nodeB: true,
        });
        wallNodes.push({ x: end.x, y: end.y });
        wallCurrentNode = { x: end.x, y: end.y };
      }

      wallStartIsNode = true;

      // Next segment starts here. Axis lock is NOT reset by A anymore;
      // click to reset direction selection when you want to change direction.
      wallStart = { x: wallCurrentNode.x, y: wallCurrentNode.y };
      wallPreviewEnd = { x: wallCurrentNode.x, y: wallCurrentNode.y };
      // Keep tracing ON; user continues moving for next segment.
      setModeStatus('node placed, continue');
      currentCursorPt = wallStart;
      cursorVisible = true;
      drawStabilizedCursor(wallStart);
    }
  }

  if (evt.key === 'Escape') {
    evt.preventDefault();
    wallTracing = false;
    wallStart = null;
    wallPreviewEnd = null;
    wallLockAxis = null;
    if (wallPointerId != null) {
      try {
        maskCanvas.releasePointerCapture(wallPointerId);
      } catch {}
    }
    wallPointerId = null;
    setModeStatus('stopped');
  }
});

window.addEventListener('keyup', (evt) => {
  if (evt.key === 'Alt') {
    altHeld = false;
  }
  if (evt.key === 't' || evt.key === 'T') {
    tHeld = false;
  }
  if (evt.key === 'q' || evt.key === 'Q') {
    qHeld = false;
  }
});

maskCanvas.addEventListener('pointerleave', () => {
  cursorVisible = false;
  currentCursorPt = null;
  clearCursorOverlay();
});

maskCanvas.addEventListener('pointerenter', () => {
  if (!imagePath) return;
  cursorVisible = true;
});

brush.addEventListener('input', () => {
  setBrushLabel();
  if (cursorVisible && currentCursorPt) drawStabilizedCursor(currentCursorPt);
});

mode.addEventListener('change', () => {
  _syncStripsFromMode();

  // Section-style modes that don't require an image.
  if (mode.value === 'align_floors') {
    // Allow entering the floor-aligner demo even when no image is loaded.
    floorAlignerLayout = 'split';
    if (elevationsViewActive) _exitElevationsView();
    if (view3dActive) _exit3DView();
    _enterFloorAlignerDemo();
    return;
  }
  if (mode.value === 'view3d') {
    if (floorAlignerActive) _exitFloorAlignerDemo();
    if (elevationsViewActive) _exitElevationsView();
    _enter3DView();
    return;
  }
  if (mode.value === 'elevations_view') {
    if (floorAlignerActive) _exitFloorAlignerDemo();
    if (view3dActive) _exit3DView();
    _enterElevationsView();
    setModeStatus();
    return;
  }

  // Leaving special views.
  if (floorAlignerActive) _exitFloorAlignerDemo();
  if (elevationsViewActive) _exitElevationsView();
  if (view3dActive) _exit3DView();

  // Restore raster viewport (sizes + base image) when returning to standard tools.
  if (imagePath) {
    _restoreRasterViewportToImage();
    drawBaseImage();
  }

  // Ensure the correct viewport is visible for standard raster tools.
  // (Prevents the app from looking "dead" or cluttered after switching sections.)
  threeWrap.hidden = true;
  if (!imagePath) {
    canvasWrap.hidden = true;
    emptyState.hidden = false;
  } else {
    emptyState.hidden = true;
    canvasWrap.hidden = false;
  }

  if (!imagePath) return;

  if (mode.value === 'openings') redrawOpeningsHintPreview();

  setModeStatus();
  drawStabilizedCursor(currentCursorPt);
});

btnExport3D.addEventListener('click', async () => {
  if (!view3dActive) return;
  try {
    await _ensureThreeModules();
    if (!_three) _setThreeModelFromCurrentData();
  } catch (e) {
    console.error(e);
    setStatus('3D import failed (see console)');
    return;
  }
  if (!_three || !_three.modelRoot) {
    setStatus('3D not initialized');
    return;
  }

  try {
    setStatus('Exporting 3D...');
    const exporter = new GLTFExporter();

    // Export only the model root (omit grid).
    const toExport = _three.modelRoot;

    const glb = await new Promise((resolve, reject) => {
      exporter.parse(
        toExport,
        (res) => resolve(res),
        (err) => reject(err),
        { binary: true, onlyVisible: true },
      );
    });

    if (!(glb instanceof ArrayBuffer)) {
      setStatus('Export failed: unexpected exporter output');
      return;
    }

    const b64 = _b64FromArrayBuffer(glb);
    const saved = await window.api.saveBytes(b64, 'house.glb', [{ name: 'glTF Binary', extensions: ['glb'] }]);
    if (!saved) {
      setStatus('Export canceled');
      return;
    }
    setStatus('Exported 3D: ' + saved.savedPath);
  } catch (e) {
    setStatus('Export failed');
    console.error(e);
  }
});

// Scrollwheel controls brush thickness when hovering the canvas.
// (Prevents page/viewport scroll so it feels like a drawing app.)
maskCanvas.addEventListener(
  'wheel',
  (evt) => {
    if (mode.value === 'elevations_view' || mode.value === 'view3d') return;
    if (!imagePath) return;
    evt.preventDefault();

    const min = Number(brush.min);
    const max = Number(brush.max);
    const step = 2;
    const dir = evt.deltaY < 0 ? 1 : -1; // wheel up => bigger

    const next = Math.max(min, Math.min(max, Number(brush.value) + dir * step));
    brush.value = String(next);
    setBrushLabel();
    if (cursorVisible && currentCursorPt) drawStabilizedCursor(currentCursorPt);
  },
  { passive: false },
);


btnClear.addEventListener('click', () => {
  if (!imagePath) return;
  clearMask();
  resetWallTool();
  clearOpeningsHint();
  setStatus('Mask cleared');
});

btnSave.addEventListener('click', async () => {
  if (!imagePath) return;
  // Export format required by engine:
  // - exact image resolution
  // - black background
  // - white scribble
  // - strictly binary pixels (0/255), no anti-alias grays
  const out = document.createElement('canvas');
  out.width = maskCanvas.width;
  out.height = maskCanvas.height;
  const outCtx = out.getContext('2d', { willReadFrequently: true });

  if (wallSegments && wallSegments.length > 0) {
    renderWallsMaskTo(outCtx, out.width, out.height);
  } else {
    outCtx.fillStyle = 'black';
    outCtx.fillRect(0, 0, out.width, out.height);
    outCtx.drawImage(maskCanvas, 0, 0);
  }

  binarizeCanvas(outCtx, out.width, out.height);
  const dataUrl = out.toDataURL('image/png');
  const baseName = imagePath.split(/[/\\]/).pop().replace(/\.[^/.]+$/, '');
  const defaultName = baseName + '_scribble_mask.png';

  // Also export vector strokes when using Walls mode.
  // This lets the engine skip raster skeletonization (major source of jitter/gaps).
  const extraFiles = [];
  if (wallSegments && wallSegments.length > 0) {
    const strokes = wallSegments.map((s) => [
      [Number(s.a.x), Number(s.a.y)],
      [Number(s.b.x), Number(s.b.y)],
    ]);
    const opening_cuts = (wallOpenings || []).map((o) => ({
      a: [Number(o.a.x), Number(o.a.y)],
      b: [Number(o.b.x), Number(o.b.y)],
      w: Number(o.w || brush.value),
    }));
    const scribble = {
      image_size: [Number(maskCanvas.width), Number(maskCanvas.height)],
      strokes,
      opening_cuts,
    };

    const jsonName = defaultName.replace(/_scribble_mask\.png$/i, '_scribble.json');
    extraFiles.push({ fileName: jsonName, content: JSON.stringify(scribble) });
  }

  // Always export openings hint mask (if any strokes exist it will be non-empty; if empty, it's harmless).
  // Stored as its own PNG next to the scribble mask.
  const oh = document.createElement('canvas');
  oh.width = maskCanvas.width;
  oh.height = maskCanvas.height;
  const ohCtx = oh.getContext('2d', { willReadFrequently: true });
  ohCtx.fillStyle = 'black';
  ohCtx.fillRect(0, 0, oh.width, oh.height);
  ohCtx.drawImage(openingsHintCanvas, 0, 0);
  binarizeCanvas(ohCtx, oh.width, oh.height);
  const openingsDataUrl = oh.toDataURL('image/png');
  const openingsName = baseName + '_openings_hint_mask.png';
  extraFiles.push({ fileName: openingsName, content: openingsDataUrl });

  setStatus('Saving...');
  const res = await window.api.savePng(dataUrl, defaultName, extraFiles);
  if (!res) {
    setStatus('Save canceled');
    return;
  }
  if (res.extras && res.extras.length) {
    setStatus('Saved: ' + res.savedPath + ' (+extras)');
  } else {
    setStatus('Saved: ' + res.savedPath);
  }
});

btnLoadRun.addEventListener('click', async () => {
  await _loadRunOutputsFromDialog();
  if (runArtifacts) _setAiOverlayFromRunPaths(runArtifacts.paths);
});

btnSaveOpenings.addEventListener('click', async () => {
  if (!runArtifacts) return;
  const out = {
    source: runArtifacts.openings?.source ?? null,
    runDir: runArtifacts.paths?.runDir ?? null,
    thickness_px: openingsEditable.length ? openingsEditable[0].thickness : null,
    openings: openingsEditable.map((o) => {
      const corners = _orientedRectCorners(o);
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const ax0 = Math.min(...xs);
      const ay0 = Math.min(...ys);
      const ax1 = Math.max(...xs);
      const ay1 = Math.max(...ys);
      const angle = Math.atan2(o.u.y, o.u.x);
      return {
        id: o.id,
        cls: o.cls,
        name: o.name,
        conf: o.conf,
        xyxy: [ax0, ay0, ax1, ay1],
        oriented: {
          center: [o.center.x, o.center.y],
          angle_rad: angle,
          length: o.length,
          thickness: o.thickness,
          corners: corners.map((p) => [p.x, p.y]),
        },
        segIndex: o.segIndex,
      };
    }),
  };

  const defaultDir = runArtifacts.paths?.runDir || null;
  setStatus('Saving edited openings...');
  const res = await window.api.saveJson(JSON.stringify(out, null, 2), 'openings_edited.json', defaultDir);
  if (!res) {
    setStatus('Save openings canceled');
    return;
  }
  setStatus('Saved edited openings: ' + res.savedPath);
});

btnOpen.addEventListener('click', async () => {
  try {
    setStatus('Opening image...');
    if (!window.api || typeof window.api.openImage !== 'function') {
      setStatus('Open Image failed: window.api missing');
      console.error('window.api missing', window.api);
      return;
    }
    const res = await window.api.openImage();
  if (!res) {
    setStatus('Open canceled');
    return;
  }

  imagePath = res.imagePath;
  const url = window.api.toFileUrl(imagePath);

  await new Promise((resolve, reject) => {
    img = new Image();
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });

  // Set internal canvas resolution to image pixels
  viewCanvas.width = img.naturalWidth;
  viewCanvas.height = img.naturalHeight;
  maskCanvas.width = img.naturalWidth;
  maskCanvas.height = img.naturalHeight;
  cursorCanvas.width = img.naturalWidth;
  cursorCanvas.height = img.naturalHeight;

  openingsHintCanvas.width = img.naturalWidth;
  openingsHintCanvas.height = img.naturalHeight;

  // Display size: fit to viewport width with CSS, keep correct pointer mapping using getBoundingClientRect
  viewCanvas.style.width = 'min(1200px, 100%)';
  viewCanvas.style.height = 'auto';
  maskCanvas.style.width = viewCanvas.style.width;
  maskCanvas.style.height = viewCanvas.style.height;
  cursorCanvas.style.width = viewCanvas.style.width;
  cursorCanvas.style.height = viewCanvas.style.height;

  emptyState.hidden = true;
  canvasWrap.hidden = false;

  clearMask();
  clearOpeningsHint();
  clearCursorOverlay();
  drawBaseImage();

  _syncAiValidatorUiVisibility();

  btnClear.disabled = false;
  btnSave.disabled = false;
  if (btnLoadRun) btnLoadRun.disabled = false;
  if (btnSaveOpenings) btnSaveOpenings.disabled = true;
  btnLoadRun.disabled = false;
  btnSaveOpenings.disabled = true;

  sizeText.textContent = `Image: ${img.naturalWidth}x${img.naturalHeight}`;

  // Create a minimal Project v1 so floors/elevations work immediately.
  _ensureProjectV1ForImage();
  _syncManualWallsIntoActiveFloor();

  setStatus('Ready');
  } catch (e) {
    console.error(e);
    setStatus('Open Image error (see console)');
  }
});

btnOpen3DJson.addEventListener('click', async () => {
  try {
    setStatus('Opening 3D JSON...');
    if (!window.api || typeof window.api.openJson !== 'function') {
      setStatus('Open 3D JSON failed: window.api missing');
      console.error('window.api missing', window.api);
      return;
    }

    const res = await window.api.openJson();
    if (!res) {
      setStatus('Open 3D JSON canceled');
      return;
    }

    const raw = JSON.parse(res.jsonText);
    if (!raw || raw.version !== 1 || raw.units !== 'm') {
      setStatus('Invalid JSON (expected version=1, units=m)');
      return;
    }

    const isProjectV1 = Array.isArray(raw.floors);
    const sourceFloor = isProjectV1 ? raw.floors?.[0] : raw;

    if (!sourceFloor || !Array.isArray(sourceFloor.walls)) {
      setStatus(isProjectV1 ? 'Invalid project JSON (floors[0].walls missing)' : 'Invalid 3D JSON (walls missing)');
      return;
    }

    const walls = sourceFloor.walls
      .map((w) => {
        const a = w?.a;
        const b = w?.b;
        if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return null;
        return {
          a: { x: Number(a[0]), y: Number(a[1]) },
          b: { x: Number(b[0]), y: Number(b[1]) },
          t_m: Number(w.thickness_m ?? 0.2),
          id: typeof w.id === 'string' ? w.id : undefined,
        };
      })
      .filter(Boolean);

    const openingsSrc = Array.isArray(sourceFloor.openings)
      ? sourceFloor.openings
      : Array.isArray(sourceFloor.openings) // keep for future
        ? sourceFloor.openings
        : isProjectV1
          ? []
          : raw.openings || [];

    const openings = (openingsSrc || [])
      .map((o) => {
        const a = o?.a;
        const b = o?.b;
        if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return null;
        return {
          a: { x: Number(a[0]), y: Number(a[1]) },
          b: { x: Number(b[0]), y: Number(b[1]) },
          t_m: Number(o.thickness_m ?? 0.2),
          kind: typeof o.kind === 'string' ? o.kind : undefined,
          sill_m: Number.isFinite(Number(o.sill_m)) ? Number(o.sill_m) : undefined,
          head_m: Number.isFinite(Number(o.head_m)) ? Number(o.head_m) : undefined,
          height_m: Number.isFinite(Number(o.height_m)) ? Number(o.height_m) : undefined,
          id: typeof o.id === 'string' ? o.id : undefined,
          wall_id: typeof o.wall_id === 'string' ? o.wall_id : undefined,
        };
      })
      .filter(Boolean);

    const storyHeight = isProjectV1
      ? Number(sourceFloor.story_height_m ?? 2.7)
      : Number(raw.story_height_m ?? 2.7);

    project3d = {
      sourcePath: res.jsonPath,
      story_height_m: storyHeight,
      walls,
      openings,
      // For future expansion: we keep the raw project around.
      _rawProject: isProjectV1 ? raw : undefined,
      _activeFloorId: isProjectV1 && typeof sourceFloor.id === 'string' ? sourceFloor.id : undefined,
    };

    // Update multi-floor UI (floor selector + show-all toggle).
    _syncFloorControlsFromProject();

    if (btnSaveProject) btnSaveProject.disabled = false;

    btnExport3D.disabled = walls.length === 0;
    if (view3dActive) {
      _setThreeModelFromCurrentData();
    }

    setStatus((isProjectV1 ? 'Loaded Project v1: ' : 'Loaded 3D JSON: ') + res.jsonPath);
  } catch (e) {
    console.error(e);
    setStatus('Failed to load 3D JSON');
  }
});

if (btnSaveProject) {
  btnSaveProject.addEventListener('click', async () => {
    try {
      if (!project3d) return;
      if (!window.api || typeof window.api.saveJson !== 'function') {
        setStatus('Save Project failed: window.api missing');
        console.error('window.api missing', window.api);
        return;
      }

      const raw = project3d._rawProject;
      const out =
        raw ||
        {
          version: 1,
          units: 'm',
          floors: [
            {
              id: 'floor0',
              name: 'Floor 0',
              z0_m: 0,
              story_height_m: Number(project3d.story_height_m ?? 2.7),
              walls: (project3d.walls || []).map((w, i) => ({
                id: typeof w.id === 'string' ? w.id : `w${i}`,
                a: [Number(w.a.x), Number(w.a.y)],
                b: [Number(w.b.x), Number(w.b.y)],
                thickness_m: Number(w.t_m ?? 0.2),
              })),
              openings: (project3d.openings || []).map((o, i) => ({
                id: typeof o.id === 'string' ? o.id : `o${i}`,
                wall_id: typeof o.wall_id === 'string' ? o.wall_id : undefined,
                kind: typeof o.kind === 'string' ? o.kind : 'window',
                a: [Number(o.a.x), Number(o.a.y)],
                b: [Number(o.b.x), Number(o.b.y)],
                thickness_m: Number(o.t_m ?? 0.2),
                sill_m: Number.isFinite(Number(o.sill_m)) ? Number(o.sill_m) : undefined,
                head_m: Number.isFinite(Number(o.head_m)) ? Number(o.head_m) : undefined,
                height_m: Number.isFinite(Number(o.height_m)) ? Number(o.height_m) : undefined,
              })),
            },
          ],
          elevations: [],
        };

      const srcPath = typeof project3d.sourcePath === 'string' ? project3d.sourcePath : '';
      const parts = srcPath ? srcPath.split(/[/\\]/) : [];
      const srcFile = parts.length ? parts[parts.length - 1] : 'project_v1.json';
      const defaultDir = parts.length > 1 ? parts.slice(0, -1).join('\\') : null;
      const base = String(srcFile).replace(/\.json$/i, '');
      const defaultName = /_edited$/i.test(base) ? `${base}.json` : `${base}_edited.json`;

      setStatus('Saving project JSON...');
      const res = await window.api.saveJson(JSON.stringify(out, null, 2), defaultName, defaultDir);
      if (!res) {
        setStatus('Save project canceled');
        return;
      }
      setStatus('Saved project: ' + res.savedPath);
    } catch (e) {
      console.error(e);
      setStatus('Save Project failed (see console)');
    }
  });
}

setBrushLabel();

// If we reached here, the UI handlers are attached.
setStatus('UI ready');
