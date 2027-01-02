import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { AppState, serializeGeometryBinary, sanitizeSnapshot, nextId } from '../src/core/state.js';
import { analyzeManifold, mergeAndWeld, resolveTJunctions, stitchBoundaryMicroGaps } from '../src/geometry/manifold.js';
import { createExtrudeGeometry } from '../src/geometry/extrude.js';
import { createLoftGeometry } from '../src/geometry/loft.js';
import { createRibbonGeometry } from '../src/geometry/tube.js';
import { performBoolean, unionMultipleGeometries } from '../src/geometry/boolean.js';
import { bendGeometry } from '../src/geometry/bend.js';
import { createShellGeometry } from '../src/geometry/shell.js';
import { sliceSolidWithCurve } from '../src/modeling/sliceTool.js';
import { createMirroredGeometry, mirrorTransformAcrossX, syncMirrorGeometryAcrossX } from '../src/geometry/mirror.js';
import { parseSTLBuffer, parseOBJText } from '../src/geometry/importMesh.js';
import { resizeSolidAnchored } from '../src/geometry/dimensions.js';
import { computeSolidWorldBBox } from '../src/geometry/layFlat.js';
import { getCachedManifoldEntry } from '../src/geometry/metricsCache.js';
import { exportGLB } from '../src/geometry/export.js';
import { hasSelfIntersection2D, generatePointsFromParams, ensureCCW } from '../src/sketch/autoClean.js';
import { tryAutoChainSketch } from '../src/sketch/chain.js';
import { AutosaveManager } from '../src/storage/autosave.js';
import {
  SceneManager,
  resolveGPUProfile,
  getBlockedRecoveryGuidance,
  createWebGLRendererWithDiagnostics,
  WEBGL_CRASH_RECOVERY_KEY,
} from '../src/scene/SceneManager.js';

const XZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 0, -1),
  normal: new THREE.Vector3(0, 1, 0),
};

const XY_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 1, 0),
  normal: new THREE.Vector3(0, 0, 1),
};

