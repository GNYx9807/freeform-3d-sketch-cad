import * as THREE from 'three';

const BED_DOWN = new THREE.Vector3(0, -1, 0);

/**
 * Computes the quaternion that rotates `faceNormalWorld` so it points straight down (0, -1, 0)
 * onto the Y=0 build plate. Handles the 180-degree antiparallel case deterministically.
 */
export function computeLayFlatQuaternion(faceNormalWorld) {
  const q = new THREE.Quaternion();
  if (
    !faceNormalWorld ||
    !Number.isFinite(faceNormalWorld.x) ||
    !Number.isFinite(faceNormalWorld.y) ||
    !Number.isFinite(faceNormalWorld.z) ||
    faceNormalWorld.lengthSq() < 1e-10
  ) {
    return q;
  }
  const n = faceNormalWorld.clone().normalize();
  const dot = n.dot(BED_DOWN);

  if (dot > 1 - 1e-6) {
    return q; // Identity — already flat on bed
  }
  if (dot < -1 + 1e-6) {
    // 180 deg flip around X axis
    q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    return q;
  }
  q.setFromUnitVectors(n, BED_DOWN);
  return q;
}

/**
 * Computes the world-space axis-aligned bounding box of a solid record.
 */
export function computeSolidWorldBBox(solid) {
  const mat = new THREE.Matrix4().compose(
    solid.position,
    new THREE.Quaternion().setFromEuler(solid.rotation),
    solid.scale
  );
  solid.geometry.computeBoundingBox();
  const bb = solid.geometry.boundingBox.clone();
  bb.applyMatrix4(mat);
  return bb;
}

/**
 * Rotates `solid` so the clicked face normal faces straight down onto Y=0,
 * keeping its bounding-box center aligned horizontally and dropping min.y to 0.
 */
export function applyLayFlatToSolid(solid, faceNormalWorld) {
  const qCurrent = new THREE.Quaternion().setFromEuler(solid.rotation);
  const qLay = computeLayFlatQuaternion(faceNormalWorld);

  const beforeBB = computeSolidWorldBBox(solid);
  const beforeCenter = new THREE.Vector3();
  beforeBB.getCenter(beforeCenter);

  const qNext = qLay.clone().multiply(qCurrent).normalize();
  solid.rotation.setFromQuaternion(qNext);

  const afterBB = computeSolidWorldBBox(solid);
  const afterCenter = new THREE.Vector3();
  afterBB.getCenter(afterCenter);

  // Preserve X/Z center and sit strictly on Y = 0
  solid.position.x += beforeCenter.x - afterCenter.x;
  solid.position.z += beforeCenter.z - afterCenter.z;
  solid.position.y -= afterBB.min.y;

  const angleRad = 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(qLay.w))));
  return {
    minY: 0,
    angleDeg: (angleRad * 180) / Math.PI,
  };
}

/**
 * Shifts a solid vertically so its lowest world vertex rests at Y = 0.
 */
export function dropSolidToBed(solid) {
  const bb = computeSolidWorldBBox(solid);
  solid.position.y -= bb.min.y;
  return bb.min.y;
}

/**
 * Aligns 2 or more solids along the requested world axis ('x' | 'y' | 'z')
 * to their average bounding-box center.
 */
export function alignSolids(solids, axis = 'x') {
  if (!solids || solids.length < 2) return;
  if (!['x', 'y', 'z'].includes(axis)) return;

  const centers = solids.map((s) => {
    const bb = computeSolidWorldBBox(s);
    const c = new THREE.Vector3();
    bb.getCenter(c);
    return c;
  });

  const avg = centers.reduce((acc, c) => acc + c[axis], 0) / centers.length;
  solids.forEach((s, i) => {
    s.position[axis] += avg - centers[i][axis];
  });
}
