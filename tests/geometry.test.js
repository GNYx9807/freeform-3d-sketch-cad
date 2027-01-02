import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { autoCleanSketch, smoothOrganicStroke, generatePointsFromParams, hasSelfIntersection2D } from '../src/sketch/autoClean.js';
import { analyzeManifold } from '../src/geometry/manifold.js';
import { createExtrudeGeometry } from '../src/geometry/extrude.js';
import { createTubeGeometry, createRibbonGeometry } from '../src/geometry/tube.js';
import { createLoftGeometry } from '../src/geometry/loft.js';
import { performBoolean, evaluateLiveBooleanMode } from '../src/geometry/boolean.js';
import { createMirroredGeometry, findLinkedMirrorPartner, mirrorTransformAcrossX, syncMirrorGeometryAcrossX } from '../src/geometry/mirror.js';
import { buildBinarySTL, evaluateExportPrintReadiness } from '../src/geometry/export.js';
import { createShellGeometry } from '../src/geometry/shell.js';
import { applyLayFlatToSolid, computeLayFlatQuaternion, computeSolidWorldBBox } from '../src/geometry/layFlat.js';
import { build3MF, readZipEntries } from '../src/geometry/export3mf.js';
import { validateDesignPayload } from '../src/ai/designSchema.js';
import { reconstructDesign } from '../src/ai/reconstructor.js';
import { createMcpHandler, MCP_TOOLS } from '../mcp/server.js';
import { parseSTLBuffer, parseOBJText, validateSTLBuffer } from '../src/geometry/importMesh.js';
import { resizeSketchToDimension, resizeSolidAnchored, scaleSolidToMeasuredDistance } from '../src/geometry/dimensions.js';
import { createLinearArray, createCircularArray } from '../src/geometry/array.js';
import { createFastenerCutterGeometry, getFastenerDimensions, orientGeometryToSurface } from '../src/geometry/fasteners.js';
import { computeAlignedPlaneOffset, projectWorldPointOntoPlane, resolveDepthAlignmentForSnap, pickAutoPlaneWithHysteresis, computeLookAtPlaneCameraPose, intersectWorkplaneSafe, PLANE_PRESETS } from '../src/interaction/workplane.js';
import { tryAutoChainSketch, getSketchWorldPoints } from '../src/sketch/chain.js';
import { AppState, sanitizeSnapshot, serializeGeometryBinary, deserializeGeometry, applySelectionClick } from '../src/core/state.js';
import { createAutosaveStore, AutosaveManager } from '../src/storage/autosave.js';
import { computeSceneSolidMetrics, getMetricsCacheStats, resetMetricsCacheStats } from '../src/geometry/metricsCache.js';
import { createNumpadState, applyNumpadKey, commitNumpadValue } from '../src/ui/floatingNumpad.js';
import { findClosestPointOnSegment3D, extractFeatureEdges, pickBestSnapCandidate } from '../src/interaction/sketchSnap.js';
import { computeSolidPushPullAnchor } from '../src/interaction/pushPullGizmo.js';
import { sliceSolidWithCurve } from '../src/modeling/sliceTool.js';
import { computeCalibrationScaleFactor } from '../src/scene/referenceImage.js';
import { buildRectPoints2D, buildCirclePoints2D, snapPoint2DToGrid } from '../src/sketch/shapes2d.js';
import { getViewCubePose, computeZoomToFitPose, getAdjacentViewCubeFace } from '../src/ui/ViewCube.js';
import { stabilizeStrokePoints, DigitizerSpikeGuard } from '../src/sketch/stabilizer.js';
import { captureWebGLCreationError } from '../src/scene/SceneManager.js';
import { detectQuickShape, snapAngle2D, shouldTriggerLongPress } from '../src/sketch/quickShape.js';
import { shouldSnapDuringMove, shouldIgnorePointerDuringDraw, InputRouter } from '../src/interaction/inputRouter.js';

const XZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 0, -1),
  normal: new THREE.Vector3(0, 1, 0),
};

test('autoCleanSketch recognizes and snaps a noisy line', () => {
  const pts = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const x = t * 60;
    const y = Math.sin(t * Math.PI * 3) * 1.2 + t * 2.5; // slight tilt (~2.4 deg) + jitter
    pts.push({ x, y });
  }
  const res = autoCleanSketch(pts);
  assert.equal(res.type, 'line');
  assert.equal(res.closed, false);
  assert.ok(Math.abs(res.params.angleDeg) < 0.5, `Expected snapped 0° angle, got ${res.params.angleDeg}`);
  assert.ok(res.params.length > 55 && res.params.length < 65);
});

test('autoCleanSketch recognizes a noisy closed circle', () => {
  const pts = [];
  const cx = 12, cy = -8, r = 25;
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const wobble = Math.sin(i * 3.1) * 1.3;
    pts.push({ x: cx + Math.cos(a) * (r + wobble), y: cy + Math.sin(a) * (r + wobble) });
  }
  pts.push({ x: pts[0].x + 1.5, y: pts[0].y - 1.0 });
  const res = autoCleanSketch(pts);
  assert.equal(res.type, 'circle');
  assert.equal(res.closed, true);
  assert.ok(Math.abs(res.params.cx - cx) < 2, `cx=${res.params.cx}`);
  assert.ok(Math.abs(res.params.cy - cy) < 2, `cy=${res.params.cy}`);
  assert.ok(Math.abs(res.params.radius - r) < 2, `radius=${res.params.radius}`);
});

test('autoCleanSketch recognizes a noisy closed rectangle', () => {
  const pts = [];
  const w = 50, h = 30;
  const corners = [
    { x: -w / 2, y: -h / 2 },
    { x: w / 2, y: -h / 2 },
    { x: w / 2, y: h / 2 },
    { x: -w / 2, y: h / 2 },
  ];
  for (let e = 0; e < 4; e++) {
    const a = corners[e];
    const b = corners[(e + 1) % 4];
    for (let i = 0; i < 8; i++) {
      const t = i / 8;
      pts.push({
        x: a.x + (b.x - a.x) * t + (Math.sin(i * 2.3 + e) * 0.8),
        y: a.y + (b.y - a.y) * t + (Math.cos(i * 1.7 + e) * 0.8),
      });
    }
  }
  pts.push({ x: pts[0].x + 1, y: pts[0].y + 1 });
  const res = autoCleanSketch(pts);
  assert.equal(res.type, 'rectangle');
  assert.equal(res.closed, true);
  assert.ok(Math.abs(Math.max(res.params.width, res.params.height) - 50) < 3);
  assert.ok(Math.abs(Math.min(res.params.width, res.params.height) - 30) < 3);
});

test('Extrude (plain + beveled) produces watertight positive-volume solids', () => {
  const rectPts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 20, angleDeg: 0 });
  const plain = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 10, bevel: 0 });
  const aPlain = analyzeManifold(plain);
  assert.equal(aPlain.openEdges, 0);
  assert.equal(aPlain.nonManifoldEdges, 0);
  assert.equal(aPlain.isWatertight, true);
  assert.ok(Math.abs(aPlain.volumeCm3 - 8.0) < 0.05, `Expected ~8 cm³, got ${aPlain.volumeCm3}`);

  const beveled = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 12, bevel: 1.5 });
  const aBev = analyzeManifold(beveled);
  assert.equal(aBev.openEdges, 0);
  assert.equal(aBev.nonManifoldEdges, 0);
  assert.equal(aBev.isWatertight, true);
  assert.ok(aBev.signedVolumeMm3 > 0);
});

test('Tube produces watertight open/closed circular and square meshes', () => {
  const openPts = [
    new THREE.Vector3(-30, 0, 0),
    new THREE.Vector3(-10, 20, 5),
    new THREE.Vector3(10, 20, -5),
    new THREE.Vector3(30, 0, 0),
  ];
  const openCirc = createTubeGeometry(openPts, { diameter: 10, profile: 'circular', closed: false, radialSegments: 20 });
  const a1 = analyzeManifold(openCirc);
  assert.equal(a1.openEdges, 0);
  assert.equal(a1.nonManifoldEdges, 0);
  assert.equal(a1.isWatertight, true);

  const openSq = createTubeGeometry(openPts, { diameter: 8, profile: 'square', closed: false });
  const a2 = analyzeManifold(openSq);
  assert.equal(a2.openEdges, 0);
  assert.equal(a2.nonManifoldEdges, 0);
  assert.equal(a2.isWatertight, true);

  const loopPts = [];
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    loopPts.push(new THREE.Vector3(Math.cos(a) * 25, 10, Math.sin(a) * 25));
  }
  const closedTube = createTubeGeometry(loopPts, { diameter: 8, profile: 'circular', closed: true, radialSegments: 16 });
  const a3 = analyzeManifold(closedTube);
  assert.equal(a3.openEdges, 0);
  assert.equal(a3.nonManifoldEdges, 0);
  assert.equal(a3.isWatertight, true);
});

test('Loft produces watertight solids from 2 and 3 profiles', () => {
  const p1 = { points2D: generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 20 }, 32), plane: XZ_PLANE };
  const p2 = {
    points2D: generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 30 }, 32),
    plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, 25, 0) },
  };
  const p3 = {
    points2D: generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 15 }, 32),
    plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, 55, 0) },
  };

  const loft2 = createLoftGeometry([p1, p2], { samples: 32 });
  const a2 = analyzeManifold(loft2);
  assert.equal(a2.openEdges, 0);
  assert.equal(a2.nonManifoldEdges, 0);
  assert.equal(a2.isWatertight, true);

  const loft3 = createLoftGeometry([p1, p2, p3], { samples: 32 });
  const a3 = analyzeManifold(loft3);
  assert.equal(a3.openEdges, 0);
  assert.equal(a3.nonManifoldEdges, 0);
  assert.equal(a3.isWatertight, true);
});

test('Boolean Subtract (three-bvh-csg) produces a watertight cutout solid', () => {
  const platePts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 50, height: 30, angleDeg: 0 });
  const plate = createExtrudeGeometry(platePts, XZ_PLANE, { height: 12, bevel: 0 });

  const holePts = generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 8 }, 28);
  const cutter = createExtrudeGeometry(holePts, { ...XZ_PLANE, origin: new THREE.Vector3(0, -2, 0) }, { height: 20, bevel: 0 });

  const result = performBoolean(plate, null, cutter, null, 'subtract');
  const a = analyzeManifold(result);
  assert.equal(a.openEdges, 0, `Expected 0 open edges, got ${a.openEdges}`);
  assert.equal(a.nonManifoldEdges, 0, `Expected 0 non-manifold edges, got ${a.nonManifoldEdges}`);
  assert.equal(a.isWatertight, true);
  assert.ok(a.volumeCm3 < analyzeManifold(plate).volumeCm3);
});

test('Mirror X preserves watertight outward normals', () => {
  const rectPts = generatePointsFromParams('rectangle', { cx: 20, cy: 0, width: 12, height: 12, angleDeg: 0 });
  const geo = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 10, bevel: 0 });
  const mirrored = createMirroredGeometry(geo, { x: true, y: false, z: false });
  const a = analyzeManifold(mirrored);
  assert.equal(a.openEdges, 0);
  assert.equal(a.nonManifoldEdges, 0);
  assert.equal(a.isWatertight, true);
  assert.ok(a.signedVolumeMm3 > 0);
});

test('Binary STL export has valid header/size and exact mm bounding box', () => {
  const rectPts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 10, angleDeg: 0 });
  const geo = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 20, bevel: 0 });
  const buf = buildBinarySTL([geo]);
  const view = new DataView(buf);
  const triCount = view.getUint32(80, true);
  assert.equal(buf.byteLength, 84 + 50 * triCount);

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < triCount; i++) {
    const base = 84 + i * 50 + 12; // skip normal
    for (let v = 0; v < 3; v++) {
      const x = view.getFloat32(base + v * 12, true);
      const y = view.getFloat32(base + v * 12 + 4, true);
      const z = view.getFloat32(base + v * 12 + 8, true);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
  }
  assert.ok(Math.abs(maxX - minX - 40) < 0.01);
  assert.ok(Math.abs(maxY - minY - 20) < 0.01);
  assert.ok(Math.abs(maxZ - minZ - 10) < 0.01);
});

test('Shell / Hollow produces watertight solids (open top and closed cavity)', () => {
  const rectPts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 30, angleDeg: 0 });
  const box = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 20, bevel: 0 });
  const origVol = analyzeManifold(box).volumeCm3;

  const openShell = createShellGeometry(box, { wallThicknessMm: 2.5, openFace: 'top' });
  const aOpen = analyzeManifold(openShell);
  assert.equal(aOpen.openEdges, 0, `Expected 0 open edges (top), got ${aOpen.openEdges}`);
  assert.equal(aOpen.nonManifoldEdges, 0, `Expected 0 non-manifold edges (top), got ${aOpen.nonManifoldEdges}`);
  assert.equal(aOpen.isWatertight, true);
  assert.ok(aOpen.volumeCm3 > 0 && aOpen.volumeCm3 < origVol);

  const closedShell = createShellGeometry(box, { wallThicknessMm: 2.5, openFace: 'none' });
  const aClosed = analyzeManifold(closedShell);
  assert.equal(aClosed.openEdges, 0, `Expected 0 open edges (closed), got ${aClosed.openEdges}`);
  assert.equal(aClosed.nonManifoldEdges, 0, `Expected 0 non-manifold edges (closed), got ${aClosed.nonManifoldEdges}`);
  assert.equal(aClosed.isWatertight, true);
  assert.ok(aClosed.volumeCm3 > 0 && aClosed.volumeCm3 < origVol);
});

test('Lay Flat rotates tilted face normal straight down and sits min.y on Y=0', () => {
  const rectPts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 30, height: 20, angleDeg: 0 });
  const geo = createExtrudeGeometry(rectPts, XZ_PLANE, { height: 15, bevel: 0 });
  const solid = {
    geometry: geo,
    position: new THREE.Vector3(10, 25, -5),
    rotation: new THREE.Euler(0.45, 0.2, -0.35),
    scale: new THREE.Vector3(1, 1, 1),
  };

  // Take the solid's local -Y face normal in world space
  const qBefore = new THREE.Quaternion().setFromEuler(solid.rotation);
  const worldFaceNormal = new THREE.Vector3(0, -1, 0).applyQuaternion(qBefore).normalize();

  const qLay = computeLayFlatQuaternion(worldFaceNormal);
  const rotatedNormal = worldFaceNormal.clone().applyQuaternion(qLay).normalize();
  assert.ok(rotatedNormal.distanceTo(new THREE.Vector3(0, -1, 0)) < 1e-4);

  applyLayFlatToSolid(solid, worldFaceNormal);
  const bbAfter = computeSolidWorldBBox(solid);
  assert.ok(Math.abs(bbAfter.min.y) < 1e-4, `Expected min.y === 0, got ${bbAfter.min.y}`);
});

