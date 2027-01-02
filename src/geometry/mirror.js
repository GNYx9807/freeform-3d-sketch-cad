import * as THREE from 'three';
import { ensureOutwardNormals, ensureUVAttribute, mergeAndWeld } from './manifold.js';

/**
 * Returns a mirrored copy of a geometry across the specified world axes (X=0, Y=0, Z=0).
 * Automatically flips triangle winding when an odd number of axes are mirrored.
 */
export function createMirroredGeometry(geometry, axes = { x: false, y: false, z: false }) {
  const sx = axes.x ? -1 : 1;
  const sy = axes.y ? -1 : 1;
  const sz = axes.z ? -1 : 1;

  const geo = geometry.clone();
  const mat = new THREE.Matrix4().makeScale(sx, sy, sz);
  geo.applyMatrix4(mat);

  const flips = (axes.x ? 1 : 0) + (axes.y ? 1 : 0) + (axes.z ? 1 : 0);
  if (flips % 2 === 1) {
    const idx = geo.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i += 3) {
        const tmp = idx.getX(i + 1);
        idx.setX(i + 1, idx.getX(i + 2));
        idx.setX(i + 2, tmp);
      }
      idx.needsUpdate = true;
    } else {
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 3) {
        const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, bx, by, bz);
      }
      pos.needsUpdate = true;
    }
  }

  ensureUVAttribute(geo);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Returns the list of non-identity mirror flag combinations for active axes.
 */
export function getActiveMirrorCombos(mirror) {
  const xs = mirror.x ? [false, true] : [false];
  const ys = mirror.y ? [false, true] : [false];
  const zs = mirror.z ? [false, true] : [false];
  const combos = [];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        if (!x && !y && !z) continue;
        combos.push({ x, y, z });
      }
    }
  }
  return combos;
}

/**
 * Merges multiple BufferGeometries into one indexed BufferGeometry without CSG.
 */
export function combineGeometriesSimple(geometries) {
  const positions = [];
  const indices = [];
  let offset = 0;

  for (const geo of geometries) {
    const pos = geo.getAttribute('position');
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    }
    const idx = geo.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        indices.push(idx.getX(i) + offset);
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices.push(i + offset);
      }
    }
    offset += pos.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(indices);
  const welded = mergeAndWeld(out, 1e-4);
  out.dispose();
  ensureOutwardNormals(welded);
  return welded;
}

/**
 * Mirrors a solid's world transform across the X=0 plane onto its linked partner.
 */
export function mirrorTransformAcrossX(sourceSolid, targetSolid) {
  if (!sourceSolid || !targetSolid) return;
  targetSolid.position.set(-sourceSolid.position.x, sourceSolid.position.y, sourceSolid.position.z);
  targetSolid.rotation.set(sourceSolid.rotation.x, -sourceSolid.rotation.y, -sourceSolid.rotation.z);
  targetSolid.scale.set(sourceSolid.scale.x, sourceSolid.scale.y, sourceSolid.scale.z);
}

/**
 * Finds the linked mirror partner sharing the same `mirrorPairId` in `solidsMap`.
 */
export function findLinkedMirrorPartner(solidsMap, solid) {
  if (!solidsMap || !solid) return null;
  const pairId = solid.meta?.mirrorPairId || solid.mirrorPairId;
  if (!pairId) return null;
  for (const candidate of solidsMap.values()) {
    if (candidate.id === solid.id) continue;
    const candPair = candidate.meta?.mirrorPairId || candidate.mirrorPairId;
    if (candPair === pairId) return candidate;
  }
  return null;
}

/**
 * Replaces `targetSolid.geometry` with an X=0 mirrored copy of `sourceSolid.geometry`
 * (disposing the previous geometry) and mirrors its transform symmetrically.
 */
export function syncMirrorGeometryAcrossX(sourceSolid, targetSolid) {
  if (!sourceSolid?.geometry || !targetSolid) return null;
  const mirroredGeo = createMirroredGeometry(sourceSolid.geometry, { x: true, y: false, z: false });
  targetSolid.geometry?.dispose?.();
  targetSolid.geometry = mirroredGeo;
  mirrorTransformAcrossX(sourceSolid, targetSolid);
  return mirroredGeo;
}
