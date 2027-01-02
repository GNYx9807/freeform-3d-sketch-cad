import * as THREE from 'three';
import { ensureCCW } from '../sketch/autoClean.js';
import { ensureOutwardNormals, ensureUVAttribute, normalizePlane } from './manifold.js';

function resampleClosed3D(pts, count) {
  const n = pts.length;
  const cum = [0];
  for (let i = 0; i < n; i++) {
    cum.push(cum[i] + pts[i].distanceTo(pts[(i + 1) % n]));
  }
  const total = cum[n];
  if (total < 1e-6) {
    return Array.from({ length: count }, () => pts[0].clone());
  }

  const out = [];
  const step = total / count;
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const target = i * step;
    while (seg < n - 1 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (target - cum[seg]) / segLen : 0;
    out.push(new THREE.Vector3().lerpVectors(pts[seg], pts[(seg + 1) % n], t));
  }
  return out;
}

function alignRingOrder(refRing, ring) {
  const n = ring.length;
  let bestShift = 0;
  let bestCost = Infinity;

  const evalShift = (candidate) => {
    for (let shift = 0; shift < n; shift++) {
      let cost = 0;
      for (let i = 0; i < n; i++) {
        cost += refRing[i].distanceToSquared(candidate[(i + shift) % n]);
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
      }
    }
  };

  evalShift(ring);
  const chosen = new Array(n);
  for (let i = 0; i < n; i++) {
    chosen[i] = ring[(i + bestShift) % n];
  }
  return chosen;
}

function projectToLocal2D(ring3D, normalHint) {
  const center = new THREE.Vector3();
  for (const p of ring3D) center.add(p);
  center.divideScalar(ring3D.length);

  const n = normalHint.clone().normalize();
  const ref = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();

  return ring3D.map((p) => {
    const d = new THREE.Vector3().subVectors(p, center);
    return new THREE.Vector2(d.dot(u), d.dot(v));
  });
}