test('Multi-part .3MF export produces valid ZIP with millimeter XML and separate objects', () => {
  const p1 = createExtrudeGeometry(
    generatePointsFromParams('rectangle', { cx: -20, cy: 0, width: 20, height: 20, angleDeg: 0 }),
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );
  const p2 = createExtrudeGeometry(
    generatePointsFromParams('circle', { cx: 20, cy: 0, radius: 10 }, 24),
    XZ_PLANE,
    { height: 15, bevel: 0 }
  );

  const buf = build3MF([
    { name: 'BlockPart', geometry: p1 },
    { name: 'CylinderPart', geometry: p2 },
  ]);

  const view = new DataView(buf);
  assert.equal(view.getUint32(0, true), 0x04034b50, 'Missing ZIP local header signature');
  assert.equal(view.getUint32(buf.byteLength - 22, true), 0x06054b50, 'Missing ZIP EOCD signature');

  const entries = readZipEntries(buf);
  assert.ok(entries.has('[Content_Types].xml'));
  assert.ok(entries.has('_rels/.rels'));
  assert.ok(entries.has('3D/3dmodel.model'));

  const modelXml = entries.get('3D/3dmodel.model');
  assert.ok(modelXml.includes('unit="millimeter"'));
  assert.equal((modelXml.match(/<object /g) || []).length, 2);
  assert.equal((modelXml.match(/<item /g) || []).length, 2);
  assert.ok(modelXml.includes('name="BlockPart"'));
  assert.ok(modelXml.includes('name="CylinderPart"'));
});

test('validateDesignPayload accepts valid schemas and rejects invalid ones', () => {
  const valid = validateDesignPayload({
    mode: 'append',
    ghostSketches: true,
    parts: [
      { id: 'base', type: 'box', params: { width: 40, depth: 30, height: 15 } },
      { id: 'hole', type: 'cylinder', params: { radius: 5, height: 20, segments: 24 }, position: [0, -2, 0] },
    ],
    booleans: [
      { id: 'out', operation: 'subtract', target: 'base', tool: 'hole' },
    ],
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized.parts.length, 2);
  assert.equal(valid.normalized.booleans.length, 1);

  const bad = validateDesignPayload({
    parts: [{ id: 'x', type: 'unknownShape' }],
    booleans: [{ operation: 'subtract', target: 'missing', tool: 'x' }],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
});

test('reconstructDesign builds watertight shelled box minus cylinder port + layFlat', () => {
  const res = reconstructDesign({
    mode: 'append',
    ghostSketches: true,
    parts: [
      {
        id: 'body',
        name: 'Housing',
        type: 'box',
        params: { width: 50, depth: 40, height: 22 },
        shell: { wallThicknessMm: 2.5, openFace: 'top' },
      },
      {
        id: 'cut',
        name: 'Side Bore',
        type: 'cylinder',
        params: { radius: 6, height: 30, segments: 24 },
        position: [25, 11, 0],
        rotationDeg: [0, 0, 90],
      },
    ],
    booleans: [
      { id: 'final', name: 'Shelled Housing', operation: 'subtract', target: 'body', tool: 'cut', layFlat: true },
    ],
  });

  assert.equal(res.solids.length, 1);
  assert.equal(res.ghostSketches, true);
  const geo = res.solids[0].geometry;
  const a = analyzeManifold(geo);
  assert.equal(a.openEdges, 0, `Expected 0 open edges, got ${a.openEdges}`);
  assert.equal(a.nonManifoldEdges, 0, `Expected 0 non-manifold edges, got ${a.nonManifoldEdges}`);
  assert.equal(a.isWatertight, true);
  assert.ok(a.volumeCm3 > 0);
  assert.ok(Math.abs(a.boundingBox.min[1]) < 1e-4, `Expected min.y === 0, got ${a.boundingBox.min[1]}`);
});

test('MCP handler exposes all 6 tools and dispatches tool calls properly', async () => {
  const calls = [];
  const fakeBridge = {
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'get_4view_snapshot') {
        return { mimeType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
      }
      return { ok: true, method, params };
    },
  };
  const handle = createMcpHandler(fakeBridge);

  const list = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.result.tools.length, 6);
  const names = MCP_TOOLS.map((t) => t.name);
  assert.ok(names.includes('get_cad_state'));
  assert.ok(names.includes('get_4view_snapshot'));
  assert.ok(names.includes('apply_clean_design'));
  assert.ok(names.includes('update_solid'));
  assert.ok(names.includes('delete_solids'));
  assert.ok(names.includes('toggle_ghost_sketches'));

  const snap = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_4view_snapshot', arguments: { size: 512 } } });
  assert.equal(snap.result.content[0].type, 'image');
  assert.equal(snap.result.content[0].mimeType, 'image/png');
  assert.equal(snap.result.content[0].data, 'iVBORw0KGgo=');

  const stateRes = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_cad_state', arguments: {} } });
  assert.equal(stateRes.result.content[0].type, 'text');
  assert.equal(calls.length, 2);
});

test('Imported Binary STL normalizes to Y=0 and stays watertight after Boolean Subtract', () => {
  const platePts = generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 50, height: 30, angleDeg: 0 });
  const plate = createExtrudeGeometry(platePts, { ...XZ_PLANE, origin: new THREE.Vector3(12, 18, -7) }, { height: 14, bevel: 0 });
  const stlBuf = buildBinarySTL([plate]);

  const imported = parseSTLBuffer(stlBuf, { unit: 'mm', centerXZ: true, dropToBed: true });
  assert.equal(imported.analysis.openEdges, 0);
  assert.equal(imported.analysis.nonManifoldEdges, 0);
  assert.equal(imported.analysis.isWatertight, true);
  assert.ok(Math.abs(imported.analysis.boundingBox.min[1]) < 1e-4, `Expected min.y === 0, got ${imported.analysis.boundingBox.min[1]}`);
  assert.ok(Math.abs(imported.analysis.boundingBox.width - 50) < 0.05);

  const cutter = createExtrudeGeometry(
    generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 8 }, 28),
    { ...XZ_PLANE, origin: new THREE.Vector3(0, -2, 0) },
    { height: 22, bevel: 0 }
  );
  const remixed = performBoolean(imported.geometry, null, cutter, null, 'subtract');
  const a = analyzeManifold(remixed);
  assert.equal(a.openEdges, 0, `Expected 0 open edges after STL remix cut, got ${a.openEdges}`);
  assert.equal(a.nonManifoldEdges, 0, `Expected 0 non-manifold edges after STL remix cut, got ${a.nonManifoldEdges}`);
  assert.equal(a.isWatertight, true);
  assert.ok(a.volumeCm3 < imported.analysis.volumeCm3);
});

test('Imported OBJ detects unit scale warning, scales in->mm, and stays watertight after Boolean Subtract', () => {
  const unitCubeOBJ = [
    'v 0 0 0',
    'v 1 0 0',
    'v 1 1 0',
    'v 0 1 0',
    'v 0 0 1',
    'v 1 0 1',
    'v 1 1 1',
    'v 0 1 1',
    'f 1 3 2', 'f 1 4 3',
    'f 5 6 7', 'f 5 7 8',
    'f 1 2 6', 'f 1 6 5',
    'f 2 3 7', 'f 2 7 6',
    'f 3 4 8', 'f 3 8 7',
    'f 4 1 5', 'f 4 5 8',
  ].join('\n');

  const rawMm = parseOBJText(unitCubeOBJ, { unit: 'mm' });
  assert.equal(rawMm.scaleWarning?.kind, 'too_small');

  const scaledIn = parseOBJText(unitCubeOBJ, { unit: 'in', centerXZ: true, dropToBed: true });
  assert.equal(scaledIn.scaleWarning, null);
  assert.equal(scaledIn.analysis.isWatertight, true);
  assert.ok(Math.abs(scaledIn.analysis.boundingBox.width - 25.4) < 0.05);
  assert.ok(Math.abs(scaledIn.analysis.boundingBox.min[1]) < 1e-4);

  const hole = createExtrudeGeometry(
    generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 5 }, 24),
    { ...XZ_PLANE, origin: new THREE.Vector3(0, -2, 0) },
    { height: 32, bevel: 0 }
  );
  const remixed = performBoolean(scaledIn.geometry, null, hole, null, 'subtract');
  const a = analyzeManifold(remixed);
  assert.equal(a.openEdges, 0, `Expected 0 open edges after OBJ remix cut, got ${a.openEdges}`);
  assert.equal(a.nonManifoldEdges, 0, `Expected 0 non-manifold edges after OBJ remix cut, got ${a.nonManifoldEdges}`);
  assert.equal(a.isWatertight, true);
});

test('resizeSketchToDimension updates line, circle, and rectangle with anchored start/edge', () => {
  // Line: 60 mm -> 140 mm keeping start fixed at (5, 10)
  const line = {
    type: 'line',
    closed: false,
    mode: 'clean',
    params: { start: { x: 5, y: 10 }, end: { x: 65, y: 10 }, length: 60, angleDeg: 0 },
    cleanPoints: [],
    points: [],
  };
  assert.equal(resizeSketchToDimension(line, 140, 'length'), true);
  assert.equal(line.params.start.x, 5);
  assert.equal(line.params.start.y, 10);
  assert.equal(line.params.end.x, 145);
  assert.equal(line.params.length, 140);

  // Circle: Ø 24 mm -> Ø 50 mm
  const circle = {
    type: 'circle',
    closed: true,
    mode: 'clean',
    params: { cx: 0, cy: 0, radius: 12 },
    cleanPoints: [],
    points: [],
  };
  assert.equal(resizeSketchToDimension(circle, 50, 'diameter'), true);
  assert.equal(circle.params.radius, 25);

  // Rectangle: 60x40 -> 100x40 with left edge anchored at -30
  const rect = {
    type: 'rectangle',
    closed: true,
    mode: 'clean',
    params: { cx: 0, cy: 0, width: 60, height: 40, angleDeg: 0, cornerRadius: 0 },
    cleanPoints: [],
    points: [],
  };
  assert.equal(resizeSketchToDimension(rect, 100, 'width'), true);
  assert.equal(rect.params.width, 100);
  const minX = Math.min(...rect.points.map((p) => p.x));
  const maxX = Math.max(...rect.points.map((p) => p.x));
  assert.ok(Math.abs(minX - (-30)) < 1e-4, `Expected anchored minX=-30, got ${minX}`);
  assert.ok(Math.abs(maxX - 70) < 1e-4, `Expected maxX=70, got ${maxX}`);
});

test('resizeSolidAnchored keeps Min X fixed and supports proportional Aspect Lock', () => {
  const geo = createExtrudeGeometry(
    generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 100, height: 20, angleDeg: 0 }),
    XZ_PLANE,
    { height: 30, bevel: 0 }
  );
  const solid = {
    geometry: geo,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };

  // Stretch X from 100 mm to 140 mm with Min X anchored (-50)
  const bb = resizeSolidAnchored(solid, 'x', 140, { anchor: 'minX', aspectLock: false });
  assert.ok(Math.abs(bb.min.x - (-50)) < 1e-4, `Expected min.x === -50, got ${bb.min.x}`);
  assert.ok(Math.abs(bb.max.x - 90) < 1e-4, `Expected max.x === 90, got ${bb.max.x}`);
  assert.ok(Math.abs(bb.max.y - bb.min.y - 30) < 1e-4);

  // Proportional scale with aspectLock: 140 -> 70 (0.5x on all axes)
  const bbLocked = resizeSolidAnchored(solid, 'x', 70, { anchor: 'center', aspectLock: true });
  assert.ok(Math.abs(bbLocked.max.x - bbLocked.min.x - 70) < 1e-4);
  assert.ok(Math.abs(bbLocked.max.y - bbLocked.min.y - 15) < 1e-4);
  assert.ok(Math.abs(bbLocked.max.z - bbLocked.min.z - 10) < 1e-4);
});

test('scaleSolidToMeasuredDistance scales uniformly to target mm distance', () => {
  const geo = createExtrudeGeometry(
    generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 10, angleDeg: 0 }),
    XZ_PLANE,
    { height: 20, bevel: 0 }
  );
  const solid = {
    geometry: geo,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };

  const res = scaleSolidToMeasuredDistance(
    solid,
    new THREE.Vector3(-20, 0, 0),
    new THREE.Vector3(20, 0, 0),
    100,
    'uniform'
  );
  assert.ok(Math.abs(res.ratio - 2.5) < 1e-4);
  const size = res.newBBox.getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.x - 100) < 1e-4);
  assert.ok(Math.abs(size.y - 50) < 1e-4);
  assert.ok(Math.abs(size.z - 25) < 1e-4);
  assert.ok(Math.abs(res.newBBox.min.y) < 1e-4);
});

test('Linear and Circular Array produce watertight merged solids', () => {
  const unitBox = createExtrudeGeometry(
    generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 10, height: 10, angleDeg: 0 }),
    XZ_PLANE,
    { height: 8, bevel: 0 }
  );
  const unitVol = analyzeManifold(unitBox).volumeCm3;

  const lin = createLinearArray(unitBox, { axis: 'x', count: 3, spacingMm: 18, merge: true });
  const aLin = analyzeManifold(lin.merged);
  assert.equal(aLin.openEdges, 0, `Linear array openEdges=${aLin.openEdges}`);
  assert.equal(aLin.nonManifoldEdges, 0, `Linear array nonManifoldEdges=${aLin.nonManifoldEdges}`);
  assert.equal(aLin.isWatertight, true);
  assert.ok(Math.abs(aLin.volumeCm3 - unitVol * 3) < 0.05);
  assert.ok(Math.abs(aLin.boundingBox.width - 46) < 0.05);

  const cir = createCircularArray(unitBox, { axis: 'y', count: 6, radiusMm: 28, totalAngleDeg: 360, merge: true });
  const aCir = analyzeManifold(cir.merged);
  assert.equal(aCir.openEdges, 0, `Circular array openEdges=${aCir.openEdges}`);
  assert.equal(aCir.nonManifoldEdges, 0, `Circular array nonManifoldEdges=${aCir.nonManifoldEdges}`);
  assert.equal(aCir.isWatertight, true);
  assert.ok(Math.abs(aCir.volumeCm3 - unitVol * 6) < 0.05);
});