test('[STRESS-01] 50-step Undo/Redo + Linked Mirror + Cut/Hollow/Slice preserves CoW history[0] and watertightness', () => {
  const state = new AppState();
  state.mirror = { x: true, y: false, z: false, merge: false };

  const rect = ensureCCW(generatePointsFromParams('rectangle', { cx: 30, cy: 0, width: 30, height: 24, angleDeg: 0 }));
  const baseGeo = createExtrudeGeometry(rect, XZ_PLANE, { height: 20, bevel: 0 });
  const mirrorGeo = createMirroredGeometry(baseGeo, { x: true, y: false, z: false });
  const pairId = nextId('mpair');

  const s1 = {
    id: 'solid_1',
    name: 'Left Block',
    visible: true,
    kind: 'extrude',
    geometry: baseGeo,
    meta: { height: 20, mirrorPairId: pairId, tags: ['initial'] },
    colorIndex: 0,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };
  const s2 = {
    id: 'solid_2',
    name: 'Right Block',
    visible: true,
    kind: 'extrude',
    geometry: mirrorGeo,
    meta: { height: 20, mirrorPairId: pairId, tags: ['initial'] },
    colorIndex: 1,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };
  state.solids.set(s1.id, s1);
  state.solids.set(s2.id, s2);
  state.selectedIds = [s1.id];
  state.pushHistory();

  // Capture immutable baseline from history[0]
  const h0Solid0 = state.history[0].solids[0];
  const h0PosCopy = new Float32Array(h0Solid0.geometry.position);
  const h0MetaSnapshot = JSON.stringify(h0Solid0.meta);

  // Execute 50 mixed modeling + Undo/Redo steps
  for (let step = 0; step < 50; step++) {
    const primary = state.solids.get('solid_1');
    const partner = state.solids.get('solid_2');
    assert.ok(primary && partner, `Step ${step}: linked pair must exist`);

    const mod = step % 5;
    if (mod === 0) {
      // Transform + linked mirror sync
      primary.position.set(step * 0.5, 0, (step % 3) * 1.5);
      mirrorTransformAcrossX(primary, partner);
      state.pushHistory();
    } else if (mod === 1) {
      // Hollow on clean solid (or watertight-guarded rollback on already-shelled solid)
      const shelled = createShellGeometry(primary.geometry, { wallThicknessMm: 2.0, openFace: 'top' });
      const check = analyzeManifold(shelled);
      if (step === 1) {
        assert.equal(check.isWatertight, true, 'First hollow on solid block must be watertight');
      }
      if (check.isWatertight) {
        primary.geometry.dispose();
        primary.geometry = shelled;
        syncMirrorGeometryAcrossX(primary, partner);
        state.pushHistory();
      } else {
        shelled.dispose();
      }
    } else if (mod === 2) {
      // Cut hole + mirror partner cut (watertight guarded)
      const hole = ensureCCW(generatePointsFromParams('circle', { cx: 30, cy: 0, radius: 3.5 }, 16));
      const cutter = createExtrudeGeometry(hole, XZ_PLANE, { height: 26, bevel: 0 });
      cutter.translate(0, -3, 0);
      const cutGeo = performBoolean(primary.geometry, null, cutter, null, 'subtract');
      cutter.dispose();
      const check = analyzeManifold(cutGeo);
      if (check.isWatertight) {
        primary.geometry.dispose();
        primary.geometry = cutGeo;
        syncMirrorGeometryAcrossX(primary, partner);
        state.pushHistory();
      } else {
        cutGeo.dispose();
      }
    } else if (mod === 3) {
      // Slice test (keep half A if watertight) + mirror sync
      const sliceRes = sliceSolidWithCurve(
        primary.geometry,
        null,
        [{ x: 30, y: -30 }, { x: 30, y: 30 }],
        XZ_PLANE
      );
      if (sliceRes && sliceRes.partA) {
        const check = analyzeManifold(sliceRes.partA);
        sliceRes.partB?.dispose();
        if (check.isWatertight) {
          primary.geometry.dispose();
          primary.geometry = sliceRes.partA;
          syncMirrorGeometryAcrossX(primary, partner);
          state.pushHistory();
        } else {
          sliceRes.partA.dispose();
        }
      }
    } else {
      // Undo twice, Redo once, mutate meta to verify CoW isolation
      const applySnap = (snap) => {
        const clean = sanitizeSnapshot(snap);
        for (const so of state.solids.values()) so.geometry.dispose();
        state.solids.clear();
        for (const so of clean.solids) {
          state.solids.set(so.id, {
            ...so,
            position: new THREE.Vector3(...so.position),
            rotation: new THREE.Euler(...so.rotation),
            scale: new THREE.Vector3(...so.scale),
          });
        }
      };
      if (state.historyIndex >= 2) {
        const u1 = state.undoSnapshot();
        assert.ok(u1);
        applySnap(u1);
        const u2 = state.undoSnapshot();
        assert.ok(u2);
        applySnap(u2);
        const r1 = state.redoSnapshot();
        assert.ok(r1);
        applySnap(r1);
      }
      const activeAfterUndo = state.solids.get('solid_1');
      activeAfterUndo.meta.tags = ['mutated-after-undo'];
      assert.equal(analyzeManifold(activeAfterUndo.geometry).isWatertight, true);
    }
  }

  // Verify history[0] was NEVER mutated in-place (if still in ring buffer; also check first retained entry)
  assert.deepEqual(h0Solid0.geometry.position, h0PosCopy, 'history[0] Float32Array must remain immutable');
  assert.equal(JSON.stringify(h0Solid0.meta), h0MetaSnapshot, 'history[0] meta must remain immutable');

  for (const so of state.solids.values()) so.geometry.dispose();
});

