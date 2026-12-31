import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION } from 'three-bvh-csg';
import { ensureOutwardNormals, ensureUVAttribute, mergeAndWeld, resolveTJunctions } from './manifold.js';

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
  const op = operation === 'subtract' ? SUBTRACTION : ADDITION;

  const prepA = prepareBrushGeometry(geoA, matrixA);
  const prepB = prepareBrushGeometry(geoB, matrixB);

  const brushA = new Brush(prepA);
  brushA.updateMatrixWorld(true);

  const brushB = new Brush(prepB);
  brushB.updateMatrixWorld(true);

  const result = sharedEvaluator.evaluate(brushA, brushB, op);
  const welded = mergeAndWeld(result.geometry, 1e-4, { skipAreaFilter: true });
  const stitched = resolveTJunctions(welded, 2e-3, 8);
  const finalGeo = mergeAndWeld(stitched, 1e-4, { skipAreaFilter: true });
  ensureOutwardNormals(finalGeo);

  prepA.dispose();
  prepB.dispose();
  result.geometry.dispose();
  welded.dispose();
  stitched.dispose();

  return finalGeo;
}
