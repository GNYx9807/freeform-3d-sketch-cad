import * as THREE from 'three';
import { validateDesignPayload } from './designSchema.js';
import { generatePointsFromParams, ensureCCW } from '../sketch/autoClean.js';
import { createExtrudeGeometry } from '../geometry/extrude.js';
import { createTubeGeometry } from '../geometry/tube.js';
import { createLoftGeometry } from '../geometry/loft.js';
import { performBoolean } from '../geometry/boolean.js';
import { createShellGeometry } from '../geometry/shell.js';
import { createMirroredGeometry, getActiveMirrorCombos, combineGeometriesSimple } from '../geometry/mirror.js';
import { analyzeManifold, ensureOutwardNormals, ensureUVAttribute, mergeAndWeld } from '../geometry/manifold.js';

const XZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 0, -1),
  normal: new THREE.Vector3(0, 1, 0),
};

function makePlane(p) {
  if (!p) return XZ_PLANE;
  const origin = Array.isArray(p.origin) ? new THREE.Vector3(...p.origin) : new THREE.Vector3(p.origin?.x || 0, p.origin?.y || 0, p.origin?.z || 0);
  const uAxis = Array.isArray(p.uAxis) ? new THREE.Vector3(...p.uAxis) : new THREE.Vector3(p.uAxis?.x ?? 1, p.uAxis?.y ?? 0, p.uAxis?.z ?? 0);
  const vAxis = Array.isArray(p.vAxis) ? new THREE.Vector3(...p.vAxis) : new THREE.Vector3(p.vAxis?.x ?? 0, p.vAxis?.y ?? 0, p.vAxis?.z ?? -1);
  const normal = new THREE.Vector3().crossVectors(uAxis, vAxis).normalize();
  return { origin, uAxis: uAxis.normalize(), vAxis: vAxis.normalize(), normal };
}

function buildConeWatertight(radius, height, segments = 32) {
  const segs = Math.max(8, Math.round(segments));
  const r = Math.max(0.5, radius);
  const h = Math.max(0.5, height);

  const positions = [];
  const indices = [];

  // Base ring vertices: 0 .. segs-1
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    positions.push(Math.cos(a) * r, 0, -Math.sin(a) * r);
  }
  const baseCenter = segs;
  positions.push(0, 0, 0);
  const apex = segs + 1;
  positions.push(0, h, 0);

  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    // Side face
    indices.push(i, next, apex);
    // Base cap face
    indices.push(baseCenter, next, i);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  ensureUVAttribute(geo);
  ensureOutwardNormals(geo);
  return geo;
}

function buildPrimitiveGeometry(part) {
  const pr = part.params || {};
  switch (part.type) {
    case 'box': {
      const width = Math.max(0.5, Number(pr.width ?? 30));
      const depth = Math.max(0.5, Number(pr.depth ?? 20));
      const height = Math.max(0.5, Number(pr.height ?? 15));
      const pts = ensureCCW(generatePointsFromParams('rectangle', { cx: 0, cy: 0, width, height: depth, angleDeg: 0, cornerRadius: 0 }));
      return createExtrudeGeometry(pts, XZ_PLANE, { height, bevel: Number(pr.bevel ?? 0) });
    }
    case 'roundedBox': {
      const width = Math.max(0.5, Number(pr.width ?? 40));
      const depth = Math.max(0.5, Number(pr.depth ?? 30));
      const height = Math.max(0.5, Number(pr.height ?? 18));
      const cornerRadius = Math.max(0, Number(pr.cornerRadius ?? 4));
      const pts = ensureCCW(generatePointsFromParams('rectangle', { cx: 0, cy: 0, width, height: depth, angleDeg: 0, cornerRadius }, 48));
      return createExtrudeGeometry(pts, XZ_PLANE, { height, bevel: Number(pr.bevel ?? 0) });
    }
    case 'cylinder': {
      const segments = Math.max(12, Math.round(Number(pr.segments ?? 32)));
      const height = Math.max(0.5, Number(pr.height ?? 20));
      const rBottom = Math.max(0.5, Number(pr.radiusBottom ?? pr.radius ?? 10));
      const rTop = Math.max(0.5, Number(pr.radiusTop ?? pr.radius ?? rBottom));
      if (Math.abs(rBottom - rTop) < 1e-3) {
        const pts = ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rBottom }, segments));
        return createExtrudeGeometry(pts, XZ_PLANE, { height, bevel: Number(pr.bevel ?? 0) });
      }
      const p1 = {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rBottom }, segments)),
        plane: XZ_PLANE,
      };
      const p2 = {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rTop }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, height, 0) },
      };
      return createLoftGeometry([p1, p2], { samples: segments });
    }
    case 'sphere': {
      const radius = Math.max(0.5, Number(pr.radius ?? 15));
      const wSeg = Math.max(12, Math.round(Number(pr.widthSegments ?? 24)));
      const hSeg = Math.max(8, Math.round(Number(pr.heightSegments ?? 16)));
      const raw = new THREE.SphereGeometry(radius, wSeg, hSeg);
      const welded = mergeAndWeld(raw, 1e-4);
      raw.dispose();
      welded.translate(0, radius, 0);
      ensureOutwardNormals(welded);
      return welded;
    }
    case 'cone': {
      const radius = Math.max(0.5, Number(pr.radius ?? 14));
      const height = Math.max(0.5, Number(pr.height ?? 28));
      const segments = Math.max(12, Math.round(Number(pr.segments ?? 32)));
      return buildConeWatertight(radius, height, segments);
    }
    case 'extrude': {
      const pts2D = (pr.points2D || []).map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y }));
      const plane = makePlane(pr.plane);
      return createExtrudeGeometry(pts2D, plane, {
        height: Number(pr.height ?? 15),
        bevel: Number(pr.bevel ?? 0),
      });
    }
    case 'tube': {
      const pts3D = (pr.points3D || []).map((p) =>
        Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3(p.x, p.y, p.z)
      );
      return createTubeGeometry(pts3D, {
        diameter: Number(pr.diameter ?? 10),
        profile: pr.profile === 'square' ? 'square' : 'circular',
        closed: Boolean(pr.closed),
        radialSegments: Math.max(8, Math.round(Number(pr.radialSegments ?? 20))),
      });
    }
    case 'loft': {
      const profiles = (pr.profiles || []).map((prof) => ({
        points2D: (prof.points2D || []).map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y })),
        points3D: (prof.points3D || []).map((p) => (Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3(p.x, p.y, p.z))),
        plane: makePlane(prof.plane),
      }));
      return createLoftGeometry(profiles, { samples: Math.max(16, Math.round(Number(pr.samples ?? 40))) });
    }
    default:
      throw new Error(`Unsupported part type: ${part.type}`);
  }
}