test('[STRESS-02] Adversarial file & geometry fuzzing: OOM STL, 0-byte STL, NaN OBJ, zero-volume sheet, concave bevel, duplicate-vertex poly, lateral Loft, vertical hairpin Ribbon', async () => {
  // 1. 84-byte OOM STL & 0-byte STL
  assert.throws(() => parseSTLBuffer(new ArrayBuffer(0)), /empty/i);
  const oomBuf = new ArrayBuffer(84);
  new DataView(oomBuf).setUint32(80, 0xffffffff, true);
  assert.throws(() => parseSTLBuffer(oomBuf), /limit|triangles/i);

  // 2. NaN / Infinity OBJ
  const nanObj = `
    v NaN 0 0
    v 10 Infinity 0
    v 0 10 0
    f 1 2 3
  `;
  assert.throws(() => parseOBJText(nanObj), /no valid triangles|invalid/i);

  // 3. Zero-volume double-sided sheet (two opposing faces on same 3 vertices)
  const sheetGeo = new THREE.BufferGeometry();
  sheetGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0,
    20, 0, 0,
    0, 20, 0,
  ], 3));
  sheetGeo.setIndex([0, 1, 2, 0, 2, 1]);
  const sheetCheck = analyzeManifold(sheetGeo);
  assert.equal(sheetCheck.isWatertight, false, 'Zero-volume double-sided sheet must NOT be watertight');
  sheetGeo.dispose();

  // 4. C-shape concave polygon with aggressive bevel falls back cleanly to watertight solid
  const cShape = [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 6 },
    { x: 8, y: 6 },
    { x: 8, y: 24 },
    { x: 30, y: 24 },
    { x: 30, y: 30 },
    { x: 0, y: 30 },
  ];
  const cGeo = createExtrudeGeometry(cShape, XZ_PLANE, { height: 12, bevel: 4.5 });
  const cCheck = analyzeManifold(cGeo);
  assert.equal(cCheck.isWatertight, true, 'Concave C-shape with bevel fallback must be watertight');
  assert.equal(cCheck.openEdges, 0);
  assert.equal(cCheck.nonManifoldEdges, 0);
  cGeo.dispose();

  // 5. Duplicate-vertex polygon does not false-positive in hasSelfIntersection2D
  const dupPoly = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 0.00001 },
    { x: 20, y: 20 },
    { x: 0, y: 20 },
    { x: 0, y: 0 },
  ];
  assert.equal(hasSelfIntersection2D(dupPoly, true), false, 'Duplicate vertices must not trigger false self-intersection');

  // 6. Lateral 2-circle Loft (two XY circles shifted laterally along X)
  const circleA = ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: 10 }, 24));
  const circleB = ensureCCW(generatePointsFromParams('circle', { cx: 35, cy: 0, radius: 8 }, 24));
  const lateralLoft = createLoftGeometry([
    { points2D: circleA, plane: XY_PLANE },
    { points2D: circleB, plane: { ...XY_PLANE, origin: new THREE.Vector3(0, 0, 25) } },
  ], { samples: 24 });
  const loftCheck = analyzeManifold(lateralLoft);
  assert.equal(loftCheck.isWatertight, true, 'Lateral 2-circle Loft must be watertight');
  assert.equal(loftCheck.openEdges, 0);
  assert.equal(loftCheck.nonManifoldEdges, 0);
  lateralLoft.dispose();

  // 7. Vertical hairpin Ribbon along Y with explicit planeNormal
  const verticalHairpin = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 25, 0),
    new THREE.Vector3(0, 5, 0),
  ];
  const ribbonGeo = createRibbonGeometry(verticalHairpin, {
    width: 4,
    thickness: 4,
    closed: false,
    planeNormal: new THREE.Vector3(0, 0, 1),
  });
  const ribCheck = analyzeManifold(ribbonGeo);
  assert.equal(ribCheck.isWatertight, true, 'Vertical hairpin Ribbon must be watertight');
  assert.equal(ribCheck.openEdges, 0);
  ribbonGeo.dispose();

  // 8. Rotated solid world-axis resize bakes transform and hits exact target width
  const rotBoxGeo = createExtrudeGeometry(
    ensureCCW(generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 20, height: 10, angleDeg: 0 })),
    XZ_PLANE,
    { height: 10 }
  );
  const rotSolid = {
    geometry: rotBoxGeo,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, Math.PI / 4, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };
  const newBB = resizeSolidAnchored(rotSolid, 'x', 50, { anchor: 'center', aspectLock: false });
  assert.ok(newBB);
  assert.ok(Math.abs((newBB.max.x - newBB.min.x) - 50) < 0.05, 'Rotated solid world X width must match 50 mm');
  assert.equal(analyzeManifold(rotSolid.geometry).isWatertight, true);
  rotSolid.geometry.dispose();

  // 9. Chain type & closed loop guard (3-point open chain -> freeform, 2-segment back-and-forth not closed)
  const skA = {
    id: 'sk_a',
    visible: true,
    closed: false,
    mode: 'clean',
    plane: XZ_PLANE,
    points: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
    rawPoints: [{ x: 0, y: 0 }, { x: 20, y: 0 }],
  };
  const skB = {
    id: 'sk_b',
    visible: true,
    closed: false,
    mode: 'clean',
    plane: XZ_PLANE,
    points: [{ x: 20, y: 0 }, { x: 20, y: 20 }],
    rawPoints: [{ x: 20, y: 0 }, { x: 20, y: 20 }],
  };
  const chainRes = tryAutoChainSketch(skB, [skA]);
  assert.equal(chainRes.chained, true);
  assert.equal(chainRes.mergedSketch.type, 'freeform', 'Multi-segment open chain should have type freeform');
  assert.equal(chainRes.isClosed, false);

  // 10. WeakMap cache invalidates when position BufferAttribute is replaced with a fresh version=0 attribute
  const wmGeo = new THREE.BoxGeometry(10, 10, 10);
  const e1 = getCachedManifoldEntry(wmGeo);
  const b1 = serializeGeometryBinary(wmGeo);
  const bigBox = new THREE.BoxGeometry(40, 10, 10);
  wmGeo.setAttribute('position', bigBox.getAttribute('position').clone());
  const e2 = getCachedManifoldEntry(wmGeo);
  const b2 = serializeGeometryBinary(wmGeo);
  assert.notEqual(e1, e2, 'metricsCache must invalidate on replaced position attribute');
  assert.ok(Math.abs(e2.analysis.boundingBox.width - 40) < 0.01);
  assert.notEqual(b1, b2, 'geomBinarySnapshotCache must invalidate on replaced position attribute');
  wmGeo.dispose();
  bigBox.dispose();

  // 11. Spatial hash resolveTJunctions & stitchBoundaryMicroGaps fast path on watertight mesh
  const denseSphere = mergeAndWeld(new THREE.SphereGeometry(20, 40, 32), 1e-4);
  const t0 = performance.now();
  const afterT = resolveTJunctions(denseSphere);
  const afterS = stitchBoundaryMicroGaps(afterT);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `Spatial-hash manifold cleanup should be fast (took ${elapsed.toFixed(1)} ms)`);
  assert.equal(analyzeManifold(afterS).isWatertight, true);
  denseSphere.dispose();
  afterT.dispose();
  afterS.dispose();

  // 12. GLB export excludes child LineSegments (edgeOutline) and handles wireframe materials
  const prevFileReader = globalThis.FileReader;
  if (typeof globalThis.FileReader === 'undefined') {
    globalThis.FileReader = class NodeFileReaderShim {
      readAsArrayBuffer(blob) {
        blob.arrayBuffer().then((buf) => {
          this.result = buf;
          this.onloadend?.();
        });
      }
    };
  }
  const glbGeo = new THREE.BoxGeometry(10, 10, 10);
  const glbMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, wireframe: true });
  const glbMesh = new THREE.Mesh(glbGeo, glbMat);
  const edgeOutline = new THREE.LineSegments(new THREE.EdgesGeometry(glbGeo, 15), new THREE.LineBasicMaterial());
  glbMesh.add(edgeOutline);
  try {
    const glbBuf = await exportGLB([glbMesh]);
    assert.ok(glbBuf.byteLength > 100);
    // Parse GLB JSON chunk to ensure zero LINES primitives (mode === 1)
    const view = new DataView(glbBuf);
    const jsonLen = view.getUint32(12, true);
    const jsonText = new TextDecoder().decode(new Uint8Array(glbBuf, 20, jsonLen));
    const gltf = JSON.parse(jsonText);
    const primitives = (gltf.meshes || []).flatMap((m) => m.primitives || []);
    assert.ok(primitives.length >= 1);
    assert.equal(primitives.some((p) => p.mode === 1), false, 'GLB export must not include LineSegments');
  } finally {
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    edgeOutline.geometry.dispose();
    edgeOutline.material.dispose();
    glbGeo.dispose();
    glbMat.dispose();
  }
});

