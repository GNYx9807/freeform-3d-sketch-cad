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

function applyEndpointEmbed(path, closed, embedStartMm = 0, embedEndMm = 0) {
  if (closed || path.length < 2) return path;
  const out = path.map((p) => p.clone());
  if (Number.isFinite(embedStartMm) && embedStartMm > 0) {
    const d0 = new THREE.Vector3().subVectors(out[0], out[1]);
    if (d0.lengthSq() > 1e-6) {
      out[0].addScaledVector(d0.normalize(), embedStartMm);
    }
  }
  if (Number.isFinite(embedEndMm) && embedEndMm > 0) {
    const last = out.length - 1;
    const d1 = new THREE.Vector3().subVectors(out[last], out[last - 1]);
    if (d1.lengthSq() > 1e-6) {
      out[last].addScaledVector(d1.normalize(), embedEndMm);
    }
  }
  return out;
}

function normalizeRibbonProfile(raw) {
  if (raw === 'pill') return 'pill';
  if (raw === 'beveled') return 'beveled';
  if (raw === 'round' || raw === 'circular') return 'round';
  if (raw === 'flat' || raw === 'rectangular') return 'flat';
  return 'pill';
}

function buildRibbonCrossSection(profile, hw, ht, radialSegments = 20) {
  if (profile === 'flat') {
    return [[hw, ht], [-hw, ht], [-hw, -ht], [hw, -ht]];
  }
  if (profile === 'round') {
    const ring = [];
    for (let s = 0; s < radialSegments; s++) {
      const a = (s / radialSegments) * Math.PI * 2;
      ring.push([Math.cos(a) * hw, Math.sin(a) * ht]);
    }
    return ring;
  }
  if (profile === 'beveled') {
    const c = Math.min(hw, ht) * 0.3;
    return [
      [hw - c, ht],
      [-hw + c, ht],
      [-hw, ht - c],
      [-hw, -ht + c],
      [-hw + c, -ht],
      [hw - c, -ht],
      [hw, -ht + c],
      [hw, ht - c],
    ];
  }
  // 'pill' — ergonomic rounded stadium/oval cross-section (16 pts, CCW)
  const r = Math.min(hw, ht) * 0.48;
  const cx = Math.max(0, hw - r);
  const cy = Math.max(0, ht - r);
  const arcSteps = 4;
  const corners = [
    { x: cx, y: cy, a0: 0, a1: Math.PI * 0.5 },
    { x: -cx, y: cy, a0: Math.PI * 0.5, a1: Math.PI },
    { x: -cx, y: -cy, a0: Math.PI, a1: Math.PI * 1.5 },
    { x: cx, y: -cy, a0: Math.PI * 1.5, a1: Math.PI * 2 },
  ];
  const ring = [];
  for (const corner of corners) {
    for (let k = 0; k < arcSteps; k++) {
      const a = corner.a0 + ((corner.a1 - corner.a0) * k) / arcSteps;
      const px = corner.x + Math.cos(a) * r;
      const py = corner.y + Math.sin(a) * r;
      if (ring.length === 0 || Math.hypot(px - ring[ring.length - 1][0], py - ring[ring.length - 1][1]) > 1e-4) {
        ring.push([px, py]);
      }
    }
  }
  return ring;
}

function evalTaperScale(t, startScale, midScale, endScale) {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0.5) {
    const u = clamped * 2;
    const s = u * u * (3 - 2 * u);
    return startScale + (midScale - startScale) * s;
  }
  const u = (clamped - 0.5) * 2;
  const s = u * u * (3 - 2 * u);
  return midScale + (endScale - midScale) * s;
}