test('M3 Counterbore & Hex Nut Trap (+0.25mm clearance) subtract watertight into a plate', () => {
  const dims = getFastenerDimensions('M3', 'normal');
  assert.equal(dims.clearanceMm, 0.25);
  assert.equal(dims.holeDia, 3.25);
  assert.equal(dims.headDia, 5.75);

  const plate = createExtrudeGeometry(
    generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 30, angleDeg: 0 }),
    XZ_PLANE,
    { height: 12, bevel: 0 }
  );
  const plateVol = analyzeManifold(plate).volumeCm3;

  const cbRaw = createFastenerCutterGeometry({ size: 'M3', type: 'counterbore', depthMm: 16, clearance: 'normal', segments: 24 });
  const cbCutter = orientGeometryToSurface(cbRaw, new THREE.Vector3(-8, 12, 0), new THREE.Vector3(0, 1, 0));
  const afterCB = performBoolean(plate, null, cbCutter, null, 'subtract');
  const aCB = analyzeManifold(afterCB);
  assert.equal(aCB.openEdges, 0, `M3 Counterbore openEdges=${aCB.openEdges}`);
  assert.equal(aCB.nonManifoldEdges, 0, `M3 Counterbore nonManifoldEdges=${aCB.nonManifoldEdges}`);
  assert.equal(aCB.isWatertight, true);
  assert.ok(aCB.volumeCm3 < plateVol);

  const nutRaw = createFastenerCutterGeometry({ size: 'M3', type: 'hexNutTrap', depthMm: 16, clearance: 'normal', segments: 24 });
  const nutCutter = orientGeometryToSurface(nutRaw, new THREE.Vector3(8, 12, 0), new THREE.Vector3(0, 1, 0));
  const afterNut = performBoolean(plate, null, nutCutter, null, 'subtract');
  const aNut = analyzeManifold(afterNut);
  assert.equal(aNut.openEdges, 0, `M3 HexNutTrap openEdges=${aNut.openEdges}`);
  assert.equal(aNut.nonManifoldEdges, 0, `M3 HexNutTrap nonManifoldEdges=${aNut.nonManifoldEdges}`);
  assert.equal(aNut.isWatertight, true);
  assert.ok(aNut.volumeCm3 < plateVol);
});

test('Snap-Aligned workplane depth offset matches exact snapped 3D endpoint', () => {
  const snapPt = new THREE.Vector3(40, 20, 0);
  const yzNormal = PLANE_PRESETS.YZ.normal;
  const offset = computeAlignedPlaneOffset(snapPt, yzNormal);
  assert.equal(offset, 40);

  const alignedOrigin = yzNormal.clone().multiplyScalar(offset);
  const rel = new THREE.Vector3().subVectors(snapPt, alignedOrigin);
  const u = rel.dot(PLANE_PRESETS.YZ.uAxis);
  const v = rel.dot(PLANE_PRESETS.YZ.vAxis);
  const reconstructed = alignedOrigin
    .clone()
    .addScaledVector(PLANE_PRESETS.YZ.uAxis, u)
    .addScaledVector(PLANE_PRESETS.YZ.vAxis, v);
  assert.ok(reconstructed.distanceTo(snapPt) < 1e-4);
});

test('3D Auto-Chain merges XY + YZ + XZ lines into a 3D polyline and watertight Tube', () => {
  const makeLineSketch = (id, a, b, plane) => {
    const to2 = (p) => {
      const d = new THREE.Vector3().subVectors(p, plane.origin);
      return { x: d.dot(plane.uAxis), y: d.dot(plane.vAxis) };
    };
    const p2 = [to2(a), to2(b)];
    return {
      id,
      visible: true,
      type: 'line',
      closed: false,
      is3DPolyline: false,
      mode: 'clean',
      plane,
      rawPoints: p2,
      cleanPoints: p2,
      points: p2,
    };
  };

  const xyPlane = { origin: new THREE.Vector3(0, 0, 0), uAxis: PLANE_PRESETS.XY.uAxis.clone(), vAxis: PLANE_PRESETS.XY.vAxis.clone(), normal: PLANE_PRESETS.XY.normal.clone() };
  const yzPlane40 = { origin: new THREE.Vector3(40, 0, 0), uAxis: PLANE_PRESETS.YZ.uAxis.clone(), vAxis: PLANE_PRESETS.YZ.vAxis.clone(), normal: PLANE_PRESETS.YZ.normal.clone() };
  const xzPlane25 = { origin: new THREE.Vector3(0, 25, 0), uAxis: PLANE_PRESETS.XZ.uAxis.clone(), vAxis: PLANE_PRESETS.XZ.vAxis.clone(), normal: PLANE_PRESETS.XZ.normal.clone() };

  const s1 = makeLineSketch('s1', new THREE.Vector3(0, 0, 0), new THREE.Vector3(40, 0, 0), xyPlane);
  const s2 = makeLineSketch('s2', new THREE.Vector3(40, 0, 0), new THREE.Vector3(40, 0, 30), yzPlane40);
  const c1 = tryAutoChainSketch(s2, [s1], { toleranceMm: 0.5 });
  assert.equal(c1.chained, true);
  assert.equal(c1.consumedIds[0], 's1');
  assert.equal(c1.isClosed, false);

  const s3 = makeLineSketch('s3', new THREE.Vector3(40, 0, 30), new THREE.Vector3(40, 25, 30), yzPlane40);
  const c2 = tryAutoChainSketch(s3, [c1.mergedSketch], { toleranceMm: 0.5 });
  assert.equal(c2.chained, true);
  assert.equal(c2.is3D, true);
  assert.equal(c2.mergedSketch.is3DPolyline, true);

  const pts3 = getSketchWorldPoints(c2.mergedSketch);
  assert.equal(pts3.length, 4);
  const tubeGeo = createTubeGeometry(pts3, { diameter: 8, profile: 'circular', closed: false, radialSegments: 16 });
  const aTube = analyzeManifold(tubeGeo);
  assert.equal(aTube.openEdges, 0, `3D Tube openEdges=${aTube.openEdges}`);
  assert.equal(aTube.nonManifoldEdges, 0, `3D Tube nonManifoldEdges=${aTube.nonManifoldEdges}`);
  assert.equal(aTube.isWatertight, true);
});

test('Auto-Chain closes 4 coplanar edges into a loop and Extrudes watertight', () => {
  const mk = (id, a, b) => ({
    id,
    visible: true,
    type: 'line',
    closed: false,
    is3DPolyline: false,
    mode: 'clean',
    plane: XZ_PLANE,
    rawPoints: [a, b],
    cleanPoints: [a, b],
    points: [a, b],
  });

  const e1 = mk('e1', { x: 0, y: 0 }, { x: 40, y: 0 });
  const e2 = mk('e2', { x: 40, y: 0 }, { x: 40, y: 30 });
  const e3 = mk('e3', { x: 40, y: 30 }, { x: 0, y: 30 });
  const e4 = mk('e4', { x: 0, y: 30 }, { x: 0, y: 0 });

  const c1 = tryAutoChainSketch(e2, [e1]);
  const c2 = tryAutoChainSketch(e3, [c1.mergedSketch]);
  const c3 = tryAutoChainSketch(e4, [c2.mergedSketch]);
  assert.equal(c3.chained, true);
  assert.equal(c3.isClosed, true);
  assert.equal(c3.mergedSketch.closed, true);
  assert.equal(c3.mergedSketch.is3DPolyline, false);

  const solid = createExtrudeGeometry(c3.mergedSketch.points, c3.mergedSketch.plane, { height: 12 });
  const a = analyzeManifold(solid);
  assert.equal(a.openEdges, 0);
  assert.equal(a.nonManifoldEdges, 0);
  assert.equal(a.isWatertight, true);
  assert.ok(Math.abs(a.volumeCm3 - 14.4) < 0.05, `Expected ~14.4 cm³, got ${a.volumeCm3}`);
});

test('Default workplane is smart Auto-Plane with pitch threshold and ±12° hysteresis', () => {
  const st = new AppState();
  assert.equal(st.planeMode, 'auto');

  // Looking steeply down (pitch 45° >= 35°) -> XZ floor
  const dirHigh = new THREE.Vector3(0, -Math.sin((45 * Math.PI) / 180), -Math.cos((45 * Math.PI) / 180)).normalize();
  assert.equal(pickAutoPlaneWithHysteresis(dirHigh, 'XZ', 12), 'XZ');

  // Pitch 28° stays on XZ due to ±12° hysteresis (threshold to leave XZ is < 23°)
  const dirMid = new THREE.Vector3(0, -Math.sin((28 * Math.PI) / 180), -Math.cos((28 * Math.PI) / 180)).normalize();
  assert.equal(pickAutoPlaneWithHysteresis(dirMid, 'XZ', 12), 'XZ');

  // Looking nearly horizontally toward -Z (pitch 10° < 23°) -> switches to XY
  const dirFront = new THREE.Vector3(0, -Math.sin((10 * Math.PI) / 180), -Math.cos((10 * Math.PI) / 180)).normalize();
  assert.equal(pickAutoPlaneWithHysteresis(dirFront, 'XZ', 12), 'XY');

  // Switching XY -> YZ requires yaw > 57° (45° + 12° hysteresis)
  const dirDiag = new THREE.Vector3(-Math.sin((50 * Math.PI) / 180), 0, -Math.cos((50 * Math.PI) / 180)).normalize();
  assert.equal(pickAutoPlaneWithHysteresis(dirDiag, 'XY', 12), 'XY');
  const dirSide = new THREE.Vector3(-Math.sin((65 * Math.PI) / 180), 0, -Math.cos((65 * Math.PI) / 180)).normalize();
  assert.equal(pickAutoPlaneWithHysteresis(dirSide, 'XY', 12), 'YZ');

  // Snap depth alignment: YZ plane offset passes through (42, 15, -8)
  assert.equal(computeAlignedPlaneOffset(new THREE.Vector3(42, 15, -8), PLANE_PRESETS.YZ.normal), 42);
});

test('computeLookAtPlaneCameraPose aligns camera 90° perpendicular to workplane', () => {
  const planes = [
    { origin: new THREE.Vector3(0, 15, 0), uAxis: PLANE_PRESETS.XZ.uAxis, vAxis: PLANE_PRESETS.XZ.vAxis, normal: PLANE_PRESETS.XZ.normal },
    { origin: new THREE.Vector3(0, 0, 20), uAxis: PLANE_PRESETS.XY.uAxis, vAxis: PLANE_PRESETS.XY.vAxis, normal: PLANE_PRESETS.XY.normal },
    { origin: new THREE.Vector3(40, 0, 0), uAxis: PLANE_PRESETS.YZ.uAxis, vAxis: PLANE_PRESETS.YZ.vAxis, normal: PLANE_PRESETS.YZ.normal },
    { origin: new THREE.Vector3(5, 10, -5), uAxis: new THREE.Vector3(1, 0, 0), vAxis: new THREE.Vector3(0, 0.7071, 0.7071).normalize(), normal: new THREE.Vector3(0, -0.7071, 0.7071).normalize() },
  ];

  for (const p of planes) {
    const pose = computeLookAtPlaneCameraPose(p, 150);
    const dot = Math.abs(pose.lookDir.dot(p.normal.clone().normalize()));
    assert.ok(dot > 0.9999, `Expected perpendicular lookDir, got dot=${dot}`);
  }
});

test('Auto-clean Undo reverts Clean -> Raw on 1st Undo and deletes on 2nd Undo', () => {
  const st = new AppState();
  // Baseline empty history snapshot
  st.pushHistory();

  const sk = {
    id: 'sk_test',
    name: 'Circle 1',
    visible: true,
    type: 'circle',
    closed: true,
    is3DPolyline: false,
    mode: 'raw',
    snapStrength: 1.0,
    confidence: 0.95,
    params: { cx: 0, cy: 0, radius: 15 },
    plane: { ...XZ_PLANE, label: 'XZ' },
    rawPoints: [{ x: 0, y: 0 }, { x: 10, y: 2 }],
    cleanPoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
  };
  st.sketches.set(sk.id, sk);
  st.pushHistory(); // Snapshot 1: Raw

  sk.mode = 'clean';
  st.pushHistory(); // Snapshot 2: Clean

  const snap1 = st.undoSnapshot();
  assert.equal(snap1.sketches.length, 1);
  assert.equal(snap1.sketches[0].mode, 'raw');

  const snap2 = st.undoSnapshot();
  assert.equal(snap2.sketches.length, 0);
});

test('Autosave round-trip preserves scene/workplane and falls back gracefully without indexedDB', async () => {
  const mem = new Map();
  const mockAdapter = {
    async get(k) { return mem.get(k); },
    async set(k, v) { mem.set(k, structuredClone(v)); },
    async delete(k) { mem.delete(k); },
  };

  const store = createAutosaveStore(mockAdapter);
  const st = new AppState();
  st.planeMode = 'YZ';
  st.depthOffset = 25;
  st.sketches.set('sk_1', {
    id: 'sk_1',
    name: 'Test Line',
    visible: true,
    type: 'line',
    closed: false,
    is3DPolyline: false,
    mode: 'clean',
    snapStrength: 1,
    confidence: 0.99,
    params: { start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, length: 40, angleDeg: 0 },
    plane: { ...XZ_PLANE, label: 'XZ' },
    rawPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }],
    cleanPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }],
    points: [{ x: 0, y: 0 }, { x: 40, y: 0 }],
  });

  const savedAt = await store.save(st.exportProjectJSON());
  assert.ok(typeof savedAt === 'number' && savedAt > 0);

  const loaded = await store.load();
  assert.equal(loaded.workplane.mode, 'YZ');
  assert.equal(loaded.workplane.depthOffset, 25);
  assert.equal(loaded.sketches.length, 1);
  assert.equal(loaded.sketches[0].id, 'sk_1');

  await store.clear();
  assert.equal(await store.load(), null);

  // Graceful fallback in Node.js (no global indexedDB)
  const fallbackStore = createAutosaveStore();
  assert.equal(await fallbackStore.save({ test: 1 }), null);
  assert.equal(await fallbackStore.load(), null);
  assert.equal(await fallbackStore.clear(), false);
});

test('Floating Numpad state enforces single decimal, sign permission, step, and min/max clamping', () => {
  let s = createNumpadState('20', { allowNegative: false, min: 1, max: 200 });
  s = applyNumpadKey(s, '1');
  s = applyNumpadKey(s, '4');
  s = applyNumpadKey(s, '0');
  assert.equal(s.text, '140');
  assert.deepEqual(commitNumpadValue(s), { valid: true, value: 140 });

  // Single decimal guard: 12..5 -> 12.5
  let d = createNumpadState('', { allowNegative: false, min: 0, max: 500 });
  for (const k of ['1', '2', '.', '.', '5']) d = applyNumpadKey(d, k);
  assert.equal(d.text, '12.5');
  d = applyNumpadKey(d, 'backspace');
  assert.equal(d.text, '12.');
  d = applyNumpadKey(d, '5');
  assert.equal(d.text, '12.5');

  // Sign blocked when allowNegative is false
  d = applyNumpadKey(d, 'sign');
  assert.equal(d.text, '12.5');

  // Sign allowed & clamped when allowNegative is true
  let n = createNumpadState('5', { allowNegative: true, min: -10, max: 10 });
  n = applyNumpadKey(n, 'sign');
  assert.equal(n.text, '-5');
  for (let i = 0; i < 8; i++) n = applyNumpadKey(n, '-1');
  assert.equal(n.text, '-10');
  assert.deepEqual(commitNumpadValue(n), { valid: true, value: -10 });

  n = applyNumpadKey(n, 'clear');
  assert.equal(n.text, '');
  n = applyNumpadKey(n, '+1');
  assert.equal(n.text, '1');
});

