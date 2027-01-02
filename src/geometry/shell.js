import * as THREE from 'three';
import { ensureOutwardNormals, ensureUVAttribute, mergeAndWeld } from './manifold.js';
import { performBoolean } from './boolean.js';

/**
 * Converts a solid BufferGeometry into a watertight hollow shell with the given
 * wall thickness (mm). Optionally opens one axis-aligned face ('top', 'bottom',
 * 'right', 'left', 'front', 'back') or keeps a fully closed cavity ('none').
 */
export function createShellGeometry(geometry, options = {}) {
  const wallThicknessMm = Number(options.wallThicknessMm ?? 2.5);
  const openFace = options.openFace ?? 'top';

  if (!Number.isFinite(wallThicknessMm) || wallThicknessMm < 0.2) {
    throw new Error('Wall thickness must be at least 0.2 mm.');
  }

  const outer = mergeAndWeld(geometry, 1e-4);
  ensureOutwardNormals(outer);
  outer.computeBoundingBox();

  const bb = outer.boundingBox;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bb.getSize(size);
  bb.getCenter(center);

  const minDim = Math.min(size.x, size.y, size.z);
  if (wallThicknessMm >= minDim * 0.45) {
    outer.dispose();
    throw new Error(`Wall thickness (${wallThicknessMm} mm) is too thick for this solid (max ~${(minDim * 0.44).toFixed(1)} mm).`);
  }

  const t = wallThicknessMm;
  const over = 4.0; // Extend cavity cleanly past the opened face for crisp CSG cut

  let sx = (size.x - 2 * t) / size.x;
  let sy = (size.y - 2 * t) / size.y;
  let sz = (size.z - 2 * t) / size.z;

  const shift = new THREE.Vector3(0, 0, 0);

  if (openFace === 'top') {
    const innerH = size.y - t + over;
    sy = innerH / size.y;
    shift.y = (t + over) * 0.5;
  } else if (openFace === 'bottom') {
    const innerH = size.y - t + over;
    sy = innerH / size.y;
    shift.y = -(t + over) * 0.5;
  } else if (openFace === 'right') {
    const innerW = size.x - t + over;
    sx = innerW / size.x;
    shift.x = (t + over) * 0.5;
  } else if (openFace === 'left') {
    const innerW = size.x - t + over;
    sx = innerW / size.x;
    shift.x = -(t + over) * 0.5;
  } else if (openFace === 'front') {
    const innerD = size.z - t + over;
    sz = innerD / size.z;
    shift.z = (t + over) * 0.5;
  } else if (openFace === 'back') {
    const innerD = size.z - t + over;
    sz = innerD / size.z;
    shift.z = -(t + over) * 0.5;
  }

  const inner = outer.clone();
  const mat = new THREE.Matrix4()
    .makeTranslation(center.x + shift.x, center.y + shift.y, center.z + shift.z)
    .multiply(new THREE.Matrix4().makeScale(sx, sy, sz))
    .multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));

  inner.applyMatrix4(mat);
  ensureUVAttribute(inner);
  ensureOutwardNormals(inner);

  try {
    return performBoolean(outer, null, inner, null, 'subtract');
  } finally {
    outer.dispose();
    inner.dispose();
  }
}