function maybeSubdivideRibbonPath(path, closed, hasTaper) {
  // Subdivide a 2-point straight segment so 3-point taper interpolates smoothly
  if (!closed && path.length === 2) {
    if (!hasTaper) return path;
    const steps = 8;
    const out = [];
    for (let i = 0; i <= steps; i++) {
      out.push(new THREE.Vector3().lerpVectors(path[0], path[1], i / steps));
    }
    return out;
  }

  // Smooth multi-point curved paths with Catmull-Rom while keeping sharp rectangular frames crisp
  if (path.length >= 3 && path.length <= 44) {
    let hasSharpCorner = false;
    const n = path.length;
    const startIdx = closed ? 0 : 1;
    const endIdx = closed ? n : n - 1;
    for (let i = startIdx; i < endIdx; i++) {
      const prev = path[(i - 1 + n) % n];
      const curr = path[i];
      const next = path[(i + 1) % n];
      const v1 = new THREE.Vector3().subVectors(curr, prev);
      const v2 = new THREE.Vector3().subVectors(next, curr);
      if (v1.lengthSq() > 1e-6 && v2.lengthSq() > 1e-6) {
        const dot = v1.normalize().dot(v2.normalize());
        if (dot < 0.35) {
          hasSharpCorner = true;
          break;
        }
      }
    }
    if (!hasSharpCorner) {
      const curve = new THREE.CatmullRomCurve3(path, closed, 'centripetal', 0.5);
      const targetPts = Math.min(64, Math.max(path.length * 2, 16));
      const sampled = closed ? curve.getPoints(targetPts).slice(0, -1) : curve.getPoints(targetPts);
      const cleaned = cleanPath3D(sampled, closed);
      if (cleaned.length >= (closed ? 3 : 2)) return cleaned;
    }
  }
  return path;
}

/**
 * Builds a watertight 3D sculpted ribbon / frame strip along points3D with independent
 * width, thickness, ergonomic cross-section profile ('pill' | 'beveled' | 'round' | 'flat'),
 * 3-point taper (startScale / midScale / endScale), endpoint auto-embed, and rounded end caps.
 */