test('sanitizeSnapshot skips corrupted/NaN sketches and geometries without throwing', () => {
  const corrupted = {
    sketches: [
      null,
      { id: 'bad_1', plane: null, rawPoints: 'not-an-array' },
      { id: 'bad_nan', plane: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] }, points: [[NaN, 0], [10, Infinity]] },
      {
        id: 'good_sk',
        name: 'Valid Line',
        plane: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1], normal: [0, 1, 0], label: 'XZ' },
        points: [[0, 0], [25, 0]],
      },
    ],
    solids: [
      { id: 'bad_geo_nan', geometry: { position: [0, NaN, 0, 1, 0, 0, 0, 1, 0], index: [0, 1, 2] } },
      { id: 'bad_geo_oob', geometry: { position: [0, 0, 0, 1, 0, 0, 0, 1, 0], index: [0, 1, 99] } },
      {
        id: 'good_so',
        name: 'Valid Tri',
        geometry: { position: [0, 0, 0, 10, 0, 0, 0, 10, 0], index: [0, 1, 2] },
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
    ],
    camera: { position: [NaN, 10, 20], target: [0, 0, 0] },
    workplane: { mode: 'INVALID', depthOffset: NaN },
  };

  const res = sanitizeSnapshot(corrupted);
  assert.equal(res.valid, true);
  assert.equal(res.sketches.length, 1);
  assert.equal(res.sketches[0].id, 'good_sk');
  assert.equal(res.solids.length, 1);
  assert.equal(res.solids[0].id, 'good_so');
  assert.equal(res.skippedCount, 5);
  assert.equal(res.camera, null);
  assert.equal(res.workplane.mode, 'XZ');
  assert.equal(res.workplane.depthOffset, 0);

  // Completely unrecoverable payload returns valid=false cleanly
  const empty = sanitizeSnapshot({ sketches: [null], solids: [{ id: 'x', geometry: null }] });
  assert.equal(empty.valid, false);
  assert.equal(empty.sketches.length, 0);
  assert.equal(empty.solids.length, 0);
});

test('Grazing-angle raycast guard rejects < 10° rays and clamps distance to <= 500 mm', () => {
  const xz = { origin: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 1, 0) };

  // Almost parallel ray (sinAngle ~ 0.035 < 0.10) must be rejected
  const flatRay = new THREE.Ray(
    new THREE.Vector3(0, 20, 0),
    new THREE.Vector3(0, -0.035, -1).normalize()
  );
  const resFlat = intersectWorkplaneSafe(flatRay, xz, { maxDistMm: 500 });
  assert.equal(resFlat.point, null);
  assert.equal(resFlat.grazing, true);

  // Shallow ray (~8.5°, sinAngle ~ 0.15) hitting far away must be clamped inside 500 mm
  const shallowRay = new THREE.Ray(
    new THREE.Vector3(0, 150, 0),
    new THREE.Vector3(0, -0.15, -1).normalize()
  );
  const resClamp = intersectWorkplaneSafe(shallowRay, xz, { maxDistMm: 500 });
  assert.ok(resClamp.point !== null);
  assert.equal(resClamp.clamped, true);
  assert.equal(resClamp.grazing, true);
  assert.ok(resClamp.point.length() <= 500.01);

  // Steep normal ray passes straight through unclamped
  const steepRay = new THREE.Ray(
    new THREE.Vector3(10, 100, 10),
    new THREE.Vector3(0, -1, 0)
  );
  const resSteep = intersectWorkplaneSafe(steepRay, xz, { maxDistMm: 500 });
  assert.ok(resSteep.point !== null);
  assert.equal(resSteep.clamped, false);
  assert.equal(resSteep.grazing, false);
  assert.ok(resSteep.point.distanceTo(new THREE.Vector3(10, 0, 10)) < 1e-4);
});

test('Geometry dispose is triggered cleanly when updating/removing geometries', () => {
  let disposedCount = 0;
  const g1 = new THREE.BufferGeometry();
  const origDispose1 = g1.dispose.bind(g1);
  g1.dispose = () => {
    disposedCount++;
    origDispose1();
  };

  const g2 = new THREE.BufferGeometry();
  const origDispose2 = g2.dispose.bind(g2);
  g2.dispose = () => {
    disposedCount++;
    origDispose2();
  };

  // Simulate SceneManager swap & delete cleanup contract
  const map = new Map();
  map.set('a', { geometry: g1 });
  const prev = map.get('a');
  if (prev.geometry !== g2) {
    prev.geometry.dispose();
    prev.geometry = g2;
  }
  assert.equal(disposedCount, 1);

  for (const [, item] of map.entries()) {
    item.geometry.dispose();
  }
  map.clear();
  assert.equal(disposedCount, 2);
});

test('Auto-Solid organic stroke and watertight Ribbon (open/closed, rect/circular) stay manifold', () => {
  // Hand-drawn organic closed blob (should stay freeform, auto-close, and extrude watertight)
  const blobPts = [];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 1.92;
    const r = 20 + Math.sin(a * 3) * 5;
    blobPts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  const organic = smoothOrganicStroke(blobPts, { autoClose: true });
  assert.equal(organic.type, 'freeform');
  assert.equal(organic.closed, true);

  const solidGeo = createExtrudeGeometry(organic.cleanPoints, XZ_PLANE, { height: 6, bevel: 0 });
  const aSolid = analyzeManifold(solidGeo);
  assert.equal(aSolid.openEdges, 0, 'Auto-Solid must have 0 open edges');
  assert.equal(aSolid.nonManifoldEdges, 0, 'Auto-Solid must have 0 non-manifold edges');
  assert.ok(aSolid.volumeCm3 > 1, 'Auto-Solid must have positive volume');

  // Open rectangular ribbon (e.g. handle / hook)
  const openPath = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(20, 0, 0),
    new THREE.Vector3(32, 0, -14),
    new THREE.Vector3(25, 0, -28),
  ];
  const openRect = createRibbonGeometry(openPath, { width: 6, thickness: 4, profile: 'rectangular', closed: false, planeNormal: XZ_PLANE.normal });
  const aOpenRect = analyzeManifold(openRect);
  assert.equal(aOpenRect.openEdges, 0);
  assert.equal(aOpenRect.nonManifoldEdges, 0);
  assert.ok(aOpenRect.volumeCm3 > 0.5);

  // Closed rectangular ribbon (e.g. glasses frame)
  const loopPath = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    loopPath.push(new THREE.Vector3(Math.cos(a) * 18, 0, Math.sin(a) * 14));
  }
  const closedRect = createRibbonGeometry(loopPath, { width: 4, thickness: 4, profile: 'rectangular', closed: true, planeNormal: XZ_PLANE.normal });
  const aClosedRect = analyzeManifold(closedRect);
  assert.equal(aClosedRect.openEdges, 0);
  assert.equal(aClosedRect.nonManifoldEdges, 0);
  assert.ok(aClosedRect.volumeCm3 > 0.5);

  // Open circular/elliptical ribbon
  const openCirc = createRibbonGeometry(openPath, { width: 5, thickness: 3, profile: 'circular', closed: false, planeNormal: XZ_PLANE.normal });
  const aOpenCirc = analyzeManifold(openCirc);
  assert.equal(aOpenCirc.openEdges, 0);
  assert.equal(aOpenCirc.nonManifoldEdges, 0);
  assert.ok(aOpenCirc.volumeCm3 > 0.3);
});

test('Magnetic anchor interior edge point aligns Auto-Plane depth offset exactly', () => {
  const edgeA = new THREE.Vector3(35, 10, -20);
  const edgeB = new THREE.Vector3(35, 10, 40);
  const cursorWorld = new THREE.Vector3(36, 11, 12);
  const closest = findClosestPointOnSegment3D(cursorWorld, edgeA, edgeB);
  assert.ok(Math.abs(closest.x - 35) < 1e-4);
  assert.ok(Math.abs(closest.y - 10) < 1e-4);
  assert.ok(Math.abs(closest.z - 12) < 1e-4);

  // Align YZ plane (normal +X) through interior edge point -> depthOffset === 35
  const yzOffset = computeAlignedPlaneOffset(closest, PLANE_PRESETS.YZ.normal);
  assert.ok(Math.abs(yzOffset - 35) < 1e-4);

  // Align XY plane (normal +Z) through interior edge point -> depthOffset === 12
  const xyOffset = computeAlignedPlaneOffset(closest, PLANE_PRESETS.XY.normal);
  assert.ok(Math.abs(xyOffset - 12) < 1e-4);
});

test('Push/Pull solid thickness update and inward negative CSG cut stay watertight', () => {
  const basePts = [
    { x: -25, y: -20 },
    { x: 25, y: -20 },
    { x: 25, y: 20 },
    { x: -25, y: 20 },
  ];
  const hostGeo = createExtrudeGeometry(basePts, XZ_PLANE, { height: 20, bevel: 0 });
  const hostVol = analyzeManifold(hostGeo).volumeCm3;

  // Auto-solid placed on top face of host (Y = 20)
  const topPlane = {
    origin: new THREE.Vector3(0, 20, 0),
    uAxis: new THREE.Vector3(1, 0, 0),
    vAxis: new THREE.Vector3(0, 0, -1),
    normal: new THREE.Vector3(0, 1, 0),
    label: 'Surface',
  };
  const bossPts = [
    { x: -8, y: -8 },
    { x: 8, y: -8 },
    { x: 8, y: 8 },
    { x: -8, y: 8 },
  ];
  const boss6 = createExtrudeGeometry(bossPts, topPlane, { height: 6, bevel: 0 });
  const boss14 = createExtrudeGeometry(bossPts, topPlane, { height: 14, bevel: 0 });
  assert.ok(analyzeManifold(boss14).volumeCm3 > analyzeManifold(boss6).volumeCm3 * 2.2);

  // Verify anchor computation places gizmo arrow tip at Y = 20 + 6 = 26
  const anchor = computeSolidPushPullAnchor({
    meta: {
      sourceType: 'autoSolid',
      height: 6,
      points2D: bossPts,
      plane: {
        origin: [0, 20, 0],
        uAxis: [1, 0, 0],
        vAxis: [0, 0, -1],
        normal: [0, 1, 0],
        label: 'Surface',
      },
    },
  });
  assert.ok(anchor && Math.abs(anchor.originWorld.y - 26) < 1e-4);

  // Inward negative push (-12 mm) subtracts a watertight pocket from host
  const cutterGeo = createExtrudeGeometry(bossPts, topPlane, { height: -12, bevel: 0 });
  const cutResult = performBoolean(hostGeo, null, cutterGeo, null, 'subtract');
  const aCut = analyzeManifold(cutResult);
  assert.equal(aCut.openEdges, 0, 'CSG cut result must be watertight');
  assert.equal(aCut.nonManifoldEdges, 0, 'CSG cut result must have 0 non-manifold edges');
  assert.ok(aCut.volumeCm3 < hostVol - 2.5, 'Volume must decrease after subtracting pocket');
});

test('Side-View Knife Slice splits a 3D block along a curved line into 2 watertight halves', () => {
  const boxPts = [
    { x: -30, y: -20 },
    { x: 30, y: -20 },
    { x: 30, y: 20 },
    { x: -30, y: 20 },
  ];
  const block = createExtrudeGeometry(boxPts, XZ_PLANE, { height: 30, bevel: 0 });
  const origVol = analyzeManifold(block).volumeCm3;

  // Side view plane (YZ) centered at (0, 15, 0)
  const sidePlane = {
    origin: new THREE.Vector3(0, 15, 0),
    uAxis: new THREE.Vector3(0, 0, -1),
    vAxis: new THREE.Vector3(0, 1, 0),
    normal: new THREE.Vector3(1, 0, 0),
  };

  // Gently curved diagonal slice across the block
  const curvePts = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const u = -30 + t * 60;
    const v = -2 + Math.sin(t * Math.PI) * 6;
    curvePts.push({ x: u, y: v });
  }

  const res = sliceSolidWithCurve(block, null, curvePts, sidePlane);
  assert.equal(res.sliced, true, 'Curved slice should split the block');
  assert.equal(res.analysisA.openEdges, 0, 'Part A must have 0 open edges');
  assert.equal(res.analysisA.nonManifoldEdges, 0, 'Part A must have 0 non-manifold edges');
  assert.equal(res.analysisB.openEdges, 0, 'Part B must have 0 open edges');
  assert.equal(res.analysisB.nonManifoldEdges, 0, 'Part B must have 0 non-manifold edges');
  assert.ok(res.analysisA.volumeCm3 > 1 && res.analysisB.volumeCm3 > 1);
  const sumVol = res.analysisA.volumeCm3 + res.analysisB.volumeCm3;
  assert.ok(Math.abs(sumVol - origVol) / origVol < 0.03, `Expected volume conservation, got ${sumVol} vs ${origVol}`);
});

test('2-point Reference Image calibration computes exact mm scale factor', () => {
  const r1 = computeCalibrationScaleFactor({ x: 0, y: 0, z: 0 }, { x: 25, y: 0, z: 0 }, 50);
  assert.equal(r1.valid, true);
  assert.ok(Math.abs(r1.scaleFactor - 2.0) < 1e-6);

  const rDiag = computeCalibrationScaleFactor({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, 25);
  assert.equal(rDiag.valid, true);
  assert.ok(Math.abs(rDiag.scaleFactor - 5.0) < 1e-6);

  assert.equal(computeCalibrationScaleFactor({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 50).valid, false);
  assert.equal(computeCalibrationScaleFactor({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, 0).valid, false);
});

test('Self-Intersection Guard detects figure-8 loop and blocks invalid extrude', () => {
  const figure8 = [
    { x: -20, y: -15 },
    { x: 0, y: 0 },
    { x: 20, y: 15 },
    { x: 20, y: -15 },
    { x: 0, y: 0 },
    { x: -20, y: 15 },
  ];
  assert.equal(hasSelfIntersection2D(figure8, true), true);
  assert.throws(
    () => createExtrudeGeometry(figure8, XZ_PLANE, { height: 6 }),
    /Outline crosses itself/
  );

  // Simple square must NOT trigger false positive
  const square = [
    { x: -10, y: -10 },
    { x: 10, y: -10 },
    { x: 10, y: 10 },
    { x: -10, y: 10 },
  ];
  assert.equal(hasSelfIntersection2D(square, true), false);
});

test('Hairpin Ribbon turn bevels safely and stays watertight', () => {
  const hairpin = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(30, 0, 0),
    new THREE.Vector3(2, 0, 1.5), // sharp ~177° hairpin reversal
  ];
  const geo = createRibbonGeometry(hairpin, { width: 4, thickness: 4, profile: 'rectangular', closed: false, planeNormal: XZ_PLANE.normal });
  const a = analyzeManifold(geo);
  assert.equal(a.openEdges, 0, 'Hairpin ribbon must have 0 open edges');
  assert.equal(a.nonManifoldEdges, 0, 'Hairpin ribbon must have 0 non-manifold edges');
  assert.ok(a.volumeCm3 > 0.1, 'Hairpin ribbon must have positive volume');

  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)));
    assert.ok(Math.abs(pos.getX(i)) < 100 && Math.abs(pos.getZ(i)) < 100);
  }
});

