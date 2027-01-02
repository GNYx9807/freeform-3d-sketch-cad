import * as THREE from 'three';
import { ensureCCW } from './autoClean.js';
import { plane2DTo3D } from '../geometry/manifold.js';

/**
 * Returns the 3D world-space vertices of any sketch (planar 2D sketch or true 3D polyline).
 */
export function getSketchWorldPoints(sketch) {
  if (!sketch) return [];
  if (sketch.is3DPolyline && Array.isArray(sketch.points3D)) {
    return sketch.points3D.map((p) =>
      p instanceof THREE.Vector3 ? p.clone() : new THREE.Vector3(p.x, p.y, p.z)
    );
  }
  const pts2 = sketch.mode === 'raw' ? sketch.rawPoints : sketch.points;
  if (!pts2 || pts2.length === 0) return [];
  return pts2.map((p) => plane2DTo3D(p, sketch.plane));
}

function dedupe3D(pts, tol = 1e-3) {
  const out = [];
  for (const p of pts) {
    if (out.length === 0 || out[out.length - 1].distanceTo(p) > tol) {
      out.push(p.clone());
    }
  }
  return out;
}

/**
 * Tests whether a set of 3D points lies within `tol` mm of a single plane.
 * If coplanar, returns an orthonormal plane basis `{ origin, uAxis, vAxis, normal }`.
 */
