import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { autoCleanSketch, generatePointsFromParams } from '../src/sketch/autoClean.js';
import { analyzeManifold } from '../src/geometry/manifold.js';
import { createExtrudeGeometry } from '../src/geometry/extrude.js';
import { createTubeGeometry } from '../src/geometry/tube.js';
import { createLoftGeometry } from '../src/geometry/loft.js';
import { performBoolean } from '../src/geometry/boolean.js';
import { createMirroredGeometry } from '../src/geometry/mirror.js';
import { buildBinarySTL } from '../src/geometry/export.js';
import { createShellGeometry } from '../src/geometry/shell.js';
import { applyLayFlatToSolid, computeLayFlatQuaternion, computeSolidWorldBBox } from '../src/geometry/layFlat.js';
import { build3MF, readZipEntries } from '../src/geometry/export3mf.js';
import { validateDesignPayload } from '../src/ai/designSchema.js';
import { reconstructDesign } from '../src/ai/reconstructor.js';
import { createMcpHandler, MCP_TOOLS } from '../mcp/server.js';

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