test('Project .f3d.json round-trip preserves schemaVersion 2.4.1 and rejects corrupt payloads', () => {
  const st = new AppState();
  st.sketches.set('sk_p1', {
    id: 'sk_p1',
    name: 'Loop 1',
    visible: true,
    type: 'circle',
    closed: true,
    is3DPolyline: false,
    mode: 'clean',
    snapStrength: 1,
    confidence: 0.99,
    params: { cx: 0, cy: 0, radius: 12 },
    plane: { ...XZ_PLANE, label: 'XZ' },
    rawPoints: [{ x: 12, y: 0 }, { x: 0, y: 12 }, { x: -12, y: 0 }],
    cleanPoints: [{ x: 12, y: 0 }, { x: 0, y: 12 }, { x: -12, y: 0 }],
    points: [{ x: 12, y: 0 }, { x: 0, y: 12 }, { x: -12, y: 0 }],
  });
  const exported = st.exportProjectJSON();
  assert.equal(exported.schemaVersion, '2.4.1');

  const restored = sanitizeSnapshot(JSON.parse(JSON.stringify(exported)));
  assert.equal(restored.valid, true);
  assert.equal(restored.sketches.length, 1);
  assert.equal(restored.sketches[0].id, 'sk_p1');

  const corrupt = sanitizeSnapshot({ bad: true });
  assert.equal(corrupt.valid, false);
});

test('Export print-readiness guard flags open edges and passes watertight solids', () => {
  const goodBox = new THREE.BoxGeometry(20, 20, 20);
  const goodCheck = evaluateExportPrintReadiness([goodBox]);
  assert.equal(goodCheck.printable, true);
  assert.equal(goodCheck.openEdges, 0);
  goodBox.dispose();

  // Open single plane has 4 open boundary edges
  const openPlane = new THREE.PlaneGeometry(20, 20);
  const badCheck = evaluateExportPrintReadiness([openPlane]);
  assert.equal(badCheck.printable, false);
  assert.ok(badCheck.openEdges > 0);
  openPlane.dispose();
});

test('Closing overshoot rectangle trims tail cleanly and produces watertight solid', () => {
  // Hand-drawn 40x30 rectangle where the closing stroke overshoots the start edge by 5 mm
  const overshotRect = [
    { x: -5, y: 0 },
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 15 },
    { x: 40, y: 30 },
    { x: 20, y: 30 },
    { x: 0, y: 30 },
    { x: 0, y: 15 },
    { x: 0, y: 0 },
    { x: 0, y: -5 }, // 5 mm overshoot past the first edge!
  ];
  const res = smoothOrganicStroke(overshotRect, { autoClose: true });
  assert.equal(res.closed, true);
  assert.equal(hasSelfIntersection2D(res.cleanPoints, true), false, 'Trimmed overshot rectangle must not self-intersect');

  const geo = createExtrudeGeometry(res.cleanPoints, XZ_PLANE, { height: 6, bevel: 0 });
  const a = analyzeManifold(geo);
  assert.equal(a.openEdges, 0, 'Extruded trimmed rectangle must be watertight');
  assert.equal(a.nonManifoldEdges, 0);
  assert.ok(a.volumeCm3 > 4, `Expected meaningful volume, got ${a.volumeCm3}`);
});

test('Corner jitter / backtrack rectangle cleans up and produces watertight solid', () => {
  // Rectangle with a 1-2 mm stylus backtrack jitter spike at the top-right corner
  const jitterRect = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 40, y: 0 },
    { x: 38.5, y: 1.2 }, // tiny corner backtrack
    { x: 40.3, y: 0.4 }, // tiny micro-loop
    { x: 40, y: 15 },
    { x: 40, y: 30 },
    { x: 20, y: 30 },
    { x: 0, y: 30 },
    { x: 0, y: 15 },
    { x: 0.8, y: 1.0 },
  ];
  const res = smoothOrganicStroke(jitterRect, { autoClose: true });
  assert.equal(res.closed, true);
  assert.equal(hasSelfIntersection2D(res.cleanPoints, true), false, 'Corner jitter rectangle must not self-intersect');

  const geo = createExtrudeGeometry(res.cleanPoints, XZ_PLANE, { height: 6, bevel: 0 });
  const a = analyzeManifold(geo);
  assert.equal(a.openEdges, 0, 'Extruded jitter rectangle must be watertight');
  assert.equal(a.nonManifoldEdges, 0);
  assert.ok(a.volumeCm3 > 4);
});

test('True figure-8 stroke is still caught and rejected after organic smoothing', () => {
  const fig8 = [];
  for (let i = 0; i <= 24; i++) {
    const t = (i / 24) * Math.PI * 2;
    fig8.push({ x: Math.sin(t) * 25, y: Math.sin(t * 2) * 18 });
  }
  const res = smoothOrganicStroke(fig8, { autoClose: true });
  assert.equal(hasSelfIntersection2D(res.cleanPoints, true), true, 'True figure-8 must still be detected');
  assert.throws(
    () => createExtrudeGeometry(res.cleanPoints, XZ_PLANE, { height: 6 }),
    /Outline crosses itself/
  );
});

test('True Feature-Edge Filter ignores flat-face diagonals and returns exact outer edges & corners', () => {
  const box = new THREE.BoxGeometry(40, 20, 30);
  const feat = extractFeatureEdges(box, 15);
  assert.equal(feat.edges.length, 12, `Box must have 12 true outer edges (got ${feat.edges.length})`);
  assert.equal(feat.corners.length, 8, `Box must have 8 true corners (got ${feat.corners.length})`);
  assert.equal(feat.midpoints.length, 12, 'Each of the 12 outer edges must have 1 midpoint');
  box.dispose();
});

test('Instant Cut mode carves a watertight through-hole into a host solid', () => {
  const basePts = [
    { x: -30, y: -20 },
    { x: 30, y: -20 },
    { x: 30, y: 20 },
    { x: -30, y: 20 },
  ];
  const hostGeo = createExtrudeGeometry(basePts, XZ_PLANE, { height: 20, bevel: 0 });
  const baseVol = analyzeManifold(hostGeo).volumeCm3;

  const topPlane = {
    origin: new THREE.Vector3(0, 20, 0),
    uAxis: new THREE.Vector3(1, 0, 0),
    vAxis: new THREE.Vector3(0, 0, -1),
    normal: new THREE.Vector3(0, 1, 0),
  };
  const holePts = [];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    holePts.push({ x: Math.cos(a) * 8, y: Math.sin(a) * 8 });
  }

  const cutRes = evaluateLiveBooleanMode({
    hostBaseGeo: hostGeo,
    points2D: holePts,
    plane: topPlane,
    cutDepth: 25,
    mode: 'cut',
  });
  assert.equal(cutRes.ok, true);
  assert.equal(cutRes.analysis.openEdges, 0);
  assert.equal(cutRes.analysis.nonManifoldEdges, 0);
  assert.ok(cutRes.analysis.volumeCm3 < baseVol - 3, 'Through-hole must reduce solid volume');
  cutRes.mergedGeo.dispose();
  hostGeo.dispose();
});

test('Live Separate -> Add -> Cut switching stays strictly watertight on preserved host base', () => {
  const basePts = [
    { x: -25, y: -20 },
    { x: 25, y: -20 },
    { x: 25, y: 20 },
    { x: -25, y: 20 },
  ];
  const hostBaseGeo = createExtrudeGeometry(basePts, XZ_PLANE, { height: 18, bevel: 0 });
  const baseVol = analyzeManifold(hostBaseGeo).volumeCm3;

  const topPlane = {
    origin: new THREE.Vector3(0, 18, 0),
    uAxis: new THREE.Vector3(1, 0, 0),
    vAxis: new THREE.Vector3(0, 0, -1),
    normal: new THREE.Vector3(0, 1, 0),
  };
  const bossPts = [
    { x: -8, y: -8 },
    { x: 8, y: -8 },
    { x: 8, y: 8 },
    { x: -8, y: 8 },
  ];

  const sep = evaluateLiveBooleanMode({ hostBaseGeo, points2D: bossPts, plane: topPlane, height: 10, mode: 'separate' });
  assert.equal(sep.ok, true);
  assert.equal(sep.analysis.openEdges, 0);
  assert.equal(sep.analysis.nonManifoldEdges, 0);

  const add = evaluateLiveBooleanMode({ hostBaseGeo, points2D: bossPts, plane: topPlane, height: 10, mode: 'add' });
  assert.equal(add.ok, true);
  assert.equal(add.analysis.openEdges, 0);
  assert.equal(add.analysis.nonManifoldEdges, 0);
  assert.ok(add.analysis.volumeCm3 > baseVol + 2, 'Add must increase merged volume');

  const cut = evaluateLiveBooleanMode({ hostBaseGeo, points2D: bossPts, plane: topPlane, cutDepth: 10, mode: 'cut' });
  assert.equal(cut.ok, true);
  assert.equal(cut.analysis.openEdges, 0);
  assert.equal(cut.analysis.nonManifoldEdges, 0);
  assert.ok(cut.analysis.volumeCm3 < baseVol - 2, 'Cut must decrease merged volume');

  sep.hostGeo.dispose();
  sep.childGeo.dispose();
  add.mergedGeo.dispose();
  cut.mergedGeo.dispose();
  hostBaseGeo.dispose();
});

test('One-tap Hollow (2.0 mm wall) produces a watertight open-top shell', () => {
  const boxPts = [
    { x: -20, y: -20 },
    { x: 20, y: -20 },
    { x: 20, y: 20 },
    { x: -20, y: 20 },
  ];
  const block = createExtrudeGeometry(boxPts, XZ_PLANE, { height: 24, bevel: 0 });
  const origVol = analyzeManifold(block).volumeCm3;

  const hollow = createShellGeometry(block, { wallThicknessMm: 2.0, openFace: 'top' });
  const a = analyzeManifold(hollow);
  assert.equal(a.openEdges, 0, 'Hollow shell must have 0 open edges');
  assert.equal(a.nonManifoldEdges, 0, 'Hollow shell must have 0 non-manifold edges');
  assert.ok(a.volumeCm3 > 1 && a.volumeCm3 < origVol * 0.65, 'Hollow shell must significantly reduce interior volume');
  hollow.dispose();
  block.dispose();
});

test('Rect & Circle 2D shape builders produce exact-dimension watertight 3D solids', () => {
  const rect = buildRectPoints2D({ x: -20, y: -15 }, { x: 20, y: 15 });
  assert.equal(rect.width, 40);
  assert.equal(rect.height, 30);
  assert.equal(rect.label, '40.0 × 30.0 mm');

  const rectGeo = createExtrudeGeometry(rect.points, XZ_PLANE, { height: 6, bevel: 0 });
  const aRect = analyzeManifold(rectGeo);
  assert.equal(aRect.openEdges, 0);
  assert.equal(aRect.nonManifoldEdges, 0);
  assert.ok(Math.abs(aRect.boundingBox.width - 40) < 0.05);
  assert.ok(Math.abs(aRect.boundingBox.depth - 30) < 0.05);
  assert.ok(Math.abs(aRect.boundingBox.height - 6) < 0.05);
  rectGeo.dispose();

  const circle = buildCirclePoints2D({ x: 0, y: 0 }, { x: 12, y: 0 }, 48);
  assert.equal(circle.radius, 12);
  assert.equal(circle.diameter, 24);
  assert.equal(circle.label, 'Ø 24.0 mm');

  const circGeo = createExtrudeGeometry(circle.points, XZ_PLANE, { height: 10, bevel: 0 });
  const aCirc = analyzeManifold(circGeo);
  assert.equal(aCirc.openEdges, 0);
  assert.equal(aCirc.nonManifoldEdges, 0);
  assert.ok(Math.abs(aCirc.boundingBox.width - 24) < 0.15);
  assert.ok(Math.abs(aCirc.boundingBox.height - 10) < 0.05);
  circGeo.dispose();
});

test('Line closed polygon points extrude into a clean watertight 3D solid', () => {
  const lShape = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 15 },
    { x: 15, y: 15 },
    { x: 15, y: 35 },
    { x: 0, y: 35 },
  ];
  const geo = createExtrudeGeometry(lShape, XZ_PLANE, { height: 8, bevel: 0 });
  const a = analyzeManifold(geo);
  assert.equal(a.openEdges, 0);
  assert.equal(a.nonManifoldEdges, 0);
  // Area = 40*15 + 15*20 = 900 mm^2 -> Volume = 900 * 8 = 7200 mm^3 = 7.2 cm^3
  assert.ok(Math.abs(a.volumeCm3 - 7.2) < 0.05, `Expected 7.2 cm³, got ${a.volumeCm3}`);
  geo.dispose();
});

test('ViewCube face mapping returns exact perpendicular camera pose and matching workplane', () => {
  const cases = [
    { face: 'FRONT',  plane: 'XY', expectedLook: [0, 0, -1] },
    { face: 'BACK',   plane: 'XY', expectedLook: [0, 0, 1] },
    { face: 'RIGHT',  plane: 'YZ', expectedLook: [-1, 0, 0] },
    { face: 'LEFT',   plane: 'YZ', expectedLook: [1, 0, 0] },
    { face: 'TOP',    plane: 'XZ', expectedLook: [0, -1, 0] },
    { face: 'BOTTOM', plane: 'XZ', expectedLook: [0, 1, 0] },
  ];

  for (const c of cases) {
    const pose = getViewCubePose(c.face, new THREE.Vector3(0, 0, 0), 160);
    assert.equal(pose.planeMode, c.plane, `${c.face} must lock to ${c.plane}`);
    const expected = new THREE.Vector3(...c.expectedLook);
    assert.ok(pose.lookDir.dot(expected) > 0.9999, `${c.face} lookDir mismatch`);
  }

  const iso = getViewCubePose('ISO', new THREE.Vector3(0, 0, 0), 160);
  assert.equal(iso.planeMode, 'auto');
  assert.ok(iso.position.x > 0 && iso.position.y > 0 && iso.position.z > 0);
});