export function checkCoplanar(pts3D, tol = 0.05) {
  if (!pts3D || pts3D.length < 3) {
    return { coplanar: false, plane: null };
  }

  const origin = pts3D[0].clone();
  let uAxis = null;
  for (let i = 1; i < pts3D.length; i++) {
    const d = new THREE.Vector3().subVectors(pts3D[i], origin);
    if (d.length() > tol) {
      uAxis = d.normalize();
      break;
    }
  }
  if (!uAxis) return { coplanar: false, plane: null };

  let normal = null;
  for (let i = 1; i < pts3D.length; i++) {
    const d = new THREE.Vector3().subVectors(pts3D[i], origin);
    const cross = new THREE.Vector3().crossVectors(uAxis, d);
    if (cross.length() > tol) {
      normal = cross.normalize();
      break;
    }
  }

  if (!normal) {
    // Collinear points — still trivially coplanar with an arbitrary perpendicular plane
    const ref = Math.abs(uAxis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    normal = new THREE.Vector3().crossVectors(uAxis, ref).normalize();
  }

  for (const p of pts3D) {
    const dist = Math.abs(new THREE.Vector3().subVectors(p, origin).dot(normal));
    if (dist > tol) {
      return { coplanar: false, plane: null };
    }
  }

  const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
  return {
    coplanar: true,
    plane: {
      origin,
      uAxis,
      vAxis,
      normal,
      label: 'Chained',
    },
  };
}

/**
 * Joins two open 3D polylines when one of their endpoints is within `toleranceMm`.
 * Returns the merged 3D point array or null if endpoints do not meet.
 */
function joinTwoChains(chainA, chainB, tol) {
  const a0 = chainA[0];
  const a1 = chainA[chainA.length - 1];
  const b0 = chainB[0];
  const b1 = chainB[chainB.length - 1];

  if (a1.distanceTo(b0) <= tol) {
    return dedupe3D([...chainA, ...chainB.slice(1)], 1e-3);
  }
  if (a1.distanceTo(b1) <= tol) {
    return dedupe3D([...chainA, ...chainB.slice().reverse().slice(1)], 1e-3);
  }
  if (a0.distanceTo(b1) <= tol) {
    return dedupe3D([...chainB, ...chainA.slice(1)], 1e-3);
  }
  if (a0.distanceTo(b0) <= tol) {
    return dedupe3D([...chainB.slice().reverse(), ...chainA.slice(1)], 1e-3);
  }
  return null;
}

/**
 * Attempts to auto-chain `newSketch` end-to-end with existing visible open sketches.
 * Supports single-end attachment, bridging two open sketches, and loop closure (`closed: true`).
 * Non-coplanar chains become true 3D polylines (`is3DPolyline: true`) for direct Tube/Sweep.
 */
export function tryAutoChainSketch(newSketch, existingSketches, options = {}) {
  const tol = options.toleranceMm ?? 0.5;
  if (!newSketch || newSketch.closed) {
    return { chained: false };
  }

  let chainPts = dedupe3D(getSketchWorldPoints(newSketch), 1e-3);
  if (chainPts.length < 2) {
    return { chained: false };
  }

  const candidates = [];
  const iter = existingSketches instanceof Map ? existingSketches.values() : existingSketches;
  for (const sk of iter) {
    if (!sk || !sk.visible || sk.closed || sk.id === newSketch.id) continue;
    const pts = dedupe3D(getSketchWorldPoints(sk), 1e-3);
    if (pts.length >= 2) {
      candidates.push({ sketch: sk, pts });
    }
  }

  const consumedIds = [];
  let keepGoing = true;
  while (keepGoing) {
    keepGoing = false;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (consumedIds.includes(c.sketch.id)) continue;
      const joined = joinTwoChains(chainPts, c.pts, tol);
      if (joined) {
        chainPts = joined;
        consumedIds.push(c.sketch.id);
        keepGoing = true;
      }
    }
  }

  // Require at least 4 points (3 distinct corners + closing vertex) to form a valid closed loop
  const isClosed = chainPts.length >= 4 && chainPts[0].distanceTo(chainPts[chainPts.length - 1]) <= tol;
  if (consumedIds.length === 0 && !isClosed) {
    return { chained: false };
  }

  if (isClosed) {
    chainPts = chainPts.slice(0, -1);
  }

  const planeCheck = checkCoplanar(chainPts, 0.08);
  const baseId = newSketch.id;

  if (planeCheck.coplanar) {
    const plane = planeCheck.plane;
    let pts2 = chainPts.map((p) => {
      const d = new THREE.Vector3().subVectors(p, plane.origin);
      return { x: d.dot(plane.uAxis), y: d.dot(plane.vAxis) };
    });
    if (isClosed) {
      pts2 = ensureCCW(pts2);
    }
    const mergedSketch = {
      id: baseId,
      name: isClosed ? `Closed Loop (${pts2.length} pts)` : `Chain (${pts2.length} pts)`,
      visible: true,
      type: isClosed || pts2.length > 2 ? 'freeform' : 'line',
      closed: isClosed,
      is3DPolyline: false,
      mode: 'clean',
      snapStrength: 1.0,
      confidence: 1.0,
      params: { closed: isClosed, smoothness: 0 },
      plane,
      rawPoints: pts2.map((p) => ({ x: p.x, y: p.y })),
      cleanPoints: pts2.map((p) => ({ x: p.x, y: p.y })),
      points: pts2.map((p) => ({ x: p.x, y: p.y })),
      tubeDiameter: newSketch.tubeDiameter ?? 10,
      tubeProfile: newSketch.tubeProfile ?? 'circular',
    };
    return { chained: true, mergedSketch, consumedIds, isClosed, is3D: false };
  }

  // Non-coplanar true 3D polyline — preserve exact 3D coordinates for Tube / Sweep
  const serialized3D = chainPts.map((p) => ({
    x: Math.round(p.x * 1000) / 1000,
    y: Math.round(p.y * 1000) / 1000,
    z: Math.round(p.z * 1000) / 1000,
  }));
  const mergedSketch = {
    id: baseId,
    name: isClosed ? `3D Loop (${serialized3D.length} pts)` : `3D Chain (${serialized3D.length} pts)`,
    visible: true,
    type: 'polyline3d',
    closed: isClosed,
    is3DPolyline: true,
    points3D: serialized3D,
    mode: 'clean',
    snapStrength: 1.0,
    confidence: 1.0,
    params: { closed: isClosed, points: serialized3D.length },
    plane: {
      origin: chainPts[0].clone(),
      uAxis: new THREE.Vector3(1, 0, 0),
      vAxis: new THREE.Vector3(0, 0, -1),
      normal: new THREE.Vector3(0, 1, 0),
      label: '3D',
    },
    rawPoints: [],
    cleanPoints: [],
    points: [],
    tubeDiameter: newSketch.tubeDiameter ?? 10,
    tubeProfile: newSketch.tubeProfile ?? 'circular',
  };
  return { chained: true, mergedSketch, consumedIds, isClosed, is3D: true };
}