function applyTransform(geo, position, rotationDeg, scale) {
  const mat = new THREE.Matrix4().compose(
    new THREE.Vector3(...position),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        (rotationDeg[0] * Math.PI) / 180,
        (rotationDeg[1] * Math.PI) / 180,
        (rotationDeg[2] * Math.PI) / 180
      )
    ),
    new THREE.Vector3(...scale)
  );
  geo.applyMatrix4(mat);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

function applyModifiers(geo, { shell, mirror, layFlat }) {
  let curr = geo;

  if (shell) {
    const shelled = createShellGeometry(curr, shell);
    const check = analyzeManifold(shelled);
    if (!check.isWatertight) {
      shelled.dispose();
      curr.dispose();
      throw new Error('AI shell modifier produced a non-watertight mesh.');
    }
    curr.dispose();
    curr = shelled;
  }

  if (mirror && (mirror.x || mirror.y || mirror.z)) {
    const combos = getActiveMirrorCombos(mirror);
    if (combos.length > 0) {
      const copies = [curr];
      for (const c of combos) {
        copies.push(createMirroredGeometry(curr, c));
      }
      if (mirror.merge) {
        let acc = copies[0];
        for (let i = 1; i < copies.length; i++) {
          const next = performBoolean(acc, null, copies[i], null, 'union');
          acc.dispose();
          copies[i].dispose();
          acc = next;
        }
        const check = analyzeManifold(acc);
        if (!check.isWatertight) {
          acc.dispose();
          throw new Error('AI mirror merge produced a non-watertight mesh.');
        }
        curr = acc;
      } else {
        const combined = combineGeometriesSimple(copies);
        copies.forEach((g) => g.dispose());
        curr = combined;
      }
    }
  }

  if (layFlat) {
    curr.computeBoundingBox();
    const minY = curr.boundingBox.min.y;
    if (Math.abs(minY) > 1e-6) {
      curr.translate(0, -minY, 0);
      curr.computeBoundingBox();
      curr.computeBoundingSphere();
    }
  }

  ensureOutwardNormals(curr);
  return curr;
}

/**
 * Reconstructs clean, watertight 3D BufferGeometries from a validated design payload.
 */
export function reconstructDesign(payload) {
  const check = validateDesignPayload(payload);
  if (!check.ok) {
    throw new Error(`Invalid design JSON:\n${check.errors.join('\n')}`);
  }

  const { mode, ghostSketches, parts, booleans } = check.normalized;
  const registry = new Map();
  const consumed = new Set();

  for (const part of parts) {
    let geo = buildPrimitiveGeometry(part);
    applyTransform(geo, part.position, part.rotationDeg, part.scale);
    geo = applyModifiers(geo, part);
    registry.set(part.id, {
      id: part.id,
      name: part.name,
      kind: part.type,
      geometry: geo,
      meta: { aiGenerated: true, sourceType: part.type },
    });
  }

  for (const b of booleans) {
    const targetRec = registry.get(b.target);
    const toolRec = registry.get(b.tool);
    let resultGeo = performBoolean(targetRec.geometry, null, toolRec.geometry, null, b.operation);
    const boolCheck = analyzeManifold(resultGeo);
    if (!boolCheck.isWatertight) {
      resultGeo.dispose();
      throw new Error(`AI boolean "${b.id}" (${b.operation}) produced a non-watertight mesh.`);
    }
    resultGeo = applyModifiers(resultGeo, b);
    consumed.add(b.target);
    consumed.add(b.tool);

    registry.set(b.id, {
      id: b.id,
      name: b.name,
      kind: 'boolean',
      geometry: resultGeo,
      meta: { aiGenerated: true, operation: b.operation },
    });
  }

  const solids = [];
  for (const [id, rec] of registry.entries()) {
    if (consumed.has(id)) {
      rec.geometry.dispose();
    } else {
      solids.push(rec);
    }
  }

  return { mode, ghostSketches, solids };
}
