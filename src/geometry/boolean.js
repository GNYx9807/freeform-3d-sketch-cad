import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { analyzeManifold, ensureOutwardNormals, ensureUVAttribute, mergeAndWeld, resolveTJunctions, stitchBoundaryMicroGaps } from './manifold.js';
import { combineGeometriesSimple } from './mirror.js';
import { createExtrudeGeometry } from './extrude.js';

const sharedEvaluator = new Evaluator();
sharedEvaluator.useGroups = false;
sharedEvaluator.attributes = ['position', 'normal', 'uv'];

const COPLANAR_PERTURBATIONS = [
  { tx: 0.002, ty: 0.0017, tz: -0.0019, scale: 1.0002, rx: 0, ry: 0, rz: 0 },
  { tx: -0.004, ty: 0.0035, tz: 0.0031, scale: 0.9997, rx: 0.00037, ry: -0.00041, rz: 0.00029 },
  { tx: 0.006, ty: -0.0053, tz: 0.0047, scale: 1.0005, rx: -0.00053, ry: 0.00047, rz: -0.00061 },
];

function computeWorldBox(geometry, matrix) {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bb = geometry.boundingBox ? geometry.boundingBox.clone() : new THREE.Box3();
  if (matrix) bb.applyMatrix4(matrix);
  return bb;
}

/**
 * Returns true if the world-space bounding boxes of geoA and geoB intersect (with tiny epsilon).
 */
export function boxesOverlapWorld(geoA, matrixA, geoB, matrixB, eps = 1e-3) {
  const bbA = computeWorldBox(geoA, matrixA).expandByScalar(eps);
  const bbB = computeWorldBox(geoB, matrixB).expandByScalar(eps);
  return bbA.intersectsBox(bbB);
}

function prepareBrushGeometry(geometry, matrix, perturbation = null) {
  const geo = geometry.clone();
  if (matrix) {
    geo.applyMatrix4(matrix);
  }
  if (perturbation) {
    geo.computeBoundingBox();
    const center = new THREE.Vector3();
    geo.boundingBox?.getCenter(center);
    geo.translate(-center.x, -center.y, -center.z);
    if (perturbation.rx || perturbation.ry || perturbation.rz) {
      const rotMat = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(perturbation.rx || 0, perturbation.ry || 0, perturbation.rz || 0)
      );
      geo.applyMatrix4(rotMat);
    }
    geo.scale(perturbation.scale, perturbation.scale, perturbation.scale);
    geo.translate(
      center.x + perturbation.tx,
      center.y + perturbation.ty,
      center.z + perturbation.tz
    );
  }
  let nonIdx = geo;
  if (geo.index) {
    nonIdx = geo.toNonIndexed();
    geo.dispose();
  }
  ensureUVAttribute(nonIdx);
  nonIdx.computeVertexNormals();
  return nonIdx;
}

function evaluateBooleanOnce(geoA, matrixA, geoB, matrixB, op, perturbation = null) {
  const prepA = prepareBrushGeometry(geoA, matrixA);
  const prepB = prepareBrushGeometry(geoB, matrixB, perturbation);
  let result = null;
  let welded = null;
  let stitched = null;
  let rewelded = null;
  let finalGeo = null;

  try {
    const brushA = new Brush(prepA);
    brushA.updateMatrixWorld(true);

    const brushB = new Brush(prepB);
    brushB.updateMatrixWorld(true);

    result = sharedEvaluator.evaluate(brushA, brushB, op);
    welded = mergeAndWeld(result.geometry, 1e-4, { skipAreaFilter: true });
    stitched = resolveTJunctions(welded, 5e-4, 8);
    rewelded = mergeAndWeld(stitched, 1e-4, { skipAreaFilter: true });
    finalGeo = stitchBoundaryMicroGaps(rewelded, 1e-3, 3);
    ensureOutwardNormals(finalGeo);
    return finalGeo;
  } finally {
    prepA?.dispose();
    prepB?.dispose();
    result?.geometry?.dispose();
    if (welded && welded !== stitched && welded !== finalGeo) welded.dispose();
    if (stitched && stitched !== rewelded && stitched !== finalGeo) stitched.dispose();
    if (rewelded && rewelded !== finalGeo) rewelded.dispose();
  }
}

