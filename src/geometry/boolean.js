import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { analyzeManifold, ensureOutwardNormals, ensureUVAttribute, mergeAndWeld, resolveTJunctions, stitchBoundaryMicroGaps } from './manifold.js';
import { createExtrudeGeometry } from './extrude.js';

const sharedEvaluator = new Evaluator();
sharedEvaluator.useGroups = false;
sharedEvaluator.attributes = ['position', 'normal', 'uv'];

function prepareBrushGeometry(geometry, matrix) {
  const geo = geometry.clone();
  if (matrix) {
    geo.applyMatrix4(matrix);
  }
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  ensureUVAttribute(nonIdx);
  nonIdx.computeVertexNormals();
  return nonIdx;
}

/**
 * Performs fast, reliable Boolean Union or Subtract using three-bvh-csg.
 * Always returns a welded, T-junction-resolved, outward-facing indexed BufferGeometry.
 */
export function performBoolean(geoA, matrixA, geoB, matrixB, operation = 'union') {
  const op = operation === 'subtract' ? SUBTRACTION : operation === 'intersect' ? INTERSECTION : ADDITION;

  const prepA = prepareBrushGeometry(geoA, matrixA);
  const prepB = prepareBrushGeometry(geoB, matrixB);

  const brushA = new Brush(prepA);
  brushA.updateMatrixWorld(true);

  const brushB = new Brush(prepB);
  brushB.updateMatrixWorld(true);

  const result = sharedEvaluator.evaluate(brushA, brushB, op);
  const welded = mergeAndWeld(result.geometry, 1e-4, { skipAreaFilter: true });
  const stitched = resolveTJunctions(welded, 5e-4, 8);
  const rewelded = mergeAndWeld(stitched, 1e-4, { skipAreaFilter: true });
  const finalGeo = stitchBoundaryMicroGaps(rewelded, 1e-3, 3);
  ensureOutwardNormals(finalGeo);

  prepA.dispose();
  prepB.dispose();
  result.geometry.dispose();
  welded.dispose();
  stitched.dispose();
  rewelded.dispose();

  return finalGeo;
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
    if (childCheck.openEdges > 0 || childCheck.nonManifoldEdges > 0) {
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
    if (check.openEdges > 0 || check.nonManifoldEdges > 0) {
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
    if (check.openEdges > 0 || check.nonManifoldEdges > 0 || check.triangleCount === 0) {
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