test('2D Grid Snap quantizes coordinates cleanly to 5 mm grid', () => {
  assert.deepEqual(snapPoint2DToGrid({ x: 12.3, y: -7.6 }, 5), { x: 10, y: -10 });
  assert.deepEqual(snapPoint2DToGrid({ x: 12.6, y: 2.4 }, 5), { x: 15, y: 0 });
});

test('One-Euro Stroke Stabilizer reduces jitter variance while preserving exact start/end', () => {
  const noisy = [];
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    const jitter = i === 0 || i === 30 ? 0 : (i % 2 === 0 ? 1.8 : -1.8);
    noisy.push({ x: t * 60, y: jitter });
  }
  const stabilized = stabilizeStrokePoints(noisy, { stepMs: 16 });
  assert.deepEqual(stabilized[0], noisy[0], 'Start point must stay exact');
  assert.deepEqual(stabilized[stabilized.length - 1], noisy[noisy.length - 1], 'End point must stay exact');

  const variance = (arr) => arr.reduce((s, p) => s + p.y * p.y, 0) / arr.length;
  assert.ok(variance(stabilized) < variance(noisy) * 0.45, 'Stabilizer must significantly reduce tremor variance');
});

test('QuickShape (Hold-to-Snap) snaps noisy rectangle, circle, and line into watertight geometry', () => {
  // Noisy closed rectangle
  const rectPts = [];
  const corners = [[-20, -15], [20, -15], [20, 15], [-20, 15], [-20, -15]];
  for (let s = 0; s < 4; s++) {
    const [x0, y0] = corners[s];
    const [x1, y1] = corners[s + 1];
    for (let i = 0; i < 6; i++) {
      const t = i / 6;
      const n = Math.sin(i * 2.1 + s) * 0.9;
      rectPts.push({ x: x0 + (x1 - x0) * t + n, y: y0 + (y1 - y0) * t - n * 0.7 });
    }
  }
  rectPts.push({ x: -19.5, y: -14.5 });
  const qRect = detectQuickShape(rectPts);
  assert.equal(qRect.snapped, true);
  assert.equal(qRect.kind, 'rectangle');
  const gRect = createExtrudeGeometry(qRect.points, XZ_PLANE, { height: 6, bevel: 0 });
  assert.equal(analyzeManifold(gRect).openEdges, 0);
  gRect.dispose();

  // Noisy closed circle
  const circPts = [];
  for (let i = 0; i <= 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const r = 16 + Math.sin(a * 5) * 0.8;
    circPts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  const qCirc = detectQuickShape(circPts);
  assert.equal(qCirc.snapped, true);
  assert.equal(qCirc.kind, 'circle');
  const gCirc = createExtrudeGeometry(qCirc.points, XZ_PLANE, { height: 6, bevel: 0 });
  assert.equal(analyzeManifold(gCirc).openEdges, 0);
  gCirc.dispose();

  // Slightly tilted open line (3.5 deg -> snaps to 0 deg)
  const linePts = [];
  const rad35 = (3.5 * Math.PI) / 180;
  for (let i = 0; i <= 12; i++) {
    const d = i * 4;
    linePts.push({ x: Math.cos(rad35) * d, y: Math.sin(rad35) * d + Math.sin(i) * 0.3 });
  }
  const qLine = detectQuickShape(linePts);
  assert.equal(qLine.snapped, true);
  assert.equal(qLine.kind, 'line');
  assert.equal(qLine.params.angleDeg, 0);
});

test('Smart Angle Lock snaps 3.5°->0°, 86°->90°, 43°->45° and leaves 22° free', () => {
  const o = { x: 0, y: 0 };
  const atDeg = (deg, len = 40) => ({ x: Math.cos((deg * Math.PI) / 180) * len, y: Math.sin((deg * Math.PI) / 180) * len });

  const s0 = snapAngle2D(o, atDeg(3.5));
  assert.equal(s0.snapped, true);
  assert.equal(s0.angleDeg, 0);

  const s90 = snapAngle2D(o, atDeg(86));
  assert.equal(s90.snapped, true);
  assert.equal(s90.angleDeg, 90);

  const s45 = snapAngle2D(o, atDeg(43));
  assert.equal(s45.snapped, true);
  assert.equal(s45.angleDeg, 45);

  const sFree = snapAngle2D(o, atDeg(22));
  assert.equal(sFree.snapped, false);
});

test('Organic preservation keeps intentional S-curved closed shape freeform on normal release', () => {
  const bean = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const r = 18 + Math.sin(a * 2) * 7 + Math.cos(a * 3) * 4;
    bean.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  const res = smoothOrganicStroke(bean, { autoClose: true });
  assert.equal(res.type, 'freeform');
  assert.equal(res.closed, true);
  assert.ok(res.cleanPoints.length >= 24, 'Organic shape must not be collapsed into a 4-vertex rectangle');
});

test('Duplicate / Copy solid creates independent watertight geometry unaffected by copy disposal', () => {
  const orig = createExtrudeGeometry(
    [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }],
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );
  const copy = orig.clone();
  copy.translate(10, 0, 0);
  const aCopy = analyzeManifold(copy);
  assert.equal(aCopy.openEdges, 0);
  assert.equal(aCopy.nonManifoldEdges, 0);

  copy.dispose();
  const aOrig = analyzeManifold(orig);
  assert.equal(aOrig.openEdges, 0);
  assert.ok(aOrig.volumeCm3 > 3.9);
  orig.dispose();
});

test('Long-Press vs Hold-to-Snap separation rule prevents conflict', () => {
  assert.equal(shouldTriggerLongPress({ movedPx: 2, pathPx: 3 }), true);
  assert.equal(shouldTriggerLongPress({ movedPx: 8, pathPx: 8 }), false);
  assert.equal(shouldTriggerLongPress({ movedPx: 2, pathPx: 45 }), false);
});

test('Forgiving freehand circle with 20% open gap snaps to circle and produces watertight hollow ring', () => {
  // Hand-drawn circle covering ~290° (leaving ~20% gap) with slight wobble
  const wobblyArc = [];
  for (let i = 0; i <= 22; i++) {
    const a = (i / 22) * ((295 * Math.PI) / 180);
    const r = 18 + Math.sin(i * 1.7) * 1.4;
    wobblyArc.push({ x: Math.cos(a) * r, y: Math.sin(a) * r * 1.08 });
  }
  const q = detectQuickShape(wobblyArc);
  assert.equal(q.snapped, true, 'Forgiving circle should snap');
  assert.equal(q.kind, 'circle');
  assert.equal(q.closed, true);

  const xyPlane = {
    origin: new THREE.Vector3(0, 0, 0),
    uAxis: PLANE_PRESETS.XY.uAxis.clone(),
    vAxis: PLANE_PRESETS.XY.vAxis.clone(),
    normal: PLANE_PRESETS.XY.normal.clone(),
  };
  const pts3 = q.points.map((p) => new THREE.Vector3(p.x, p.y, 0));
  const ringGeo = createRibbonGeometry(pts3, {
    width: 4,
    thickness: 4,
    profile: 'rectangular',
    closed: true,
    planeNormal: xyPlane.normal,
  });
  const a = analyzeManifold(ringGeo);
  assert.equal(a.openEdges, 0, 'Hollow ring must be watertight');
  assert.equal(a.nonManifoldEdges, 0);
  assert.ok(a.volumeCm3 > 1);
  ringGeo.dispose();
});

test('Same-Plane Depth Lock projects snapped solid front face (+2 mm) back onto XY z=0 plane', () => {
  const xyPlane = {
    origin: new THREE.Vector3(0, 0, 0),
    uAxis: PLANE_PRESETS.XY.uAxis.clone(),
    vAxis: PLANE_PRESETS.XY.vAxis.clone(),
    normal: PLANE_PRESETS.XY.normal.clone(),
  };
  const frontFaceSnap = new THREE.Vector3(18, 5, 2.0); // front face of a 4 mm ribbon centered at z=0
  const projected = projectWorldPointOntoPlane(frontFaceSnap, xyPlane);
  assert.ok(Math.abs(projected.x - 18) < 1e-5);
  assert.ok(Math.abs(projected.y - 5) < 1e-5);
  assert.ok(Math.abs(projected.z - 0) < 1e-5, 'Projected bridge start must stay exactly on z=0');
});

test('Centered Ribbon geometry sits symmetrically (-depth/2 .. +depth/2) around its workplane', () => {
  const pts3 = [
    new THREE.Vector3(-20, 0, 0),
    new THREE.Vector3(0, 5, 0),
    new THREE.Vector3(20, 0, 0),
  ];
  const geo = createRibbonGeometry(pts3, {
    width: 4,
    thickness: 6,
    profile: 'rectangular',
    closed: false,
    planeNormal: PLANE_PRESETS.XY.normal,
  });
  geo.computeBoundingBox();
  assert.ok(Math.abs(geo.boundingBox.min.z - (-3)) < 0.05, `Expected min.z ≈ -3, got ${geo.boundingBox.min.z}`);
  assert.ok(Math.abs(geo.boundingBox.max.z - 3) < 0.05, `Expected max.z ≈ +3, got ${geo.boundingBox.max.z}`);
  assert.equal(analyzeManifold(geo).openEdges, 0);
  geo.dispose();
});

test('Ribbon mode with Circle and Rect produces watertight hollow rings and rectangular frames', () => {
  const circle = buildCirclePoints2D({ x: 0, y: 0 }, { x: 15, y: 0 }, 48);
  const circPts3 = circle.points.map((p) => new THREE.Vector3(p.x, p.y, 0));
  const ring = createRibbonGeometry(circPts3, { width: 4, thickness: 4, profile: 'rectangular', closed: true, planeNormal: PLANE_PRESETS.XY.normal });
  const aRing = analyzeManifold(ring);
  assert.equal(aRing.openEdges, 0);
  assert.equal(aRing.nonManifoldEdges, 0);
  // Solid disk volume would be pi*15^2*4 = 2827 mm^3 = 2.83 cm^3; hollow 4mm ring is ~1.5 cm^3
  assert.ok(aRing.volumeCm3 > 0.8 && aRing.volumeCm3 < 2.2, `Expected hollow ring volume, got ${aRing.volumeCm3}`);
  ring.dispose();

  const rect = buildRectPoints2D({ x: -20, y: -15 }, { x: 20, y: 15 });
  const rectPts3 = rect.points.map((p) => new THREE.Vector3(p.x, p.y, 0));
  const frame = createRibbonGeometry(rectPts3, { width: 4, thickness: 4, profile: 'rectangular', closed: true, planeNormal: PLANE_PRESETS.XY.normal });
  const aFrame = analyzeManifold(frame);
  assert.equal(aFrame.openEdges, 0);
  assert.equal(aFrame.nonManifoldEdges, 0);
  // Solid box volume would be 40*30*4 = 4.8 cm^3; hollow 4mm frame is ~2.24 cm^3
  assert.ok(aFrame.volumeCm3 > 1.2 && aFrame.volumeCm3 < 3.5, `Expected hollow frame volume, got ${aFrame.volumeCm3}`);
  frame.dispose();
});

test('Camera-Nearest Snap Priority picks front rim over overlapping back rim and rejects occluded candidates', () => {
  // Simulates RIGHT side view looking from +X toward -X:
  // Front right rim corner at x=+50 (cameraDist=100), overlapping back left rim corner at x=-50 (cameraDist=200)
  const frontCorner = {
    worldPoint: new THREE.Vector3(50, 10, 0),
    type: 'corner',
    priority: 1,
    screenDist: 5.5,
    cameraDist: 100,
    solidId: 'right-ring',
  };
  const backCorner = {
    worldPoint: new THREE.Vector3(-50, 10, 0),
    type: 'corner',
    priority: 1,
    screenDist: 2.0, // slightly closer in 2D screen space, but 100 mm further back!
    cameraDist: 200,
    solidId: 'left-ring',
  };

  const picked = pickBestSnapCandidate([backCorner, frontCorner], Infinity);
  assert.equal(picked.solidId, 'right-ring', 'Camera-nearest front rim must win over overlapping back rim');
  assert.equal(picked.worldPoint.x, 50);

  // When a front surface is hit at distance 100, a back candidate at 200 must be rejected as occluded
  const onlyBackOccluded = pickBestSnapCandidate([backCorner], 100);
  assert.equal(onlyBackOccluded, null, 'Occluded back-side candidate behind front surface must be rejected');
});

test('Smart Side-View Depth Alignment shifts plane offset when perpDist > 5 mm and keeps lock when <= 5 mm', () => {
  // Case 1: RIGHT view (YZ plane at x=0) snapping to right glasses rim at x=+55 mm
  const yzPlane = {
    origin: new THREE.Vector3(0, 0, 0),
    uAxis: PLANE_PRESETS.YZ.uAxis.clone(),
    vAxis: PLANE_PRESETS.YZ.vAxis.clone(),
    normal: PLANE_PRESETS.YZ.normal.clone(),
  };
  const rightRimEdge = new THREE.Vector3(55, 10, 0);
  const sideAlign = resolveDepthAlignmentForSnap(rightRimEdge, yzPlane, 5.0);
  assert.equal(sideAlign.shifted, true, 'Side view snapping to x=+55 rim must shift depth offset');
  assert.ok(Math.abs(sideAlign.offsetMm - 55) < 1e-4, `Expected offsetMm=55, got ${sideAlign.offsetMm}`);
  assert.ok(Math.abs(sideAlign.pointOnPlane.x - 55) < 1e-4);

  // Case 2: FRONT view (XY plane at z=0) snapping to +2 mm front face of a 4 mm ribbon for a bridge
  const xyPlane = {
    origin: new THREE.Vector3(0, 0, 0),
    uAxis: PLANE_PRESETS.XY.uAxis.clone(),
    vAxis: PLANE_PRESETS.XY.vAxis.clone(),
    normal: PLANE_PRESETS.XY.normal.clone(),
  };
  const frontFaceSnap = new THREE.Vector3(18, 5, 2.0);
  const frontAlign = resolveDepthAlignmentForSnap(frontFaceSnap, xyPlane, 5.0);
  assert.equal(frontAlign.shifted, false, 'FRONT bridge snapping to +2 mm face must preserve Same-Plane Depth Lock');
  assert.ok(Math.abs(frontAlign.pointOnPlane.z) < 1e-5, `Expected bridge start at z=0, got ${frontAlign.pointOnPlane.z}`);
});