/**
 * Performs fast, reliable Boolean Union, Subtract, or Intersect using three-bvh-csg.
 * Automatically handles disjoint Union shells cleanly and retries up to 3 micro-perturbations
 * if coplanar faces cause a non-watertight CSG pass.
 */
export function performBoolean(geoA, matrixA, geoB, matrixB, operation = 'union') {
  const op = operation === 'subtract' ? SUBTRACTION : operation === 'intersect' ? INTERSECTION : ADDITION;

  // Disjoint Union fast path: combine non-overlapping watertight shells without risking CSG artifacts
  if (op === ADDITION && !boxesOverlapWorld(geoA, matrixA, geoB, matrixB)) {
    const aW = geoA.clone();
    const bW = geoB.clone();
    try {
      if (matrixA) aW.applyMatrix4(matrixA);
      if (matrixB) bW.applyMatrix4(matrixB);
      const combined = combineGeometriesSimple([aW, bW]);
      ensureOutwardNormals(combined);
      return combined;
    } finally {
      aW.dispose();
      bW.dispose();
    }
  }

  let bestGeo = null;
  let lastErr = null;
  try {
    bestGeo = evaluateBooleanOnce(geoA, matrixA, geoB, matrixB, op, null);
    if (analyzeManifold(bestGeo).isWatertight) {
      return bestGeo;
    }
  } catch (err) {
    lastErr = err;
  }

  // Coplanar-safe micro-perturbation retries (up to 3 deterministic passes)
  for (const pert of COPLANAR_PERTURBATIONS) {
    let retryGeo = null;
    try {
      retryGeo = evaluateBooleanOnce(geoA, matrixA, geoB, matrixB, op, pert);
      if (analyzeManifold(retryGeo).isWatertight) {
        bestGeo?.dispose();
        return retryGeo;
      }
      // Keep first non-empty fallback if we had none
      if (!bestGeo) {
        bestGeo = retryGeo;
        retryGeo = null;
      }
    } catch (err) {
      lastErr = err;
    } finally {
      retryGeo?.dispose();
    }
  }

  if (bestGeo) return bestGeo;
  if (lastErr) throw lastErr;
  return new THREE.BufferGeometry();
}

/**
 * Smart multi-body union: fuses overlapping pairs first via coplanar-safe CSG,
 * then combines any remaining disjoint watertight shells into a single printable body.
 * Caller owns the returned geometry; input `worldGeos` are NOT mutated or disposed.
 */
export function unionMultipleGeometries(worldGeos) {
  if (!worldGeos || worldGeos.length === 0) {
    throw new Error('No geometries provided for union.');
  }
  if (worldGeos.length === 1) {
    return { geometry: worldGeos[0].clone(), hadDisjointShells: false };
  }

  const pool = worldGeos.map((g) => g.clone());
  const identity = new THREE.Matrix4();

  try {
    // Phase 1: Iteratively fuse any pair whose bounding boxes overlap
    let fusedAny = true;
    while (fusedAny && pool.length > 1) {
      fusedAny = false;
      for (let i = 0; i < pool.length && !fusedAny; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          if (boxesOverlapWorld(pool[i], null, pool[j], null)) {
            const merged = performBoolean(pool[i], identity, pool[j], identity, 'union');
            if (!analyzeManifold(merged).isWatertight) {
              merged.dispose();
              throw new Error('Boolean union produced a non-watertight mesh.');
            }
            pool[i].dispose();
            pool[j].dispose();
            pool[i] = merged;
            pool.splice(j, 1);
            fusedAny = true;
            break;
          }
        }
      }
    }

    if (pool.length === 1) {
      const out = pool[0];
      pool.length = 0;
      return { geometry: out, hadDisjointShells: false };
    }

    // Phase 2: Combine remaining non-overlapping shells cleanly into one watertight body
    const combined = combineGeometriesSimple(pool);
    ensureOutwardNormals(combined);
    return { geometry: combined, hadDisjointShells: true };
  } finally {
    for (const g of pool) g?.dispose();
  }
}

