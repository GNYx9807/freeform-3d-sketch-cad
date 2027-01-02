import * as THREE from 'three';
import { ensureOutwardNormals, ensureUVAttribute } from './manifold.js';

function cleanPath3D(points3D, closed) {
  const out = [];
  if (!Array.isArray(points3D)) return out;
  for (const p of points3D) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
    const v = p instanceof THREE.Vector3 ? p.clone() : new THREE.Vector3(p.x, p.y, p.z);
    if (out.length === 0 || out[out.length - 1].distanceTo(v) > 1e-3) {
      out.push(v);
    }
  }
  if (closed && out.length > 2 && out[0].distanceTo(out[out.length - 1]) < 1e-3) {
    out.pop();
  }
  return out;
}

function buildBishopFrames(pts, closed) {
  const n = pts.length;
  const tangents = new Array(n);
  const normals = new Array(n);
  const binormals = new Array(n);

  for (let i = 0; i < n; i++) {
    let t;
    if (closed) {
      const prev = pts[(i - 1 + n) % n];
      const next = pts[(i + 1) % n];
      t = new THREE.Vector3().subVectors(next, prev);
    } else if (i === 0) {
      t = new THREE.Vector3().subVectors(pts[1], pts[0]);
    } else if (i === n - 1) {
      t = new THREE.Vector3().subVectors(pts[n - 1], pts[n - 2]);
    } else {
      t = new THREE.Vector3().subVectors(pts[i + 1], pts[i - 1]);
    }
    if (t.lengthSq() < 1e-10) t.set(0, 1, 0);
    tangents[i] = t.normalize();
  }

  // Pick initial normal perpendicular to tangents[0]
  const up = Math.abs(tangents[0].y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  normals[0] = new THREE.Vector3().crossVectors(tangents[0], up).normalize();
  binormals[0] = new THREE.Vector3().crossVectors(tangents[0], normals[0]).normalize();

  // Parallel transport along path
  const q = new THREE.Quaternion();
  for (let i = 1; i < n; i++) {
    q.setFromUnitVectors(tangents[i - 1], tangents[i]);
    normals[i] = normals[i - 1].clone().applyQuaternion(q).normalize();
    // Re-orthogonalize
    normals[i].addScaledVector(tangents[i], -normals[i].dot(tangents[i])).normalize();
    binormals[i] = new THREE.Vector3().crossVectors(tangents[i], normals[i]).normalize();
  }

  // Twist compensation for closed loops so the seam aligns cleanly
  if (closed && n >= 3) {
    q.setFromUnitVectors(tangents[n - 1], tangents[0]);
    const closingNormal = normals[n - 1].clone().applyQuaternion(q).normalize();
    let angle = Math.atan2(
      new THREE.Vector3().crossVectors(closingNormal, normals[0]).dot(tangents[0]),
      Math.max(-1, Math.min(1, closingNormal.dot(normals[0])))
    );
    for (let i = 0; i < n; i++) {
      const twist = (angle * i) / n;
      const rot = new THREE.Quaternion().setFromAxisAngle(tangents[i], twist);
      normals[i].applyQuaternion(rot).normalize();
      binormals[i].crossVectors(tangents[i], normals[i]).normalize();
    }
  }

  return { tangents, normals, binormals };
}

/**
 * Builds a watertight 3D swept tube (circular or square cross-section) along points3D.
 * Open curves receive manifold end caps; closed curves stitch seamlessly into a torus-like loop.
 */
export function createTubeGeometry(points3D, options = {}) {
  const rawDia = Number(options.diameter ?? 10);
  const diameter = Math.max(0.5, Number.isFinite(rawDia) ? rawDia : 10);
  const radius = diameter * 0.5;
  const profile = options.profile === 'square' ? 'square' : 'circular';
  const closed = Boolean(options.closed);
  const rawSegs = Number(options.radialSegments ?? 24);
  const radialSegments = profile === 'square' ? 4 : Math.max(8, Math.round(Number.isFinite(rawSegs) ? rawSegs : 24));

  const path = cleanPath3D(points3D, closed);
  const minPts = closed ? 3 : 2;
  if (path.length < minPts) {
    throw new Error(`Tube requires at least ${minPts} distinct points.`);
  }

  const { normals, binormals } = buildBishopFrames(path, closed);

  // Build 2D cross-section unit ring
  const ringShape = [];
  if (profile === 'square') {
    const r = radius;
    ringShape.push([r, r], [-r, r], [-r, -r], [r, -r]);
  } else {
    for (let s = 0; s < radialSegments; s++) {
      const a = (s / radialSegments) * Math.PI * 2;
      ringShape.push([Math.cos(a) * radius, Math.sin(a) * radius]);
    }
  }

  const positions = [];
  const indices = [];
  const n = path.length;

  for (let i = 0; i < n; i++) {
    const p = path[i];
    const N = normals[i];
    const B = binormals[i];
    for (let s = 0; s < radialSegments; s++) {
      const [u, v] = ringShape[s];
      positions.push(
        p.x + N.x * u + B.x * v,
        p.y + N.y * u + B.y * v,
        p.z + N.z * u + B.z * v
      );
    }
  }

  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const nextI = (i + 1) % n;
    const baseA = i * radialSegments;
    const baseB = nextI * radialSegments;
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      const a0 = baseA + s;
      const a1 = baseA + nextS;
      const b0 = baseB + s;
      const b1 = baseB + nextS;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  // Cap open ends sharing exact ring vertex indices
  if (!closed) {
    const startCenterIdx = positions.length / 3;
    positions.push(path[0].x, path[0].y, path[0].z);
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      indices.push(startCenterIdx, nextS, s);
    }

    const endCenterIdx = positions.length / 3;
    const lastBase = (n - 1) * radialSegments;
    const lastPt = path[n - 1];
    positions.push(lastPt.x, lastPt.y, lastPt.z);
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      indices.push(endCenterIdx, lastBase + s, lastBase + nextS);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  ensureUVAttribute(geo);
  ensureOutwardNormals(geo);
  return geo;
}

function sanitizeHairpinPath(path, closed, minTurnRadius = 1.5) {
  const n = path.length;
  if (n < 3) return path;

  const out = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(path[i]);
      continue;
    }
    const prev = path[(i - 1 + n) % n];
    const curr = path[i];
    const next = path[(i + 1) % n];
    const vPrev = new THREE.Vector3().subVectors(curr, prev);
    const vNext = new THREE.Vector3().subVectors(next, curr);
    const lenPrev = vPrev.length();
    const lenNext = vNext.length();
    if (lenPrev < 1e-4 || lenNext < 1e-4) {
      out.push(curr);
      continue;
    }
    const dPrev = vPrev.clone().divideScalar(lenPrev);
    const dNext = vNext.clone().divideScalar(lenNext);
    const dot = dPrev.dot(dNext);

    // Sharp hairpin reversal (> ~145° turn): bevel corner into two smooth points to prevent ribbon fold/explosion
    if (dot < -0.82) {
      const rPrev = Math.min(minTurnRadius, lenPrev * 0.35);
      const rNext = Math.min(minTurnRadius, lenNext * 0.35);
      out.push(curr.clone().addScaledVector(dPrev, -rPrev));
      // Slight lateral offset perpendicular to reversal direction avoids collinear degeneracy
      const side = new THREE.Vector3(-dPrev.z, 0, dPrev.x);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      side.normalize();
      out.push(curr.clone().addScaledVector(dNext, rNext).addScaledVector(side, Math.min(0.25, rNext * 0.25)));
    } else {
      out.push(curr);
    }
  }
  return out;
}