function signedArea2D(pts2) {
  let a = 0;
  for (let i = 0; i < pts2.length; i++) {
    const p = pts2[i];
    const q = pts2[(i + 1) % pts2.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function computeRingNewellNormal(ring3D, fallback) {
  const n = new THREE.Vector3();
  const len = ring3D.length;
  for (let i = 0; i < len; i++) {
    const curr = ring3D[i];
    const next = ring3D[(i + 1) % len];
    n.x += (curr.y - next.y) * (curr.z + next.z);
    n.y += (curr.z - next.z) * (curr.x + next.x);
    n.z += (curr.x - next.x) * (curr.y + next.y);
  }
  if (n.lengthSq() < 1e-10) {
    return fallback.clone().normalize();
  }
  return n.normalize();
}

function projectRingForCap(ring3D, planeNormalHint, fallbackDir) {
  let n = planeNormalHint ? planeNormalHint.clone() : computeRingNewellNormal(ring3D, fallbackDir);
  if (n.lengthSq() < 1e-10) n = fallbackDir.clone();
  n.normalize();
  let pts2 = projectToLocal2D(ring3D, n);
  if (Math.abs(signedArea2D(pts2)) < 1e-6) {
    n = computeRingNewellNormal(ring3D, fallbackDir);
    pts2 = projectToLocal2D(ring3D, n);
  }
  if (signedArea2D(pts2) < 0) {
    // Flip projection normal so cap 2D loop is CCW in ring vertex order (0..samples-1)
    pts2 = projectToLocal2D(ring3D, n.clone().negate());
  }
  return pts2;
}

/**
 * Lofts 2 or more closed profiles into a single watertight 3D BufferGeometry.
 * Each profile can be `{ points2D, plane }` or `{ points3D, plane }`.
 */
export function createLoftGeometry(profiles, options = {}) {
  if (!profiles || profiles.length < 2) {
    throw new Error('Loft requires at least 2 closed sketch profiles.');
  }

  const rawSamples = Number(options.samples ?? 48);
  const samples = Math.max(12, Math.round(Number.isFinite(rawSamples) ? rawSamples : 48));

  // Convert all profiles to 3D rings and compute centroids
  const rawEntries = profiles.map((prof) => {
    const pNorm = prof.plane ? normalizePlane(prof.plane) : null;
    let ring3D;
    if (prof.points3D && prof.points3D.length >= 3) {
      ring3D = prof.points3D.map((p) =>
        p instanceof THREE.Vector3 ? p.clone() : new THREE.Vector3(p.x, p.y, p.z)
      );
    } else if (prof.points2D && prof.points2D.length >= 3 && pNorm) {
      const ccw = ensureCCW(prof.points2D);
      ring3D = ccw.map(
        (p2) =>
          new THREE.Vector3(
            pNorm.origin.x + pNorm.uAxis.x * p2.x + pNorm.vAxis.x * p2.y,
            pNorm.origin.y + pNorm.uAxis.y * p2.x + pNorm.vAxis.y * p2.y,
            pNorm.origin.z + pNorm.uAxis.z * p2.x + pNorm.vAxis.z * p2.y
          )
      );
    } else {
      throw new Error('Each loft profile must contain at least 3 points.');
    }

    const resampled = resampleClosed3D(ring3D, samples);
    const centroid = new THREE.Vector3();
    for (const p of resampled) centroid.add(p);
    centroid.divideScalar(samples);

    return { ring: resampled, centroid, plane: pNorm };
  });

  // Sort profiles along dominant loft axis so multi-selection order doesn't twist/invert the loft
  let minC = rawEntries[0].centroid.clone();
  let maxC = rawEntries[0].centroid.clone();
  for (const e of rawEntries) {
    minC.min(e.centroid);
    maxC.max(e.centroid);
  }
  const span = new THREE.Vector3().subVectors(maxC, minC);
  const axis = span.y >= span.x && span.y >= span.z ? 'y' : span.x >= span.z ? 'x' : 'z';
  rawEntries.sort((a, b) => a.centroid[axis] - b.centroid[axis]);

  const loftDir = new THREE.Vector3().subVectors(
    rawEntries[rawEntries.length - 1].centroid,
    rawEntries[0].centroid
  );
  if (loftDir.lengthSq() < 1e-6) {
    throw new Error('Loft profiles must be separated in 3D space.');
  }
  loftDir.normalize();

  // Ensure consistent CCW orientation across all rings using each profile's plane normal
  const refNormal = rawEntries[0].plane?.normal
    ? rawEntries[0].plane.normal.clone().normalize()
    : computeRingNewellNormal(rawEntries[0].ring, loftDir);
  if (refNormal.dot(loftDir) < 0) refNormal.negate();

  const rings = rawEntries.map((entry) => {
    let orientNormal = entry.plane?.normal
      ? entry.plane.normal.clone().normalize()
      : computeRingNewellNormal(entry.ring, loftDir);
    if (Math.abs(orientNormal.dot(loftDir)) > 0.15) {
      if (orientNormal.dot(loftDir) < 0) orientNormal.negate();
    } else if (orientNormal.dot(refNormal) < 0) {
      orientNormal.negate();
    }
    const pts2 = projectToLocal2D(entry.ring, orientNormal);
    if (signedArea2D(pts2) < 0) {
      return entry.ring.slice().reverse();
    }
    return entry.ring;
  });

  // Minimize seam twist between adjacent rings
  for (let i = 1; i < rings.length; i++) {
    rings[i] = alignRingOrder(rings[i - 1], rings[i]);
  }

  const positions = [];
  const indices = [];

  for (let r = 0; r < rings.length; r++) {
    for (let i = 0; i < samples; i++) {
      const p = rings[r][i];
      positions.push(p.x, p.y, p.z);
    }
  }

  // Skin side walls
  for (let r = 0; r < rings.length - 1; r++) {
    const baseA = r * samples;
    const baseB = (r + 1) * samples;
    for (let i = 0; i < samples; i++) {
      const next = (i + 1) % samples;
      indices.push(baseA + i, baseA + next, baseB + next);
      indices.push(baseA + i, baseB + next, baseB + i);
    }
  }

  // Bottom cap (ring 0) projected onto profile 0's own plane normal
  const capBottom2D = projectRingForCap(rings[0], rawEntries[0].plane?.normal, loftDir);
  const bottomTris = THREE.ShapeUtils.triangulateShape(capBottom2D, []);
  for (const [a, b, c] of bottomTris) {
    indices.push(a, c, b);
  }

  // Top cap (last ring) projected onto last profile's own plane normal
  const topBase = (rings.length - 1) * samples;
  const capTop2D = projectRingForCap(rings[rings.length - 1], rawEntries[rawEntries.length - 1].plane?.normal, loftDir);
  const topTris = THREE.ShapeUtils.triangulateShape(capTop2D, []);
  for (const [a, b, c] of topTris) {
    indices.push(topBase + a, topBase + b, topBase + c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  ensureUVAttribute(geo);
  ensureOutwardNormals(geo);
  return geo;
}