/**
 * Pure, lossless evaluator for live `Separate | Add | Cut` switching on a host solid.
 * Always preserves `hostBaseGeo` untouched and validates watertightness (`openEdges === 0 && nonManifoldEdges === 0`).
 */
export function evaluateLiveBooleanMode({
  hostBaseGeo,
  hostMatrix = null,
  points2D,
  plane,
  height = 6,
  cutDepth = 20,
  mode = 'separate',
}) {
  const normal = plane.normal.clone().normalize();
  const h = Math.max(0.5, Math.abs(height));
  const d = Math.max(0.5, Math.abs(cutDepth));

  if (mode === 'separate') {
    const childGeo = createExtrudeGeometry(points2D, plane, { height: h, bevel: 0 });
    const childCheck = analyzeManifold(childGeo);
    if (!childCheck.isWatertight) {
      childGeo.dispose();
      return {
        ok: false,
        reverted: true,
        reason: 'Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.',
      };
    }
    return {
      ok: true,
      mode: 'separate',
      hostGeo: hostBaseGeo ? hostBaseGeo.clone() : null,
      childGeo,
      analysis: childCheck,
    };
  }

  if (!hostBaseGeo) {
    return { ok: false, reverted: false, reason: 'Draw on an existing solid to cut a hole or recess.' };
  }

  if (mode === 'add') {
    // Embed 0.15 mm into host surface to eliminate coplanar CSG face degeneracy while staying flush
    const embed = 0.15;
    const addPlane = {
      origin: plane.origin.clone().addScaledVector(normal, -embed),
      uAxis: plane.uAxis.clone().normalize(),
      vAxis: plane.vAxis.clone().normalize(),
      normal,
    };
    const addGeo = createExtrudeGeometry(points2D, addPlane, { height: h + embed, bevel: 0 });
    let mergedGeo;
    try {
      mergedGeo = performBoolean(hostBaseGeo, hostMatrix, addGeo, null, 'union');
    } finally {
      addGeo.dispose();
    }
    const check = analyzeManifold(mergedGeo);
    if (!check.isWatertight) {
      mergedGeo.dispose();
      return {
        ok: false,
        reverted: true,
        reason: 'Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.',
      };
    }
    return { ok: true, mode: 'add', mergedGeo, analysis: check };
  }

  if (mode === 'cut') {
    // Start 0.15 mm proud of surface so top cap cleanly clears the host face with zero coplanar artifacts
    const clearance = 0.15;
    const cutPlane = {
      origin: plane.origin.clone().addScaledVector(normal, clearance),
      uAxis: plane.uAxis.clone().normalize(),
      vAxis: plane.vAxis.clone().normalize(),
      normal,
    };
    const cutGeo = createExtrudeGeometry(points2D, cutPlane, { height: -(d + clearance), bevel: 0 });
    let mergedGeo;
    try {
      mergedGeo = performBoolean(hostBaseGeo, hostMatrix, cutGeo, null, 'subtract');
    } finally {
      cutGeo.dispose();
    }
    const check = analyzeManifold(mergedGeo);
    if (!check.isWatertight) {
      mergedGeo.dispose();
      return {
        ok: false,
        reverted: true,
        reason: 'Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.',
      };
    }
    return { ok: true, mode: 'cut', mergedGeo, analysis: check };
  }

  return { ok: false, reverted: false, reason: `Unknown boolean mode: ${mode}` };
}