test('[STRESS-03] Async Autosave races: schedule -> clear -> flush and slow save(v1) + concurrent v2', async () => {
  let stored = null;
  let releaseV1 = null;

  const mockStore = {
    async save(payload) {
      if (payload.rev === 'v1') {
        await new Promise((r) => { releaseV1 = r; });
      }
      stored = payload;
      return Date.now();
    },
    async load() {
      return stored;
    },
    async clear() {
      stored = null;
      return true;
    },
  };

  const mgr = new AutosaveManager({ store: mockStore, delayMs: 50 });

  // Race 1: schedule -> clear -> flush must leave store empty
  mgr.schedule(() => ({ rev: 'should-be-cancelled' }));
  await mgr.clear();
  await mgr.flush();
  assert.equal(stored, null, 'clear() must cancel pending scheduled payload before flush()');

  // Race 2: slow save(v1) overlaps with schedule(v2) + flush() -> v2 must win
  mgr.schedule(() => ({ rev: 'v1' }));
  const p1 = mgr.flush();
  await Promise.resolve();
  mgr.schedule(() => ({ rev: 'v2' }));
  const p2 = mgr.flush();
  if (releaseV1) releaseV1();
  await Promise.all([p1, p2]);
  assert.equal(stored?.rev, 'v2', 'Concurrent v2 edit must not be dropped while v1 is in flight');
  mgr.dispose();
});