test('Glasses Temple Attachment E2E: FRONT frame + RIGHT temple (+55) + LEFT temple (-55) stay aligned and watertight', () => {
  // 1. FRONT frame rings at x=-35 and x=+35 (outer edges at x=-55 and x=+55), centered at z=0
  const leftCircle = buildCirclePoints2D({ x: -35, y: 15 }, { x: -55, y: 15 }, 48);
  const rightCircle = buildCirclePoints2D({ x: 35, y: 15 }, { x: 55, y: 15 }, 48);
  const leftRing = createRibbonGeometry(
    leftCircle.points.map((p) => new THREE.Vector3(p.x, p.y, 0)),
    { width: 4, thickness: 4, profile: 'rectangular', closed: true, planeNormal: PLANE_PRESETS.XY.normal }
  );
  const rightRing = createRibbonGeometry(
    rightCircle.points.map((p) => new THREE.Vector3(p.x, p.y, 0)),
    { width: 4, thickness: 4, profile: 'rectangular', closed: true, planeNormal: PLANE_PRESETS.XY.normal }
  );

  // 2. RIGHT view (YZ plane) snaps to right outer rim (x=+55, y=15, z=0) -> depth shifts to x=+55
  const yzPlane = {
    origin: new THREE.Vector3(0, 0, 0),
    uAxis: PLANE_PRESETS.YZ.uAxis.clone(),
    vAxis: PLANE_PRESETS.YZ.vAxis.clone(),
    normal: PLANE_PRESETS.YZ.normal.clone(),
  };
  const rightAlign = resolveDepthAlignmentForSnap(new THREE.Vector3(55, 15, 0), yzPlane, 5.0);
  assert.equal(rightAlign.shifted, true);
  const rightTemple = createRibbonGeometry(
    [
      new THREE.Vector3(rightAlign.offsetMm, 15, 1), // 1 mm seated into rim
      new THREE.Vector3(rightAlign.offsetMm, 15, -90),
      new THREE.Vector3(rightAlign.offsetMm, 0, -110),
    ],
    { width: 4, thickness: 4, profile: 'rectangular', closed: false, planeNormal: PLANE_PRESETS.YZ.normal }
  );

  // 3. LEFT view (YZ plane) snaps to left outer rim (x=-55, y=15, z=0) -> depth shifts to x=-55
  const leftAlign = resolveDepthAlignmentForSnap(new THREE.Vector3(-55, 15, 0), yzPlane, 5.0);
  assert.equal(leftAlign.shifted, true);
  const leftTemple = createRibbonGeometry(
    [
      new THREE.Vector3(leftAlign.offsetMm, 15, 1),
      new THREE.Vector3(leftAlign.offsetMm, 15, -90),
      new THREE.Vector3(leftAlign.offsetMm, 0, -110),
    ],
    { width: 4, thickness: 4, profile: 'rectangular', closed: false, planeNormal: PLANE_PRESETS.YZ.normal }
  );

  for (const [label, geo, expectedX] of [
    ['leftRing', leftRing, null],
    ['rightRing', rightRing, null],
    ['rightTemple', rightTemple, 55],
    ['leftTemple', leftTemple, -55],
  ]) {
    const a = analyzeManifold(geo);
    assert.equal(a.openEdges, 0, `${label} must be watertight`);
    assert.equal(a.nonManifoldEdges, 0, `${label} must have 0 non-manifold edges`);
    if (expectedX !== null) {
      geo.computeBoundingBox();
      const cx = (geo.boundingBox.min.x + geo.boundingBox.max.x) / 2;
      assert.ok(Math.abs(cx - expectedX) < 0.1, `${label} X center expected ${expectedX}, got ${cx}`);
    }
    geo.dispose();
  }
});

test('Digitizer Spike Guard drops 1-frame +120px glitch while tracking genuine fast motion', () => {
  const guard = new DigitizerSpikeGuard({ maxJumpPx: 45, maxDtMs: 30 });
  const start = { x: 0, y: 0 };
  guard.reset(start, start, 0);

  // Smooth straight stroke along X with a single-frame +120 px Y glitch at t=48ms
  const out = [start];
  const samples = [
    { x: 10, y: 0, t: 16 },
    { x: 20, y: 0, t: 32 },
    { x: 25, y: 120, t: 48 }, // 1-frame digitizer spike (+120 px in 16 ms)
    { x: 30, y: 0, t: 64 },   // returns to straight path -> spike must be dropped!
    { x: 40, y: 0, t: 80 },
  ];
  for (const s of samples) {
    const acc = guard.process({ x: s.x, y: s.y }, { x: s.x, y: s.y }, s.t);
    for (const a of acc) out.push(a);
  }
  const maxY = Math.max(...out.map((p) => Math.abs(p.y)));
  assert.ok(maxY < 1e-6, `Expected 1-frame +120px spike to be dropped, got maxY=${maxY}`);
  assert.equal(out.length, 5, 'Should keep all 4 valid points + start without the spike');

  // Genuine fast motion: two consecutive samples at the new fast position must be accepted
  const fastGuard = new DigitizerSpikeGuard({ maxJumpPx: 45, maxDtMs: 30 });
  fastGuard.reset({ x: 0, y: 0 }, { x: 0, y: 0 }, 0);
  const held = fastGuard.process({ x: 80, y: 0 }, { x: 80, y: 0 }, 16);
  assert.equal(held.length, 0, 'First large jump held for 1 frame');
  const confirmed = fastGuard.process({ x: 110, y: 0 }, { x: 110, y: 0 }, 32);
  assert.equal(confirmed.length, 2, 'Consecutive fast motion confirms both samples');
  assert.equal(confirmed[0].x, 80);
  assert.equal(confirmed[1].x, 110);
});

test('Angle-Lock Hysteresis enters at 5°, stays locked at 7.5°, and releases at 10°', () => {
  const anchor = { x: 0, y: 0 };
  const atDeg = (d) => ({
    x: Math.cos((d * Math.PI) / 180) * 50,
    y: Math.sin((d * Math.PI) / 180) * 50,
  });

  // Enter lock at 5° (<= 6° entry threshold)
  const enter = snapAngle2D(anchor, atDeg(5), { stepDeg: 45, enterThresholdDeg: 6, exitThresholdDeg: 9, lockedAxisDeg: null });
  assert.equal(enter.snapped, true);
  assert.equal(enter.angleDeg, 0);
  assert.equal(enter.lockedAxisDeg, 0);

  // Stay locked at 7.5° (between 6° and 9° exit threshold)
  const hold = snapAngle2D(anchor, atDeg(7.5), { stepDeg: 45, enterThresholdDeg: 6, exitThresholdDeg: 9, lockedAxisDeg: enter.lockedAxisDeg });
  assert.equal(hold.snapped, true, 'Must stay locked at 7.5° due to hysteresis');
  assert.equal(hold.angleDeg, 0);
  assert.ok(Math.abs(hold.point.y) < 1e-6);

  // Release lock at 10° (> 9° exit threshold)
  const release = snapAngle2D(anchor, atDeg(10), { stepDeg: 45, enterThresholdDeg: 6, exitThresholdDeg: 9, lockedAxisDeg: hold.lockedAxisDeg });
  assert.equal(release.snapped, false, 'Must release lock at 10°');
  assert.equal(release.lockedAxisDeg, null);
});

test('Mid-Stroke Snap Suppression & Strict Stylus Pointer Isolation', () => {
  // Freehand ('sketch') must NOT pull magnetically during pointermove, whereas Rect/Circle/Line keep snap active
  assert.equal(shouldSnapDuringMove('sketch', true), false);
  assert.equal(shouldSnapDuringMove('slice', true), false);
  assert.equal(shouldSnapDuringMove('rect', true), true);
  assert.equal(shouldSnapDuringMove('circle', true), true);
  assert.equal(shouldSnapDuringMove('line', true), true);
  assert.equal(shouldSnapDuringMove('rect', false), false);

  // Active stylus (pen, pointerId=10) ignores stray palm/touch (pointerId=20) and any other pointerId
  const activePen = { drawing: true, activeDrawPointerId: 10, activeDrawPointerType: 'pen' };
  assert.equal(shouldIgnorePointerDuringDraw(activePen, { pointerId: 10, pointerType: 'pen' }), false);
  assert.equal(shouldIgnorePointerDuringDraw(activePen, { pointerId: 20, pointerType: 'touch' }), true);
  assert.equal(shouldIgnorePointerDuringDraw(activePen, { pointerId: 99, pointerType: 'pen' }), true);
  assert.equal(shouldIgnorePointerDuringDraw({ drawing: false, activeDrawPointerId: null, activeDrawPointerType: null }, { pointerId: 20, pointerType: 'touch' }), false);
});

test('Structural-Sharing Copy-on-Write Undo/Redo shares Float32Array buffers and blocks in-place corruption', () => {
  const state = new AppState();
  const geoA = new THREE.BoxGeometry(20, 20, 20);
  const geoB = new THREE.BoxGeometry(10, 10, 10);

  state.solids.set('s1', {
    id: 's1', name: 'Box A', visible: true, kind: 'solid', meta: {},
    position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    geometry: geoA,
  });
  state.pushHistory();

  state.solids.set('s2', {
    id: 's2', name: 'Box B', visible: true, kind: 'solid', meta: {},
    position: new THREE.Vector3(30, 0, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    geometry: geoB,
  });
  state.pushHistory();

  const snap1 = state.history[0];
  const snap2 = state.history[1];
  const buf1 = snap1.solids[0].geometry.position;
  const buf2 = snap2.solids[0].geometry.position;

  assert.ok(buf1 instanceof Float32Array, 'History geometry should store binary Float32Array');
  assert.equal(buf1, buf2, 'Unchanged solid must share the exact same Float32Array reference across history steps');

  // Copy-on-write: deserialize and mutate in-place -> shared history buffer must remain untouched!
  const origX0 = buf1[0];
  const restored = deserializeGeometry(snap1.solids[0].geometry);
  restored.translate(500, 0, 0);
  assert.equal(buf1[0], origX0, 'In-place mutation on deserialized geometry must never corrupt shared history buffer');

  // In-place mutation on active geoA (which bumps position.version) must invalidate binary cache on next snapshot
  geoA.translate(100, 0, 0);
  const snap3 = state.exportBinarySnapshot();
  const buf3 = snap3.solids[0].geometry.position;
  assert.notEqual(buf3, buf1, 'Mutated geometry must produce a fresh Float32Array snapshot');
  assert.equal(buf1[0], origX0, 'Previous history snapshot remains immutable after active geometry mutation');

  restored.dispose();
  geoA.dispose();
  geoB.dispose();
});

test('Versioned WeakMap metrics cache hits on unchanged geometry and invalidates on position.version bump', () => {
  resetMetricsCacheStats();
  const geo = createExtrudeGeometry(
    [{ x: -5, y: -5 }, { x: 5, y: -5 }, { x: 5, y: 5 }, { x: -5, y: 5 }],
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );
  const mesh = new THREE.Mesh(geo);

  const m1 = computeSceneSolidMetrics([mesh]);
  assert.equal(getMetricsCacheStats().misses, 1);
  assert.equal(getMetricsCacheStats().hits, 0);
  assert.ok(Math.abs(m1.volumeCm3 - 1.0) < 0.05, `Expected 1.0 cm³, got ${m1.volumeCm3}`);

  // Move mesh without changing geometry -> must be a cache HIT!
  mesh.position.set(25, 0, 0);
  const m2 = computeSceneSolidMetrics([mesh]);
  assert.equal(getMetricsCacheStats().misses, 1);
  assert.equal(getMetricsCacheStats().hits, 1);
  assert.ok(Math.abs(m2.volumeCm3 - 1.0) < 0.05);

  // Scale mesh via transform matrix -> still cache HIT, volume scales by det(matrix) = 8x!
  mesh.scale.set(2, 2, 2);
  const m3 = computeSceneSolidMetrics([mesh]);
  assert.equal(getMetricsCacheStats().hits, 2);
  assert.ok(Math.abs(m3.volumeCm3 - 8.0) < 0.1, `Expected 8.0 cm³ after 2x scale, got ${m3.volumeCm3}`);

  // In-place geometry mutation (bumps position.version) -> must INVALIDATE cache (miss)!
  mesh.scale.set(1, 1, 1);
  geo.scale(2, 1, 1); // 2x volume in-place
  const m4 = computeSceneSolidMetrics([mesh]);
  assert.equal(getMetricsCacheStats().misses, 2, 'In-place geometry.scale() must invalidate WeakMap cache');
  assert.ok(Math.abs(m4.volumeCm3 - 2.0) < 0.1, `Expected 2.0 cm³ after in-place 2x X scale, got ${m4.volumeCm3}`);

  geo.dispose();
});

test('Binary IndexedDB snapshot round-trip, dirty-flag tracking, and immediate flush work cleanly', async () => {
  const mem = new Map();
  const store = createAutosaveStore({
    async get(k) { return mem.get(k); },
    async set(k, v) { mem.set(k, v); },
    async delete(k) { mem.delete(k); },
  });

  const state = new AppState();
  const geo = createExtrudeGeometry(
    [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }],
    XZ_PLANE,
    { height: 5, bevel: 0 }
  );
  state.solids.set('b1', {
    id: 'b1', name: 'Plate', visible: true, kind: 'solid', meta: {},
    position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    geometry: geo,
  });
  state.pushHistory();
  assert.equal(state.needsAutosave(), true);

  let saveCount = 0;
  const mgr = new AutosaveManager({
    store,
    delayMs: 5000, // long debounce to prove immediate flush works
    onSaved: () => {
      saveCount++;
      state.markAutosaved();
    },
  });

  mgr.schedule(() => state.exportBinarySnapshot());
  // Simulate immediate flush on visibilitychange('hidden') / pagehide
  const ts = await mgr.flush();
  assert.ok(typeof ts === 'number' && ts > 0);
  assert.equal(saveCount, 1);
  assert.equal(state.needsAutosave(), false);

  // Second flush with no pending changes must be a no-op
  const ts2 = await mgr.flush();
  assert.equal(ts2, null);
  assert.equal(saveCount, 1);

  const loaded = await mgr.load();
  assert.ok(loaded.solids[0].geometry.position instanceof Float32Array);
  const clean = sanitizeSnapshot(loaded);
  assert.equal(clean.valid, true);
  assert.equal(clean.solids.length, 1);
  assert.equal(analyzeManifold(clean.solids[0].geometry).openEdges, 0);

  clean.solids[0].geometry.dispose();
  geo.dispose();
  mgr.dispose();
});

test('computeZoomToFitPose frames a bounding box along current camera angle and falls back on empty box', () => {
  const box = new THREE.Box3(new THREE.Vector3(-40, 0, -20), new THREE.Vector3(60, 30, 20));
  const curPos = new THREE.Vector3(100, 100, 100);
  const curTarget = new THREE.Vector3(0, 0, 0);
  const pose = computeZoomToFitPose(box, curPos, curTarget, 42, 1.45);

  assert.ok(Math.abs(pose.target.x - 10) < 1e-4, `Expected center x=10, got ${pose.target.x}`);
  assert.ok(Math.abs(pose.target.y - 15) < 1e-4);
  assert.ok(pose.distance > 120 && pose.distance < 350, `Expected framing distance, got ${pose.distance}`);

  const emptyPose = computeZoomToFitPose(new THREE.Box3(), curPos, curTarget);
  assert.equal(emptyPose.face, 'ISO');
});

