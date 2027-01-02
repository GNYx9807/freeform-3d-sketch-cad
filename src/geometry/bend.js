import * as THREE from 'three';
import { analyzeManifold, ensureOutwardNormals, ensureUVAttribute, mergeAndWeld } from './manifold.js';

/**
 * Manifold-preserving midpoint edge subdivision for triangles whose edge span along
 * `spanAxisIdx` (0=X, 1=Y) exceeds `maxSegmentMm`. Uses a shared edge-midpoint map so
 * adjacent triangles split identically with zero T-junctions or open edges.
 */
function subdivideLongEdgesAlongAxis(geometry, spanAxisIdx, maxSegmentMm, maxPasses = 3) {
  const posAttr = geometry.getAttribute('position');
  const idxAttr = geometry.getIndex();
  if (!posAttr || !idxAttr) return geometry;

  const positions = Array.from(posAttr.array);
  let tris = [];
  for (let i = 0; i < idxAttr.count; i += 3) {
    tris.push([idxAttr.getX(i), idxAttr.getX(i + 1), idxAttr.getX(i + 2)]);
  }

  const edgeKey = (u, v) => (u < v ? `${u}_${v}` : `${v}_${u}`);

  for (let pass = 0; pass < maxPasses; pass++) {
    const edgeMid = new Map();
    const getOrCreateMid = (u, v) => {
      const k = edgeKey(u, v);
      let m = edgeMid.get(k);
      if (m === undefined) {
        m = positions.length / 3;
        positions.push(
          (positions[u * 3] + positions[v * 3]) * 0.5,
          (positions[u * 3 + 1] + positions[v * 3 + 1]) * 0.5,
          (positions[u * 3 + 2] + positions[v * 3 + 2]) * 0.5
        );
        edgeMid.set(k, m);
      }
      return m;
    };

    const edgeSpan = (u, v) => Math.abs(positions[u * 3 + spanAxisIdx] - positions[v * 3 + spanAxisIdx]);

    // Mark every edge exceeding maxSegmentMm
    const splitEdges = new Set();
    for (const [a, b, c] of tris) {
      if (edgeSpan(a, b) > maxSegmentMm) splitEdges.add(edgeKey(a, b));
      if (edgeSpan(b, c) > maxSegmentMm) splitEdges.add(edgeKey(b, c));
      if (edgeSpan(c, a) > maxSegmentMm) splitEdges.add(edgeKey(c, a));
    }
    if (splitEdges.size === 0) break;

    const nextTris = [];
    for (const [a, b, c] of tris) {
      const sAB = splitEdges.has(edgeKey(a, b));
      const sBC = splitEdges.has(edgeKey(b, c));
      const sCA = splitEdges.has(edgeKey(c, a));
      const count = (sAB ? 1 : 0) + (sBC ? 1 : 0) + (sCA ? 1 : 0);

      if (count === 0) {
        nextTris.push([a, b, c]);
      } else if (count === 3) {
        const mAB = getOrCreateMid(a, b);
        const mBC = getOrCreateMid(b, c);
        const mCA = getOrCreateMid(c, a);
        nextTris.push([a, mAB, mCA], [mAB, b, mBC], [mCA, mBC, c], [mAB, mBC, mCA]);
      } else if (count === 1) {
        if (sAB) {
          const m = getOrCreateMid(a, b);
          nextTris.push([a, m, c], [m, b, c]);
        } else if (sBC) {
          const m = getOrCreateMid(b, c);
          nextTris.push([a, b, m], [a, m, c]);
        } else {
          const m = getOrCreateMid(c, a);
          nextTris.push([a, b, m], [m, b, c]);
        }
      } else {
        // count === 2: split cleanly into 3 triangles (rotate so unsplit edge is opposite corner)
        let p0, p1, p2;
        if (!sBC) {
          p0 = a; p1 = b; p2 = c; // split edges: (p0,p1) and (p2,p0)
        } else if (!sCA) {
          p0 = b; p1 = c; p2 = a;
        } else {
          p0 = c; p1 = a; p2 = b;
        }
        const m01 = getOrCreateMid(p0, p1);
        const m20 = getOrCreateMid(p2, p0);
        nextTris.push([p0, m01, m20], [m01, p1, p2], [m01, p2, m20]);
      }
    }
    tris = nextTris;
  }

  const outIndices = [];
  for (const [a, b, c] of tris) outIndices.push(a, b, c);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(outIndices);
  ensureUVAttribute(out);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Applies a smooth cylindrical wrap / bend around the geometry's bounding-box center.
 * - `axis: 'y'` bends horizontally (X wraps into Z — ideal for eyewear front frames).
 * - `axis: 'x'` bends vertically (Y wraps into Z — ideal for curved handles/temples).
 * Preserves manifold topology (`isWatertight === true`).
 */
export function bendGeometry(geometry, options = {}) {
  const axis = options.axis === 'x' ? 'x' : 'y';
  const rawAngle = Number(options.angleDeg ?? 0);
  if (!Number.isFinite(rawAngle)) {
    throw new Error('Bend angle must be a finite number.');
  }
  const angleDeg = Math.max(-60, Math.min(60, rawAngle));
  if (Math.abs(angleDeg) < 0.05) {
    return geometry.clone();
  }

  const welded = mergeAndWeld(geometry, 1e-4);
  welded.computeBoundingBox();
  const bb = welded.boundingBox;
  if (!bb || bb.isEmpty()) {
    welded.dispose();
    throw new Error('Cannot bend an empty geometry.');
  }

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bb.getSize(size);
  bb.getCenter(center);

  const spanAxisIdx = axis === 'y' ? 0 : 1; // 'y' bends X into Z; 'x' bends Y into Z
  const span = axis === 'y' ? size.x : size.y;
  if (!Number.isFinite(span) || span < 1e-3) {
    welded.dispose();
    throw new Error('Solid is too thin along the bend span axis.');
  }

  const maxSegMm = Math.max(3, Math.min(8, span / 16));
  const sub = subdivideLongEdgesAlongAxis(welded, spanAxisIdx, maxSegMm, 3);
  welded.dispose();

  const thetaTotal = (angleDeg * Math.PI) / 180;
  const radius = span / thetaTotal; // signed radius of curvature

  const posAttr = sub.getAttribute('position');
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    if (axis === 'y') {
      const u = x - center.x;
      const w = z - center.z;
      const theta = u / radius;
      const r = radius - w;
      const nx = center.x + r * Math.sin(theta);
      const nz = center.z + (radius - r * Math.cos(theta));
      posAttr.setXYZ(i, nx, y, nz);
    } else {
      const u = y - center.y;
      const w = z - center.z;
      const theta = u / radius;
      const r = radius - w;
      const ny = center.y + r * Math.sin(theta);
      const nz = center.z + (radius - r * Math.cos(theta));
      posAttr.setXYZ(i, x, ny, nz);
    }
  }
  posAttr.needsUpdate = true;

  ensureOutwardNormals(sub);
  sub.computeBoundingBox();
  sub.computeBoundingSphere();

  const check = analyzeManifold(sub);
  if (!check.isWatertight) {
    sub.dispose();
    throw new Error('Bend produced a non-watertight mesh — try a smaller angle.');
  }
  return sub;
}