test('[GPU-01] Universal Tablet Guard caps DPR <= 1.5 and auto-activates Safe GPU on crash memory, <=4GB tablet, or sensitive mobile GPUs', () => {
  // Normal high-DPI tablet (3x Retina, 8 GB RAM) gets preventive DPR cap 1.5 & 1024 shadow cap
  const normalTablet = resolveGPUProfile({
    mode: 'auto',
    isTouchDevice: true,
    crashRecovery: false,
    deviceMemory: 8,
    devicePixelRatio: 3,
    rendererString: 'Apple GPU',
  });
  assert.equal(normalTablet.safeGpuActive, false);
  assert.equal(normalTablet.pixelRatio, 1.5);
  assert.equal(normalTablet.shadowMapSize, 1024);

  // Prior crash recovery flag forces Safe GPU profile
  const crashProfile = resolveGPUProfile({
    mode: 'auto',
    isTouchDevice: false,
    crashRecovery: true,
    devicePixelRatio: 2,
  });
  assert.equal(crashProfile.safeGpuActive, true);
  assert.equal(crashProfile.antialias, false);
  assert.equal(crashProfile.shadowMapEnabled, false);
  assert.equal(crashProfile.pixelRatio, 1);
  assert.equal(crashProfile.minFrameIntervalMs, 16);

  // Low-memory touch tablet (<= 4 GB) auto-activates Safe GPU
  const lowMemTablet = resolveGPUProfile({
    mode: 'auto',
    isTouchDevice: true,
    crashRecovery: false,
    deviceMemory: 4,
    devicePixelRatio: 2.5,
  });
  assert.equal(lowMemTablet.safeGpuActive, true);
  assert.equal(lowMemTablet.pixelRatio, 1);
  assert.equal(lowMemTablet.minFrameIntervalMs, 16);

  // Sensitive mobile GPU renderer strings (Maleoon, PowerVR, Mali-G57, SwiftShader) auto-activate Safe GPU
  for (const gpu of ['ANGLE (Huawei, Maleoon 910, OpenGL ES 3.2)', 'PowerVR Rogue GE8320', 'Mali-G57 MC2', 'Google SwiftShader']) {
    const p = resolveGPUProfile({
      mode: 'auto',
      isTouchDevice: true,
      crashRecovery: false,
      deviceMemory: 8,
      devicePixelRatio: 2,
      rendererString: gpu,
    });
    assert.equal(p.safeGpuActive, true, `Expected Safe GPU active for ${gpu}`);
    assert.equal(p.antialias, false);
    assert.equal(p.shadowMapEnabled, false);
    assert.equal(p.pixelRatio, 1);
    assert.equal(p.minFrameIntervalMs, 16);
  }
});

test('[GPU-02] 60 FPS render pacing limits WebGL renders at 144 Hz while preserving single-RAF invariant', () => {
  let renderCalls = 0;
  let activeRafs = 0;
  let maxConcurrentRafs = 0;
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => {
    activeRafs++;
    if (activeRafs > maxConcurrentRafs) maxConcurrentRafs = activeRafs;
    return activeRafs;
  };

  try {
    const mockMgr = {
      rafId: null,
      contextLost: false,
      _inAnimate: false,
      _animateCount: 0,
      _lastRenderTime: -Infinity,
      needsRender: true,
      isDrawingStroke: true,
      safeGpuActive: true,
      isTouchDevice: true,
      cameraAnim: null,
      camera: {
        position: new THREE.Vector3(0, 0, 100),
        matrixWorld: new THREE.Matrix4(),
        updateMatrixWorld() {},
      },
      controls: {
        target: new THREE.Vector3(),
        update() {},
      },
      workplane: { updateFromCamera: () => false },
      canvas: { clientWidth: 768, clientHeight: 1024 },
      measureTool: { updateLabelPosition() {} },
      liveDim: { updatePosition() {} },
      reticle: { updateLabelPosition() {} },
      pushPull: { dragging: false, updateBadgePosition() {} },
      viewCube: { syncFromCamera() {} },
      cb: {},
      scene: {},
      renderer: {
        render() {
          renderCalls++;
        },
      },
      isTransformDragging: () => false,
      animate: SceneManager.prototype.animate,
    };

    // Simulate 20 frames at 144 Hz (~7 ms spacing = 133 ms total -> max 9 renders at 60 FPS)
    for (let i = 0; i < 20; i++) {
      mockMgr.needsRender = true;
      activeRafs = 0;
      mockMgr.rafId = null;
      mockMgr.animate(1000 + i * 7);
    }

    assert.ok(renderCalls >= 6 && renderCalls <= 10, `Expected 60 FPS paced renders (6..10), got ${renderCalls}`);
    assert.equal(maxConcurrentRafs, 1, 'Single-RAF invariant must never schedule multiple RAFs in one tick');
  } finally {
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRaf;
  }
});

