import * as THREE from 'three';
import { ensureCCW, dist2, hasSelfIntersection2D, polygonAreaSigned } from '../sketch/autoClean.js';
import { ensureOutwardNormals, ensureUVAttribute, normalizePlane } from './manifold.js';

function cleanContour2D(points2D) {
  if (!points2D || points2D.length < 3) return [];
  const raw = points2D.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (out.length === 0 || dist2(out[out.length - 1], p) > 1e-3) {
      out.push({ x: p.x, y: p.y });
    }
  }
  if (out.length > 2 && dist2(out[0], out[out.length - 1]) < 1e-3) {
    out.pop();
  }
  // Remove nearly collinear consecutive vertices
  const simplified = [];
  const n = out.length;
  if (n < 3) return [];
  for (let i = 0; i < n; i++) {
    const prev = out[(i - 1 + n) % n];
    const curr = out[i];
    const next = out[(i + 1) % n];
    const v1x = curr.x - prev.x, v1y = curr.y - prev.y;
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-4 || l2 < 1e-4) continue;
    const cross = Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2);
    const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
    if (cross < 1e-5 && dot > 0) continue;
    simplified.push(curr);
  }
  return simplified.length >= 3 ? ensureCCW(simplified) : [];
}

function insetContourCCW(contour, offset) {
  if (Math.abs(offset) < 1e-4) return contour.map((p) => ({ x: p.x, y: p.y }));
  const n = contour.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = contour[(i - 1 + n) % n];
    const curr = contour[i];
    const next = contour[(i + 1) % n];
    const e1x = curr.x - prev.x, e1y = curr.y - prev.y;
    const e2x = next.x - curr.x, e2y = next.y - curr.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    const l2 = Math.hypot(e2x, e2y) || 1;
    // Inward normal for CCW contour is (-ey, ex)
    const n1x = -e1y / l1, n1y = e1x / l1;
    const n2x = -e2y / l2, n2y = e2x / l2;
    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-4) {
      bx = n1x;
      by = n1y;
    } else {
      bx /= bl;
      by /= bl;
    }
    const denom = Math.max(0.35, bx * n1x + by * n1y);
    const miter = Math.min(offset * 2.0, offset / denom);
    out.push({
      x: curr.x + bx * miter,
      y: curr.y + by * miter,
    });
  }
  return out;
}

function estimateMinRadius(contour) {
  let cx = 0, cy = 0;
  for (const p of contour) {
    cx += p.x;
    cy += p.y;
  }
  cx /= contour.length;
  cy /= contour.length;
  let minR = Infinity;
  for (const p of contour) {
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d < minR) minR = d;
  }
  return minR;
}

/**
 * Creates a strictly watertight extruded BufferGeometry on the given workplane.
 * Supports positive or negative height (for Push/Pull) and optional safe bevel.
 */
export function createExtrudeGeometry(points2D, plane, options = {}) {
  const height = Number(options.height ?? 20);
  const rawBevel = Number(options.bevel ?? 0);
  const requestedBevel = Number.isFinite(rawBevel) ? Math.max(0, rawBevel) : 0;
  if (!Number.isFinite(height) || Math.abs(height) < 0.05) {
    throw new Error('Extrusion height must be a finite non-zero number.');
  }

  const contour = cleanContour2D(points2D);
  if (contour.length < 3) {
    throw new Error('Need at least 3 valid contour points to extrude.');
  }
  if (hasSelfIntersection2D(contour, true)) {
    throw new Error('Outline crosses itself — draw a simple closed loop or switch to Ribbon mode.');
  }

  const pNorm = normalizePlane(plane);
  const absH = Math.abs(height);
  const minR = estimateMinRadius(contour);
  let bevel = requestedBevel > 0.05
    ? Math.min(requestedBevel, absH * 0.42, minR * 0.32)
    : 0;

  const h0 = Math.min(0, height);
  const h1 = Math.max(0, height);

  // Build ordered ring stack from bottom (h0) to top (h1) with multi-segment rounded bevel
  const bevelSegments = Math.max(1, Math.min(5, Math.round(Number(options.bevelSegments ?? 3) || 3)));
  const rings = [];
  if (bevel > 0.05) {
    const maxInset = insetContourCCW(contour, bevel);
    if (polygonAreaSigned(maxInset) > 1e-3 && !hasSelfIntersection2D(maxInset, true)) {
      // Bottom rounded bevel arc: k=0 (h0, inset=bevel) -> k=bevelSegments (h0+bevel, inset=0)
      for (let k = 0; k <= bevelSegments; k++) {
        const phi = (k / bevelSegments) * (Math.PI * 0.5);
        const insetDist = bevel * (1 - Math.sin(phi));
        const z = h0 + bevel * (1 - Math.cos(phi));
        const pts = k === 0 ? maxInset : k === bevelSegments ? contour : insetContourCCW(contour, insetDist);
        rings.push({ pts, z });
      }
      // Top rounded bevel arc: k=0 (h1-bevel, inset=0) -> k=bevelSegments (h1, inset=bevel)
      for (let k = 0; k <= bevelSegments; k++) {
        const phi = (k / bevelSegments) * (Math.PI * 0.5);
        const insetDist = bevel * (1 - Math.cos(phi));
        const z = h1 - bevel + bevel * Math.sin(phi);
        // Skip duplicate ring if flat side height is near zero
        if (k === 0 && Math.abs(z - rings[rings.length - 1].z) < 1e-4) continue;
        const pts = k === 0 ? contour : k === bevelSegments ? maxInset : insetContourCCW(contour, insetDist);
        rings.push({ pts, z });
      }
    } else {
      bevel = 0;
    }
  }
  if (rings.length === 0) {
    rings.push({ pts: contour, z: h0 });
    rings.push({ pts: contour, z: h1 });
  }

  const n = contour.length;
  const positions = [];
  const indices = [];

  // Emit ring vertices in world space
  for (const ring of rings) {
    const zOff = ring.z;
    for (let i = 0; i < n; i++) {
      const p2 = ring.pts[i];
      positions.push(
        pNorm.origin.x + pNorm.uAxis.x * p2.x + pNorm.vAxis.x * p2.y + pNorm.normal.x * zOff,
        pNorm.origin.y + pNorm.uAxis.y * p2.x + pNorm.vAxis.y * p2.y + pNorm.normal.y * zOff,
        pNorm.origin.z + pNorm.uAxis.z * p2.x + pNorm.vAxis.z * p2.y + pNorm.normal.z * zOff
      );
    }
  }

  // Side wall quads stitched between consecutive rings
  for (let r = 0; r < rings.length - 1; r++) {
    const baseA = r * n;
    const baseB = (r + 1) * n;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const a0 = baseA + i;
      const a1 = baseA + next;
      const b0 = baseB + i;
      const b1 = baseB + next;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  // Bottom cap (shares exact vertex indices of ring 0)
  const capBottomPts = rings[0].pts.map((p) => new THREE.Vector2(p.x, p.y));
  const bottomTris = THREE.ShapeUtils.triangulateShape(capBottomPts, []);
  for (const [a, b, c] of bottomTris) {
    // Clockwise when viewed from +normal -> faces -normal
    indices.push(a, c, b);
  }

  // Top cap (shares exact vertex indices of last ring)
  const topBase = (rings.length - 1) * n;
  const capTopPts = rings[rings.length - 1].pts.map((p) => new THREE.Vector2(p.x, p.y));
  const topTris = THREE.ShapeUtils.triangulateShape(capTopPts, []);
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