export function createRibbonGeometry(points3D, options = {}) {
  const rawW = Number(options.width ?? 4);
  const rawT = Number(options.thickness ?? 4);
  const width = Math.max(0.6, Number.isFinite(rawW) ? rawW : 4);
  const thickness = Math.max(0.6, Number.isFinite(rawT) ? rawT : 4);
  const hw = width * 0.5;
  const ht = thickness * 0.5;
  const profile = normalizeRibbonProfile(options.profile ?? 'flat');
  const closed = Boolean(options.closed);
  const rawSegs = Number(options.radialSegments ?? 20);
  const radialSegCount = Math.max(8, Math.round(Number.isFinite(rawSegs) ? rawSegs : 20));

  const clampScale = (v) => {
    const n = Number(v ?? 1);
    return Number.isFinite(n) ? Math.max(0.3, Math.min(2.0, n)) : 1.0;
  };
  const startScale = clampScale(options.startScale);
  const midScale = clampScale(options.midScale);
  const endScale = clampScale(options.endScale);
  const hasTaper = Math.abs(startScale - 1) > 1e-3 || Math.abs(midScale - 1) > 1e-3 || Math.abs(endScale - 1) > 1e-3;

  const embedStartMm = options.embedStart === true ? 1.5 : Number(options.embedStart || 0);
  const embedEndMm = options.embedEnd === true ? 1.5 : Number(options.embedEnd || 0);

  const rawPath = cleanPath3D(points3D, closed);
  const minPts = closed ? 3 : 2;
  if (rawPath.length < minPts) {
    throw new Error(`Ribbon requires at least ${minPts} distinct points.`);
  }
  const embeddedPath = applyEndpointEmbed(rawPath, closed, embedStartMm, embedEndMm);
  const sanitizedPath = sanitizeHairpinPath(embeddedPath, closed, Math.max(width, thickness) * 0.45);
  const path = maybeSubdivideRibbonPath(sanitizedPath, closed, hasTaper);

  let normals;
  let binormals;
  let tangents;
  if (options.planeNormal) {
    const n = path.length;
    const planeN = options.planeNormal instanceof THREE.Vector3
      ? options.planeNormal.clone().normalize()
      : new THREE.Vector3(options.planeNormal.x, options.planeNormal.y, options.planeNormal.z).normalize();

    const bishop = buildBishopFrames(path, closed);
    tangents = bishop.tangents;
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
      tangents[i] = t;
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
    tangents = frames.tangents;
    normals = frames.normals;
    binormals = frames.binormals;
  }

  const ringShape = buildRibbonCrossSection(profile, hw, ht, radialSegCount);
  const ringCount = ringShape.length;

  // Compute cumulative arc length parameter t in [0, 1] for 3-point taper
  const n = path.length;
  const cumLen = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + path[i].distanceTo(path[i - 1]);
  }
  const totalLen = Math.max(cumLen[n - 1], 1e-6);

  const positions = [];
  const indices = [];

  for (let i = 0; i < n; i++) {
    const p = path[i];
    const N = normals[i];
    const B = binormals[i];
    const tParam = closed ? (i / n) : (cumLen[i] / totalLen);
    const sc = hasTaper ? evalTaperScale(tParam, startScale, midScale, endScale) : 1.0;
    for (let s = 0; s < ringCount; s++) {
      const u = ringShape[s][0] * sc;
      const v = ringShape[s][1] * sc;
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
    const baseA = i * ringCount;
    const baseB = nextI * ringCount;
    for (let s = 0; s < ringCount; s++) {
      const nextS = (s + 1) % ringCount;
      const a0 = baseA + s;
      const a1 = baseA + nextS;
      const b0 = baseB + s;
      const b1 = baseB + nextS;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  // Soft gently-rounded watertight end caps for open paths
  if (!closed) {
    const useRoundedCap = profile === 'pill' || profile === 'round' || profile === 'beveled';
    const avgR = (hw + ht) * 0.5;

    // Start cap (at path[0], facing -tangents[0])
    const t0 = tangents[0];
    const s0 = hasTaper ? startScale : 1.0;
    if (useRoundedCap && avgR > 0.4) {
      const domeRingBase = positions.length / 3;
      const domeStep = Math.min(avgR * s0 * 0.25, 1.2);
      const tipStep = Math.min(avgR * s0 * 0.4, 1.8);
      const N0 = normals[0];
      const B0 = binormals[0];
      for (let s = 0; s < ringCount; s++) {
        const u = ringShape[s][0] * s0 * 0.58;
        const v = ringShape[s][1] * s0 * 0.58;
        positions.push(
          path[0].x - t0.x * domeStep + N0.x * u + B0.x * v,
          path[0].y - t0.y * domeStep + N0.y * u + B0.y * v,
          path[0].z - t0.z * domeStep + N0.z * u + B0.z * v
        );
      }
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        // Connect domeRing -> ring 0 with outward-consistent winding
        indices.push(domeRingBase + s, domeRingBase + nextS, nextS);
        indices.push(domeRingBase + s, nextS, s);
      }
      const startTipIdx = positions.length / 3;
      positions.push(
        path[0].x - t0.x * tipStep,
        path[0].y - t0.y * tipStep,
        path[0].z - t0.z * tipStep
      );
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        indices.push(startTipIdx, domeRingBase + nextS, domeRingBase + s);
      }
    } else {
      const startCenterIdx = positions.length / 3;
      positions.push(path[0].x, path[0].y, path[0].z);
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        indices.push(startCenterIdx, nextS, s);
      }
    }

    // End cap (at path[n-1], facing +tangents[n-1])
    const tEnd = tangents[n - 1];
    const sEnd = hasTaper ? endScale : 1.0;
    const lastBase = (n - 1) * ringCount;
    const lastPt = path[n - 1];
    if (useRoundedCap && avgR > 0.4) {
      const domeRingBase = positions.length / 3;
      const domeStep = Math.min(avgR * sEnd * 0.25, 1.2);
      const tipStep = Math.min(avgR * sEnd * 0.4, 1.8);
      const NE = normals[n - 1];
      const BE = binormals[n - 1];
      for (let s = 0; s < ringCount; s++) {
        const u = ringShape[s][0] * sEnd * 0.58;
        const v = ringShape[s][1] * sEnd * 0.58;
        positions.push(
          lastPt.x + tEnd.x * domeStep + NE.x * u + BE.x * v,
          lastPt.y + tEnd.y * domeStep + NE.y * u + BE.y * v,
          lastPt.z + tEnd.z * domeStep + NE.z * u + BE.z * v
        );
      }
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        indices.push(lastBase + s, lastBase + nextS, domeRingBase + nextS);
        indices.push(lastBase + s, domeRingBase + nextS, domeRingBase + s);
      }
      const endTipIdx = positions.length / 3;
      positions.push(
        lastPt.x + tEnd.x * tipStep,
        lastPt.y + tEnd.y * tipStep,
        lastPt.z + tEnd.z * tipStep
      );
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        indices.push(endTipIdx, domeRingBase + s, domeRingBase + nextS);
      }
    } else {
      const endCenterIdx = positions.length / 3;
      positions.push(lastPt.x, lastPt.y, lastPt.z);
      for (let s = 0; s < ringCount; s++) {
        const nextS = (s + 1) % ringCount;
        indices.push(endCenterIdx, lastBase + s, lastBase + nextS);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  ensureUVAttribute(geo);
  ensureOutwardNormals(geo);
  return geo;
}