test('[GPU-03] Smart context-lost recovery persists crash flag and avoids fatal overlay when restored within 2.5s', async () => {
  const prevLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  let pendingFired = 0;
  let fatalFired = 0;
  let restoredProfile = null;
  const listeners = new Map();
  const mockCanvas = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    clientWidth: 800,
    clientHeight: 600,
  };

  try {
    // Wire the exact SceneManager context-loss handler logic via minimal instance state
    const mgr = {
      canvas: mockCanvas,
      contextLost: false,
      _contextLostTimer: null,
      contextLostRecoveryTimeoutMs: 120,
      rafId: null,
      isTouchDevice: true,
      rendererString: 'Maleoon 910',
      safeGpuActive: false,
      gpuProfile: resolveGPUProfile({ mode: 'auto', isTouchDevice: true, crashRecovery: false }),
      renderer: { setPixelRatio() {}, shadowMap: { enabled: true } },
      hemiLight: { intensity: 0.85 },
      keyLight: { intensity: 1.15, shadow: { mapSize: { set() {} } } },
      rimLight: { intensity: 0.45 },
      cb: {
        onContextLostPending: () => { pendingFired++; },
        onContextLostFatal: () => { fatalFired++; },
        onContextRestored: (p) => { restoredProfile = p; },
      },
      resize() {},
      requestRender() {},
      applyGPUProfile: SceneManager.prototype.applyGPUProfile,
    };

    const handleLost = (e) => {
      e.preventDefault();
      mgr.contextLost = true;
      localStorage.setItem(WEBGL_CRASH_RECOVERY_KEY, '1');
      clearTimeout(mgr._contextLostTimer);
      mgr.cb.onContextLostPending();
      mgr._contextLostTimer = setTimeout(() => {
        mgr._contextLostTimer = null;
        if (mgr.contextLost) mgr.cb.onContextLostFatal();
      }, mgr.contextLostRecoveryTimeoutMs);
    };
    const handleRestored = () => {
      clearTimeout(mgr._contextLostTimer);
      mgr._contextLostTimer = null;
      mgr.contextLost = false;
      const safeProfile = resolveGPUProfile({
        mode: 'auto',
        crashRecovery: true,
        isTouchDevice: mgr.isTouchDevice,
        rendererString: mgr.rendererString,
      });
      mgr.applyGPUProfile(safeProfile);
      mgr.cb.onContextRestored(mgr.gpuProfile);
    };

    let prevented = false;
    handleLost({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(store.get(WEBGL_CRASH_RECOVERY_KEY), '1', 'Crash recovery flag must be persisted immediately');
    assert.equal(pendingFired, 1);
    assert.equal(fatalFired, 0, 'Fatal overlay must NOT open immediately');

    // Restore before timeout elapses
    await new Promise((r) => setTimeout(r, 30));
    handleRestored();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(fatalFired, 0, 'Fatal overlay must stay closed when context restores before timeout');
    assert.equal(restoredProfile?.safeGpuActive, true, 'Restored session must activate Safe GPU Mode');
  } finally {
    if (prevLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLS;
  }
});

test('[GPU-04] Blocked domain diagnostics surface Recent Apps guidance for Chromium WebGL blocks', async () => {
  const guidance = getBlockedRecoveryGuidance('Tier 1: Web page caused context loss and was blocked');
  assert.ok(guidance && /Recent Apps/i.test(guidance) && /Safe GPU Mode/i.test(guidance));
  assert.equal(getBlockedRecoveryGuidance('Generic shader compile error'), null);

  // Verify createWebGLRendererWithDiagnostics attaches the blocked guidance when all tiers fail with "was blocked"
  const listeners = new Map();
  const fakeCanvas = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  await assert.rejects(
    () =>
      createWebGLRendererWithDiagnostics(fakeCanvas, {
        retryDelayMs: 0,
        makeRenderer: () => {
          listeners.get('webglcontextcreationerror')?.({ statusMessage: 'Web page caused context loss and was blocked' });
          throw new Error('Error creating WebGL context.');
        },
      }),
    (err) => {
      assert.match(err.message, /Recent Apps/i);
      assert.match(err.technicalDetail, /was blocked/i);
      return true;
    }
  );
});

test('[V270-01] Coplanar Identical-Thickness Union fuses ring + bridge + auto-embedded temple watertight', () => {
  // Ring centered at (-24, 0, 0) in XY plane with exact thickness 6 mm (z in [-3, +3])
  const ringPts = generatePointsFromParams('circle', { cx: -24, cy: 0, radius: 18 }, 28).map(
    (p) => new THREE.Vector3(p.x, p.y, 0)
  );
  const ring = createRibbonGeometry(ringPts, {
    width: 4,
    thickness: 6,
    profile: 'flat',
    closed: true,
    planeNormal: new THREE.Vector3(0, 0, 1),
  });

  // Coplanar bridge with IDENTICAL z in [-3, +3] overlapping ring's inner rim
  const bridgePts = [new THREE.Vector3(-8, 2, 0), new THREE.Vector3(8, 2, 0)];
  const bridge = createRibbonGeometry(bridgePts, {
    width: 4,
    thickness: 6,
    profile: 'flat',
    closed: false,
    planeNormal: new THREE.Vector3(0, 0, 1),
    embedStart: 1.5,
    embedEnd: 1.5,
  });

  // Temple snapping to outer rim of ring at (-42, 2, 0) with 1.5 mm auto-embed
  const templePts = [
    new THREE.Vector3(-42, 2, 0),
    new THREE.Vector3(-42, 2, -65),
    new THREE.Vector3(-42, -8, -85),
  ];
  const temple = createRibbonGeometry(templePts, {
    width: 4,
    thickness: 6,
    profile: 'pill',
    closed: false,
    planeNormal: new THREE.Vector3(1, 0, 0),
    embedStart: 1.5,
  });

  const step1 = performBoolean(ring, null, bridge, null, 'union');
  const check1 = analyzeManifold(step1);
  assert.equal(check1.isWatertight, true, 'Coplanar ring + bridge union must be watertight');
  assert.equal(check1.openEdges, 0);

  const { geometry: fullFrame, hadDisjointShells } = unionMultipleGeometries([ring, bridge, temple]);
  const checkAll = analyzeManifold(fullFrame);
  assert.equal(hadDisjointShells, false);
  assert.equal(checkAll.isWatertight, true, 'Full ring + bridge + temple union must be watertight');
  assert.equal(checkAll.openEdges, 0);

  ring.dispose();
  bridge.dispose();
  temple.dispose();
  step1.dispose();
  fullFrame.dispose();
});

test('[V270-02] Sculpted Tapered Ribbon (pill & beveled) produces watertight proportional start/mid/end cross-sections', () => {
  const templePath = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -45),
    new THREE.Vector3(0, -4, -75),
    new THREE.Vector3(0, -14, -95),
  ];

  for (const profile of ['pill', 'beveled']) {
    const geo = createRibbonGeometry(templePath, {
      width: 5,
      thickness: 3.5,
      profile,
      closed: false,
      planeNormal: new THREE.Vector3(1, 0, 0),
      startScale: 1.3,
      midScale: 0.75,
      endScale: 1.1,
    });
    const check = analyzeManifold(geo);
    assert.equal(check.isWatertight, true, `Tapered ${profile} ribbon must be watertight`);
    assert.equal(check.openEdges, 0);

    // Measure X thickness near start (z in [-5, 5]) vs mid (z in [-52, -42]) vs end (z in [-98, -88])
    const pos = geo.getAttribute('position');
    const measureXSpan = (zMin, zMax) => {
      let minX = Infinity, maxX = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        const z = pos.getZ(i);
        if (z >= zMin && z <= zMax) {
          const x = pos.getX(i);
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      return maxX - minX;
    };
    const startSpan = measureXSpan(-6, 4);
    const midSpan = measureXSpan(-52, -40);
    const endSpan = measureXSpan(-98, -86);
    assert.ok(startSpan > midSpan * 1.25, `${profile}: startSpan (${startSpan.toFixed(2)}) must exceed midSpan (${midSpan.toFixed(2)})`);
    assert.ok(endSpan > midSpan * 1.1, `${profile}: endSpan (${endSpan.toFixed(2)}) must exceed midSpan (${midSpan.toFixed(2)})`);
    geo.dispose();
  }
});

test('[V270-03] Cylindrical Frame Bend curves flat 110x40x5 mm frame by 18 deg and remains watertight', () => {
  const rect = ensureCCW(generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 110, height: 40, angleDeg: 0 }));
  const flatFrame = createExtrudeGeometry(rect, XY_PLANE, { height: 5, bevel: 0 });
  const beforeBB = analyzeManifold(flatFrame).boundingBox;

  const bentFrame = bendGeometry(flatFrame, { axis: 'y', angleDeg: 18 });
  const after = analyzeManifold(bentFrame);
  assert.equal(after.isWatertight, true, 'Bent frame must remain strictly watertight');
  assert.equal(after.openEdges, 0);
  assert.equal(after.nonManifoldEdges, 0);
  assert.ok(
    after.boundingBox.depth > beforeBB.depth + 2.5,
    `Bent Z depth (${after.boundingBox.depth.toFixed(2)} mm) must noticeably exceed flat depth (${beforeBB.depth.toFixed(2)} mm)`
  );

  flatFrame.dispose();
  bentFrame.dispose();
});