/**
 * Builds a watertight 3D ribbon / frame strip along points3D with independent width & thickness.
 * Open curves receive manifold end caps; closed curves stitch seamlessly into a closed loop.
 */
export function createRibbonGeometry(points3D, options = {}) {
  const rawW = Number(options.width ?? 4);
  const rawT = Number(options.thickness ?? 4);
  const width = Math.max(0.6, Number.isFinite(rawW) ? rawW : 4);
  const thickness = Math.max(0.6, Number.isFinite(rawT) ? rawT : 4);
  const hw = width * 0.5;
  const ht = thickness * 0.5;
  const profile = options.profile === 'circular' ? 'circular' : 'rectangular';
  const closed = Boolean(options.closed);
  const rawSegs = Number(options.radialSegments ?? 20);
  const radialSegments = profile === 'circular' ? Math.max(8, Math.round(Number.isFinite(rawSegs) ? rawSegs : 20)) : 4;

  const rawPath = cleanPath3D(points3D, closed);
  const minPts = closed ? 3 : 2;
  if (rawPath.length < minPts) {
    throw new Error(`Ribbon requires at least ${minPts} distinct points.`);
  }
  const path = sanitizeHairpinPath(rawPath, closed, Math.max(width, thickness) * 0.45);

  let normals;
  let binormals;
  if (options.planeNormal) {
    const n = path.length;
    const planeN = options.planeNormal instanceof THREE.Vector3
      ? options.planeNormal.clone().normalize()
      : new THREE.Vector3(options.planeNormal.x, options.planeNormal.y, options.planeNormal.z).normalize();

    const bishop = buildBishopFrames(path, closed);
    normals = new Array(n);
    binormals = new Array(n);

    for (let i = 0; i < n; i++) {
      let t;
      if (closed) {
        t = new THREE.Vector3().subVectors(path[(i + 1) % n], path[(i - 1 + n) % n]);
      } else if (i === 0) {
        t = new THREE.Vector3().subVectors(path[1], path[0]);
      } else if (i === n - 1) {
        t = new THREE.Vector3().subVectors(path[n - 1], path[n - 2]);
      } else {
        t = new THREE.Vector3().subVectors(path[i + 1], path[i - 1]);
      }
      if (t.lengthSq() < 1e-10) {
        normals[i] = bishop.normals[i];
        binormals[i] = bishop.binormals[i];
        continue;
      }
      t.normalize();
      const side = new THREE.Vector3().crossVectors(t, planeN);
      if (side.lengthSq() < 1e-6) {
        normals[i] = bishop.normals[i];
        binormals[i] = bishop.binormals[i];
      } else {
        normals[i] = side.normalize();
        // Right-handed frame (T, N, B) matching buildBishopFrames
        binormals[i] = new THREE.Vector3().crossVectors(t, normals[i]).normalize();
      }
    }
  } else {
    const frames = buildBishopFrames(path, closed);
    normals = frames.normals;
    binormals = frames.binormals;
  }

  const ringShape = [];
  if (profile === 'rectangular') {
    ringShape.push([hw, ht], [-hw, ht], [-hw, -ht], [hw, -ht]);
  } else {
    for (let s = 0; s < radialSegments; s++) {
      const a = (s / radialSegments) * Math.PI * 2;
      ringShape.push([Math.cos(a) * hw, Math.sin(a) * ht]);
    }
  }

  const positions = [];
  const indices = [];
  const n = path.length;

  for (let i = 0; i < n; i++) {
    const p = path[i];
    const N = normals[i];
    const B = binormals[i];
    for (let s = 0; s < radialSegments; s++) {
      const [u, v] = ringShape[s];
      positions.push(
        p.x + N.x * u + B.x * v,
        p.y + N.y * u + B.y * v,
        p.z + N.z * u + B.z * v
      );
    }
  }

  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const nextI = (i + 1) % n;
    const baseA = i * radialSegments;
    const baseB = nextI * radialSegments;
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      const a0 = baseA + s;
      const a1 = baseA + nextS;
      const b0 = baseB + s;
      const b1 = baseB + nextS;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  if (!closed) {
    const startCenterIdx = positions.length / 3;
    positions.push(path[0].x, path[0].y, path[0].z);
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      indices.push(startCenterIdx, nextS, s);
    }

    const endCenterIdx = positions.length / 3;
    const lastBase = (n - 1) * radialSegments;
    const lastPt = path[n - 1];
    positions.push(lastPt.x, lastPt.y, lastPt.z);
    for (let s = 0; s < radialSegments; s++) {
      const nextS = (s + 1) % radialSegments;
      indices.push(endCenterIdx, lastBase + s, lastBase + nextS);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  ensureUVAttribute(geo);
  ensureOutwardNormals(geo);
  return geo;
}
