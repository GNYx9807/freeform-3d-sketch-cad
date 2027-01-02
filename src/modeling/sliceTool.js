import * as THREE from 'three';
import { createExtrudeGeometry } from '../geometry/extrude.js';
import { performBoolean } from '../geometry/boolean.js';
import { analyzeManifold } from '../geometry/manifold.js';

function deduplicate2D(pts, minDist = 0.5) {
  const out = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) >= minDist) {
      out.push({ x: p.x, y: p.y });
    }
  }
  return out;
}

/**
 * Builds a watertight half-space prism extruded along `viewPlane.normal` from a 2D straight or curved slice line.
 */
export function buildSliceHalfSpacePrism(points2D, viewPlane, options = {}) {
  const cleaned = deduplicate2D(points2D, 0.5);
  if (cleaned.length < 2) {
    throw new Error('Slice line requires at least 2 distinct points.');
  }

  const side = options.side ?? 1;
  const span = Math.max(200, options.spanMm ?? 600);

  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  let dx = last.x - first.x;
  let dy = last.y - first.y;
  const chordLen = Math.hypot(dx, dy);
  if (chordLen < 1e-3) {
    throw new Error('Slice line is too short.');
  }
  dx /= chordLen;
  dy /= chordLen;

  const px = -dy * side;
  const py = dx * side;

  const extStart = { x: first.x - dx * span, y: first.y - dy * span };
  const extEnd = { x: last.x + dx * span, y: last.y + dy * span };
  const farEnd = { x: extEnd.x + px * span, y: extEnd.y + py * span };
  const farStart = { x: extStart.x + px * span, y: extStart.y + py * span };

  const poly2D = [extStart, ...cleaned, extEnd, farEnd, farStart];

  const normal = viewPlane.normal.clone().normalize();
  const offsetPlane = {
    origin: viewPlane.origin.clone().addScaledVector(normal, -span),
    uAxis: viewPlane.uAxis.clone().normalize(),
    vAxis: viewPlane.vAxis.clone().normalize(),
    normal,
  };

  return createExtrudeGeometry(poly2D, offsetPlane, { height: span * 2, bevel: 0 });
}

/**
 * Slices a watertight 3D solid along a 2D straight or curved line drawn on `viewPlane`
 * (typically camera-facing from any orbit angle). Returns both watertight halves (`partA`, `partB`).
 */
export function sliceSolidWithCurve(solidGeometry, solidMatrix, points2D, viewPlane, options = {}) {
  const tempBox = new THREE.Box3();
  const tempGeo = solidGeometry.clone();
  if (solidMatrix) tempGeo.applyMatrix4(solidMatrix);
  tempGeo.computeBoundingBox();
  tempBox.copy(tempGeo.boundingBox);
  tempGeo.dispose();

  const size = new THREE.Vector3();
  tempBox.getSize(size);
  const diag = Math.max(size.x, size.y, size.z, 40);
  const spanMm = options.spanMm ?? Math.max(400, diag * 4);

  const prismGeo = buildSliceHalfSpacePrism(points2D, viewPlane, { side: 1, spanMm });
  let partA = null;
  let partB = null;
  try {
    partA = performBoolean(solidGeometry, solidMatrix, prismGeo, null, 'subtract');
    partB = performBoolean(solidGeometry, solidMatrix, prismGeo, null, 'intersect');
  } catch (err) {
    partA?.dispose();
    partB?.dispose();
    throw err;
  } finally {
    prismGeo.dispose();
  }

  const analysisA = analyzeManifold(partA);
  const analysisB = analyzeManifold(partB);

  if (
    analysisA.triangleCount === 0 ||
    analysisB.triangleCount === 0 ||
    analysisA.volumeCm3 < 1e-4 ||
    analysisB.volumeCm3 < 1e-4
  ) {
    partA?.dispose();
    partB?.dispose();
    return { sliced: false, reason: 'Slice line did not split the solid.' };
  }

  // Watertight guard: revert cleanly if either half has open or non-manifold edges
  if (
    analysisA.openEdges > 0 ||
    analysisA.nonManifoldEdges > 0 ||
    analysisB.openEdges > 0 ||
    analysisB.nonManifoldEdges > 0
  ) {
    partA.dispose();
    partB.dispose();
    return {
      sliced: false,
      reverted: true,
      reason: 'Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.',
    };
  }

  return {
    sliced: true,
    partA,
    partB,
    analysisA,
    analysisB,
    smaller: analysisA.volumeCm3 <= analysisB.volumeCm3 ? 'A' : 'B',
  };
}