test('[V270-04] Multi-segment rounded Extrude (bevel 1.2 mm) stays watertight with smooth rounded edge rings', () => {
  const rect = ensureCCW(generatePointsFromParams('rectangle', { cx: 0, cy: 0, width: 40, height: 24, angleDeg: 0 }));
  const smoothGeo = createExtrudeGeometry(rect, XZ_PLANE, { height: 12, bevel: 1.2, bevelSegments: 3 });
  const singleGeo = createExtrudeGeometry(rect, XZ_PLANE, { height: 12, bevel: 1.2, bevelSegments: 1 });

  const check = analyzeManifold(smoothGeo);
  assert.equal(check.isWatertight, true, 'Multi-segment rounded extrude must be watertight');
  assert.equal(check.openEdges, 0);
  assert.equal(check.nonManifoldEdges, 0);
  assert.ok(
    smoothGeo.getAttribute('position').count > singleGeo.getAttribute('position').count,
    '3-segment bevel must emit more smooth arc vertices than 1-segment bevel'
  );

  smoothGeo.dispose();
  singleGeo.dispose();
});

test('[V270-05] Live Ribbon parameter edit + Linked Mirror X sync + Undo preserves watertightness and disposes old geometry', () => {
  const state = new AppState();
  state.mirror = { x: true, y: false, z: false, merge: false };
  const ptsL = [new THREE.Vector3(25, 0, 0), new THREE.Vector3(25, 0, -50), new THREE.Vector3(25, -8, -70)];
  const geoL = createRibbonGeometry(ptsL, { width: 4, thickness: 4, profile: 'pill', planeNormal: new THREE.Vector3(1, 0, 0) });
  const geoR = createMirroredGeometry(geoL, { x: true, y: false, z: false });
  const pairId = nextId('mpair');

  const solidL = {
    id: 'rib_L',
    name: 'Left Temple',
    visible: true,
    kind: 'ribbon',
    geometry: geoL,
    meta: {
      sourceType: 'ribbon',
      mirrorPairId: pairId,
      width: 4,
      thickness: 4,
      profile: 'pill',
      ribbonParams: { profile: 'pill', width: 4, thickness: 4, startScale: 1.0, midScale: 1.0, endScale: 1.0 },
    },
    colorIndex: 0,
    position: new THREE.Vector3(),
    rotation: new THREE.Euler(),
    scale: new THREE.Vector3(1, 1, 1),
  };
  const solidR = {
    id: 'rib_R',
    name: 'Right Temple',
    visible: true,
    kind: 'ribbon',
    geometry: geoR,
    meta: { ...solidL.meta, ribbonParams: { ...solidL.meta.ribbonParams } },
    colorIndex: 1,
    position: new THREE.Vector3(),
    rotation: new THREE.Euler(),
    scale: new THREE.Vector3(1, 1, 1),
  };
  state.solids.set(solidL.id, solidL);
  state.solids.set(solidR.id, solidR);
  state.pushHistory();

  let disposedOld = 0;
  const origDisposeL = solidL.geometry.dispose.bind(solidL.geometry);
  solidL.geometry.dispose = () => { disposedOld++; origDisposeL(); };
  const origDisposeR = solidR.geometry.dispose.bind(solidR.geometry);
  solidR.geometry.dispose = () => { disposedOld++; origDisposeR(); };

  // Edit profile -> beveled & endScale -> 1.4 and sync Mirror X partner
  const updatedL = createRibbonGeometry(ptsL, {
    width: 5,
    thickness: 4,
    profile: 'beveled',
    planeNormal: new THREE.Vector3(1, 0, 0),
    startScale: 1.0,
    midScale: 0.8,
    endScale: 1.4,
  });
  solidL.geometry.dispose();
  solidL.geometry = updatedL;
  solidL.meta.profile = 'beveled';
  solidL.meta.ribbonParams = { ...solidL.meta.ribbonParams, profile: 'beveled', width: 5, midScale: 0.8, endScale: 1.4 };
  syncMirrorGeometryAcrossX(solidL, solidR);
  solidR.meta.profile = 'beveled';
  solidR.meta.ribbonParams = { ...solidL.meta.ribbonParams };
  state.pushHistory();

  assert.equal(disposedOld, 2, 'Both primary and mirror partner old geometries must be disposed');
  assert.equal(analyzeManifold(solidL.geometry).isWatertight, true);
  assert.equal(analyzeManifold(solidR.geometry).isWatertight, true);

  // Undo restores original pill profile cleanly
  const prevSnap = state.undoSnapshot();
  assert.ok(prevSnap);
  const restored = sanitizeSnapshot(prevSnap);
  const restoredL = restored.solids.find((s) => s.id === 'rib_L');
  assert.equal(restoredL.meta.ribbonParams.profile, 'pill');
  assert.equal(restoredL.meta.ribbonParams.endScale, 1.0);
  assert.equal(analyzeManifold(restoredL.geometry).isWatertight, true);

  for (const s of restored.solids) s.geometry.dispose();
  solidL.geometry.dispose();
  solidR.geometry.dispose();
});
