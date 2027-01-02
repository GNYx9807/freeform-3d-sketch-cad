import * as THREE from 'three';
import { performBoolean } from './boolean.js';
import { combineGeometriesSimple } from './mirror.js';
import { ensureOutwardNormals } from './manifold.js';

function bboxesOverlap(geoA, geoB) {
  geoA.computeBoundingBox();
  geoB.computeBoundingBox();
  return geoA.boundingBox.intersectsBox(geoB.boundingBox);
}

function mergeArrayCopies(copies) {
  if (copies.length === 0) return null;
  if (copies.length === 1) return copies[0];

  let anyOverlap = false;
  for (let i = 0; i < copies.length && !anyOverlap; i++) {
    for (let j = i + 1; j < copies.length; j++) {
      if (bboxesOverlap(copies[i], copies[j])) {
        anyOverlap = true;
        break;
      }
    }
  }

  if (!anyOverlap) {
    const combined = combineGeometriesSimple(copies);
    copies.forEach((g) => g.dispose());
    return combined;
  }

  let acc = copies[0];
  for (let i = 1; i < copies.length; i++) {
    const next = performBoolean(acc, null, copies[i], null, 'union');
    acc.dispose();
    copies[i].dispose();
    acc = next;
  }
  ensureOutwardNormals(acc);
  return acc;
}

/**
 * Generates a linear array of `count` copies translated along `axis` ('x'|'y'|'z')
 * by `spacingMm`. Returns either `{ merged, count }` or `{ geometries, count }`.
 */
export function createLinearArray(geometry, options = {}) {
  const axis = ['x', 'y', 'z'].includes(options.axis) ? options.axis : 'x';
  const rawCount = Number(options.count ?? 3);
  const count = Math.max(2, Math.min(32, Math.round(Number.isFinite(rawCount) ? rawCount : 3)));
  const rawSpacing = Number(options.spacingMm ?? 20);
  const spacingMm = Number.isFinite(rawSpacing) ? rawSpacing : 20;
  const merge = Boolean(options.merge);

  const copies = [];
  for (let i = 0; i < count; i++) {
    const g = geometry.clone();
    const offset = i * spacingMm;
    if (axis === 'x') g.translate(offset, 0, 0);
    else if (axis === 'y') g.translate(0, offset, 0);
    else g.translate(0, 0, offset);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    copies.push(g);
  }

  if (merge) {
    return { merged: mergeArrayCopies(copies), count };
  }
  return { geometries: copies, count };
}

/**
 * Generates a circular array of `count` copies placed around `axis` ('x'|'y'|'z')
 * at `radiusMm` across `totalAngleDeg` (default 360°).
 */
export function createCircularArray(geometry, options = {}) {
  const axis = ['x', 'y', 'z'].includes(options.axis) ? options.axis : 'y';
  const rawCount = Number(options.count ?? 6);
  const count = Math.max(2, Math.min(36, Math.round(Number.isFinite(rawCount) ? rawCount : 6)));
  const rawRadius = Number(options.radiusMm ?? 30);
  const radiusMm = Number.isFinite(rawRadius) ? rawRadius : 30;
  const rawAngle = Number(options.totalAngleDeg ?? 360);
  const totalAngleDeg = Number.isFinite(rawAngle) ? rawAngle : 360;
  const merge = Boolean(options.merge);

  const isFullCircle = Math.abs(Math.abs(totalAngleDeg) - 360) < 0.01;
  const stepRad = isFullCircle
    ? ((totalAngleDeg * Math.PI) / 180) / count
    : ((totalAngleDeg * Math.PI) / 180) / Math.max(1, count - 1);

  const axisVec = axis === 'x'
    ? new THREE.Vector3(1, 0, 0)
    : axis === 'z'
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);

  const radialVec = axis === 'x'
    ? new THREE.Vector3(0, 0, radiusMm)
    : new THREE.Vector3(radiusMm, 0, 0);

  const copies = [];
  for (let i = 0; i < count; i++) {
    const angle = i * stepRad;
    const g = geometry.clone();
    const rotMat = new THREE.Matrix4().makeRotationAxis(axisVec, angle);
    const pos = radialVec.clone().applyMatrix4(rotMat);
    const trMat = new THREE.Matrix4().makeTranslation(pos.x, pos.y, pos.z).multiply(rotMat);
    g.applyMatrix4(trMat);
    ensureOutwardNormals(g);
    copies.push(g);
  }

  if (merge) {
    return { merged: mergeArrayCopies(copies), count };
  }
  return { geometries: copies, count };
}