test('Tablet Multi-Select applySelectionClick adds/removes solids cleanly without Shift key', () => {
  let sel = applySelectionClick([], 's1', { multiSelect: false });
  assert.deepEqual(sel, ['s1']);
  sel = applySelectionClick(sel, 's2', { multiSelect: false });
  assert.deepEqual(sel, ['s2']);

  // Multi-Select ON: tapping adds s1, tapping s2 again removes s2
  sel = applySelectionClick(sel, 's1', { multiSelect: true });
  assert.deepEqual(sel, ['s2', 's1']);
  sel = applySelectionClick(sel, 's2', { multiSelect: true });
  assert.deepEqual(sel, ['s1']);
});

test('Multi-solid sequential Union (Merge Visible) produces one watertight printable body', () => {
  const b1 = createExtrudeGeometry(
    [{ x: -20, y: -5 }, { x: 0, y: -5 }, { x: 0, y: 5 }, { x: -20, y: 5 }],
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );
  const b2 = createExtrudeGeometry(
    [{ x: -2, y: -5 }, { x: 18, y: -5 }, { x: 18, y: 5 }, { x: -2, y: 5 }],
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );
  const b3 = createExtrudeGeometry(
    [{ x: 16, y: -5 }, { x: 30, y: -5 }, { x: 30, y: 5 }, { x: 16, y: 5 }],
    XZ_PLANE,
    { height: 10, bevel: 0 }
  );

  const idMat = new THREE.Matrix4();
  const m12 = performBoolean(b1, idMat, b2, idMat, 'union');
  const m123 = performBoolean(m12, idMat, b3, idMat, 'union');
  const analysis = analyzeManifold(m123);
  assert.equal(analysis.openEdges, 0, 'Merged 3-part body must have 0 open edges');
  assert.equal(analysis.nonManifoldEdges, 0, 'Merged 3-part body must have 0 non-manifold edges');
  assert.ok(analysis.volumeCm3 > 4.5 && analysis.volumeCm3 < 5.5, `Expected ~5.0 cm³, got ${analysis.volumeCm3}`);

  b1.dispose(); b2.dispose(); b3.dispose(); m12.dispose(); m123.dispose();
});

test('ViewCube Adjacent 90° Navigation maps FRONT/RIGHT/TOP arrows accurately', () => {
  assert.deepEqual(getAdjacentViewCubeFace('FRONT', 'up'), { face: 'TOP', planeMode: 'XZ' });
  assert.deepEqual(getAdjacentViewCubeFace('FRONT', 'down'), { face: 'BOTTOM', planeMode: 'XZ' });
  assert.deepEqual(getAdjacentViewCubeFace('FRONT', 'right'), { face: 'RIGHT', planeMode: 'YZ' });
  assert.deepEqual(getAdjacentViewCubeFace('FRONT', 'left'), { face: 'LEFT', planeMode: 'YZ' });
  assert.deepEqual(getAdjacentViewCubeFace('RIGHT', 'right'), { face: 'BACK', planeMode: 'XY' });
  assert.deepEqual(getAdjacentViewCubeFace('RIGHT', 'left'), { face: 'FRONT', planeMode: 'XY' });
  assert.deepEqual(getAdjacentViewCubeFace('TOP', 'down'), { face: 'FRONT', planeMode: 'XY' });
  assert.deepEqual(getAdjacentViewCubeFace('TOP', 'up'), { face: 'BACK', planeMode: 'XY' });
});

test('Linked Mirror Transform & Geometry Sync keeps X-pair symmetric and watertight', () => {
  const solids = new Map();
  const baseGeo = createExtrudeGeometry(
    [{ x: 10, y: -10 }, { x: 30, y: -10 }, { x: 30, y: 10 }, { x: 10, y: 10 }],
    XZ_PLANE,
    { height: 12, bevel: 0 }
  );
  const mirrorGeo = createMirroredGeometry(baseGeo, { x: true, y: false, z: false });
  const a = {
    id: 'm1', name: 'Left Arm', kind: 'solid', visible: true, meta: { mirrorPairId: 'mpair_1' },
    position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(0, 0, 0), scale: new THREE.Vector3(1, 1, 1),
    geometry: baseGeo,
  };
  const b = {
    id: 'm2', name: 'Right Arm', kind: 'solid', visible: true, meta: { mirrorPairId: 'mpair_1' },
    position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(0, 0, 0), scale: new THREE.Vector3(1, 1, 1),
    geometry: mirrorGeo,
  };
  solids.set(a.id, a);
  solids.set(b.id, b);

  // Move & Rotate
  const partner = findLinkedMirrorPartner(solids, a);
  assert.equal(partner?.id, 'm2');
  a.position.set(10, 5, 0);
  a.rotation.set(0.2, 0.4, 0.6);
  mirrorTransformAcrossX(a, partner);
  assert.equal(partner.position.x, -10);
  assert.equal(partner.position.y, 5);
  assert.equal(partner.position.z, 0);
  assert.ok(Math.abs(partner.rotation.x - 0.2) < 1e-6);
  assert.ok(Math.abs(partner.rotation.y - (-0.4)) < 1e-6);
  assert.ok(Math.abs(partner.rotation.z - (-0.6)) < 1e-6);

  // Hollow geometry sync
  const shelled = createShellGeometry(a.geometry, { wallThicknessMm: 2.0, openFace: 'top' });
  a.geometry.dispose();
  a.geometry = shelled;
  syncMirrorGeometryAcrossX(a, partner);

  const checkA = analyzeManifold(a.geometry);
  const checkB = analyzeManifold(partner.geometry);
  assert.equal(checkA.openEdges, 0);
  assert.equal(checkB.openEdges, 0);
  assert.equal(checkA.nonManifoldEdges, 0);
  assert.equal(checkB.nonManifoldEdges, 0);

  a.geometry.dispose();
  partner.geometry.dispose();
});

test('Mirror Off Independence leaves former partner untouched when Mirror X is disabled', () => {
  const state = new AppState();
  state.mirror.x = false;
  const g1 = createExtrudeGeometry(
    [{ x: 10, y: -5 }, { x: 20, y: -5 }, { x: 20, y: 5 }, { x: 10, y: 5 }],
    XZ_PLANE,
    { height: 8, bevel: 0 }
  );
  const g2 = createMirroredGeometry(g1, { x: true, y: false, z: false });
  const a = { id: 'p1', name: 'A', visible: true, kind: 'solid', meta: { mirrorPairId: 'mpair_9' }, position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), geometry: g1 };
  const b = { id: 'p2', name: 'B', visible: true, kind: 'solid', meta: { mirrorPairId: 'mpair_9' }, position: new THREE.Vector3(0, 0, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), geometry: g2 };
  state.solids.set(a.id, a);
  state.solids.set(b.id, b);

  // Simulate Mirror OFF gating
  const activePartner = state.mirror.x ? findLinkedMirrorPartner(state.solids, a) : null;
  assert.equal(activePartner, null);
  a.position.set(25, 0, 0);
  assert.equal(b.position.x, 0);
  g1.dispose();
  g2.dispose();
});

test('WebGL Tier Fallback & Error Capture surfaces real webglcontextcreationerror statusMessage', () => {
  const listeners = new Map();
  const mockCanvas = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const res = captureWebGLCreationError(mockCanvas, () => {
    const cb = listeners.get('webglcontextcreationerror');
    if (cb) cb({ statusMessage: 'Could not create WebGL context: GPU process crashed' });
    throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
  });
  assert.equal(res.ok, false);
  assert.equal(res.statusMessage, 'Could not create WebGL context: GPU process crashed');
  assert.equal(listeners.size, 0, 'Event listener must be cleaned up');
});

test('[GEO-01] Empty CSG subtraction returns non-disposed empty geo flagged isWatertight:false', () => {
  const small = new THREE.BoxGeometry(5, 5, 5);
  const big = new THREE.BoxGeometry(40, 40, 40);
  const res = performBoolean(small, null, big, null, 'subtract');
  const check = analyzeManifold(res);
  assert.equal(check.triangleCount, 0);
  assert.equal(check.isWatertight, false, 'Empty CSG must be rejected by !check.isWatertight guards');
  res.dispose();
  small.dispose();
  big.dispose();
});

test('[IO-01] Malformed 84-byte binary STL OOM bomb and truncated STL are rejected safely before STLLoader', () => {
  const bomb = new ArrayBuffer(84);
  new DataView(bomb).setUint32(80, 50_000_000, true); // 50M faces declared in 84 bytes!
  assert.throws(() => validateSTLBuffer(bomb), /limit|Corrupted/i);
  assert.throws(() => parseSTLBuffer(bomb), /limit|Corrupted/i);

  const truncated = new ArrayBuffer(12);
  assert.throws(() => validateSTLBuffer(truncated), /truncated|corrupted/i);

  const empty = new ArrayBuffer(0);
  assert.throws(() => validateSTLBuffer(empty), /empty/i);
});

test('[DATA-01] sanitizeSnapshot deep-clones meta and params so post-Undo edits never mutate history', () => {
  const state = new AppState();
  const geo = createExtrudeGeometry(
    [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }],
    XZ_PLANE,
    { height: 6, bevel: 0 }
  );
  state.solids.set('s1', {
    id: 's1', name: 'Block', visible: true, kind: 'extrude',
    meta: { sourceType: 'autoSolid', height: 6, mirrorPairId: 'mpair_1' },
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    geometry: geo,
  });
  state.sketches.set('sk1', {
    id: 'sk1', name: 'Circle 1', visible: true, type: 'circle', closed: true,
    mode: 'clean', snapStrength: 1, confidence: 1,
    params: { cx: 0, cy: 0, radius: 15 },
    plane: { ...XZ_PLANE, label: 'XZ' },
    rawPoints: [{ x: 15, y: 0 }, { x: 0, y: 15 }, { x: -15, y: 0 }],
    cleanPoints: [{ x: 15, y: 0 }, { x: 0, y: 15 }, { x: -15, y: 0 }],
    points: [{ x: 15, y: 0 }, { x: 0, y: 15 }, { x: -15, y: 0 }],
  });
  state.pushHistory();

  const histSnap = state.history[0];
  const restored = sanitizeSnapshot(histSnap);
  restored.solids[0].meta.height = 99;
  restored.sketches[0].params.radius = 77;

  assert.equal(histSnap.solids[0].meta.height, 6, 'History solid meta must remain immutable');
  assert.equal(histSnap.sketches[0].params.radius, 15, 'History sketch params must remain immutable');

  restored.solids[0].geometry.dispose();
  geo.dispose();
});

test('[DATA-03] Autosave clear() cancels pending payload and async save never drops concurrent edits', async () => {
  const mem = new Map();
  let releaseSlowSave = null;
  let slowMode = false;
  const store = createAutosaveStore({
    async get(k) { return mem.get(k); },
    async set(k, v) {
      if (slowMode) {
        await new Promise((r) => { releaseSlowSave = r; });
      }
      mem.set(k, v);
    },
    async delete(k) { mem.delete(k); },
  });

  // Case 1: schedule -> clear() -> flush() must NOT resurrect deleted scene!
  const mgr = new AutosaveManager({ store, delayMs: 5000 });
  mgr.schedule(() => ({ sketches: [], solids: [{ id: 'deleted' }] }));
  await mgr.clear();
  const resAfterClear = await mgr.flush();
  assert.equal(resAfterClear, null);
  assert.equal(await mgr.load(), null, 'Deleted scene must never be resurrected on tab hide flush');

  // Case 2: concurrent edit v2 during async save of v1 must keep needsAutosave() === true
  const state = new AppState();
  state.markDirty(); // dirtyVersion = 1
  slowMode = true;
  const mgr2 = new AutosaveManager({
    store,
    delayMs: 5000,
    onSaved: (_ts, savedVersion) => state.markAutosaved(savedVersion),
  });
  mgr2.schedule(() => ({ v: 1 }), () => state.dirtyVersion);
  const pSave1 = mgr2.flush();
  await Promise.resolve(); // allow queued store.save() microtask to start
  state.markDirty(); // dirtyVersion = 2 while v1 is still saving!
  releaseSlowSave();
  await pSave1;
  assert.equal(state.lastAutosavedVersion, 1);
  assert.equal(state.needsAutosave(), true, 'Concurrent edit v2 must NOT be marked as saved when v1 completes');

  mgr.dispose();
  mgr2.dispose();
});

test('[INP-01/02/03] InputRouter cancelStroke restores OrbitControls, ignores non-canvas targets, and respects TransformControls', () => {
  const listeners = new Map();
  const mockCanvas = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
  const prevWin = globalThis.window;
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const cam = new THREE.PerspectiveCamera(42, 800 / 600, 0.5, 5000);
    cam.position.set(0, 100, 100);
    cam.lookAt(0, 0, 0);
    const controls = { enabled: true, target: new THREE.Vector3() };
    const workplane = {
      mode: 'XZ',
      surfaceLock: null,
      getActivePlane: () => ({ ...XZ_PLANE, label: 'XZ' }),
      getThreePlane: () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
      projectPointTo2D: (pt) => ({ x: pt.x, y: -pt.z }),
      clearSurfaceLock() {},
    };
    let transformDragging = false;
    let strokeCancelled = false;
    const state = new AppState();
    const router = new InputRouter(mockCanvas, cam, controls, workplane, {
      getState: () => state,
      getSolidMeshes: () => [],
      isTransformDragging: () => transformDragging,
      onStrokeCancel: () => { strokeCancelled = true; },
    });

    // Mid-stroke cancelStroke() must restore controls.enabled = true
    router.drawing = true;
    router.activeDrawPointerId = 7;
    controls.enabled = false;
    router.cancelStroke();
    assert.equal(controls.enabled, true, 'cancelStroke must restore OrbitControls.enabled');
    assert.equal(router.drawing, false);
    assert.equal(strokeCancelled, true);

    // Non-canvas event.target must be ignored in capture phase
    router.onPointerDown({ target: { tagName: 'BUTTON' }, clientX: 400, clientY: 300, pointerId: 2, pointerType: 'pen', button: 0 });
    assert.equal(router.drawing, false);

    // TransformControls dragging must not be intercepted by InputRouter
    transformDragging = true;
    controls.enabled = false;
    router.onPointerDown({ target: mockCanvas, clientX: 400, clientY: 300, pointerId: 3, pointerType: 'pen', button: 0 });
    assert.equal(router.drawing, false);
    assert.equal(controls.enabled, false, 'Must not disturb TransformControls lock');

    router.dispose();
  } finally {
    globalThis.window = prevWin;
  }
});
