import * as THREE from 'three';
import { validateDesignPayload } from './designSchema.js';
import { isRecipeV2, validateRecipeV2 } from './recipeSchema.js';
import { generatePointsFromParams, ensureCCW } from '../sketch/autoClean.js';
import { createExtrudeGeometry } from '../geometry/extrude.js';
import { createTubeGeometry, createRibbonGeometry } from '../geometry/tube.js';
import { createLoftGeometry } from '../geometry/loft.js';
import { performBoolean, unionMultipleGeometries } from '../geometry/boolean.js';
import { createShellGeometry } from '../geometry/shell.js';
import { bendGeometry } from '../geometry/bend.js';
import { createMirroredGeometry, getActiveMirrorCombos, combineGeometriesSimple } from '../geometry/mirror.js';
import { analyzeManifold, ensureOutwardNormals, ensureUVAttribute, mergeAndWeld } from '../geometry/manifold.js';
import { nextId, serializePlane } from '../core/state.js';

const XZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 0, -1),
  normal: new THREE.Vector3(0, 1, 0),
  label: 'XZ',
};

const XY_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 1, 0),
  normal: new THREE.Vector3(0, 0, 1),
  label: 'XY',
};

const YZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(0, 0, -1),
  vAxis: new THREE.Vector3(0, 1, 0),
  normal: new THREE.Vector3(1, 0, 0),
  label: 'YZ',
};

function getNamedPlane(name, depthOffset = 0) {
  const base = name === 'XY' ? XY_PLANE : name === 'YZ' ? YZ_PLANE : XZ_PLANE;
  return {
    origin: base.origin.clone().addScaledVector(base.normal, depthOffset),
    uAxis: base.uAxis.clone(),
    vAxis: base.vAxis.clone(),
    normal: base.normal.clone(),
    label: base.label,
  };
}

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

function expandGeometryByClearance(geo, clearanceMm) {
  if (!Number.isFinite(clearanceMm) || clearanceMm <= 1e-4) {
    return geo.clone();
  }
  const out = geo.clone();
  out.computeBoundingBox();
  const bb = out.boundingBox;
  if (!bb || bb.isEmpty()) return out;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bb.getSize(size);
  bb.getCenter(center);
  const sx = size.x > 1e-3 ? (size.x + 2 * clearanceMm) / size.x : 1;
  const sy = size.y > 1e-3 ? (size.y + 2 * clearanceMm) / size.y : 1;
  const sz = size.z > 1e-3 ? (size.z + 2 * clearanceMm) / size.z : 1;
  out.translate(-center.x, -center.y, -center.z);
  out.scale(sx, sy, sz);
  out.translate(center.x, center.y, center.z);
  ensureOutwardNormals(out);
  return out;
}

function buildV2Part(part) {
  let geo = null;
  let meta = { aiGenerated: true, recipeV2: true, sourceType: part.type };

  if (part.type === 'extrude') {
    const ex = part.extrude;
    const plane = getNamedPlane(ex.planeName, ex.depthOffset);
    geo = createExtrudeGeometry(ensureCCW(ex.contour), plane, {
      height: ex.height,
      bevel: ex.bevel,
      bevelSegments: 3,
    });
    // Cut optional 2D holes in a single combined boolean pass BEFORE bend so holes curve cleanly with the frame
    if (ex.holes && ex.holes.length > 0) {
      const sign = ex.height >= 0 ? 1 : -1;
      const holePlane = {
        ...plane,
        origin: plane.origin.clone().addScaledVector(plane.normal, -sign * 1.5),
      };
      const holeHeight = ex.height + sign * 3.0;
      const holeGeos = [];
      let combinedHoles = null;
      try {
        for (const holePts of ex.holes) {
          holeGeos.push(createExtrudeGeometry(ensureCCW(holePts), holePlane, { height: holeHeight, bevel: 0 }));
        }
        combinedHoles = holeGeos.length === 1 ? holeGeos[0].clone() : unionMultipleGeometries(holeGeos).geometry;
        const next = performBoolean(geo, null, combinedHoles, null, 'subtract');
        const check = analyzeManifold(next);
        if (!check.isWatertight) {
          next.dispose();
          throw new Error(`Extrude hole cut in "${part.id}" produced a non-watertight mesh.`);
        }
        geo.dispose();
        geo = next;
      } finally {
        for (const hg of holeGeos) hg.dispose();
        combinedHoles?.dispose();
      }
    }
  } else if (part.type === 'ribbon') {
    const rb = part.ribbon;
    const pts3 = rb.points3D.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    const planeNormal = rb.planeNormal ? new THREE.Vector3(...rb.planeNormal).normalize() : null;
    geo = createRibbonGeometry(pts3, {
      width: rb.width,
      thickness: rb.thickness,
      profile: rb.profile,
      closed: rb.closed,
      planeNormal,
      startScale: rb.startScale,
      midScale: rb.midScale,
      endScale: rb.endScale,
      embedStart: rb.embedStart,
      embedEnd: rb.embedEnd,
    });
    const planeObj = planeNormal
      ? getNamedPlane(
          Math.abs(planeNormal.z) > 0.7 ? 'XY' : Math.abs(planeNormal.x) > 0.7 ? 'YZ' : 'XZ',
          0
        )
      : XZ_PLANE;
    meta = {
      aiGenerated: true,
      recipeV2: true,
      sourceType: 'ribbon',
      width: rb.width,
      thickness: rb.thickness,
      profile: rb.profile,
      closed: rb.closed,
      points3D: rb.points3D,
      plane: serializePlane(planeObj),
      ribbonParams: {
        points3D: rb.points3D,
        planeNormal: planeNormal ? [planeNormal.x, planeNormal.y, planeNormal.z] : [0, 1, 0],
        profile: rb.profile,
        width: rb.width,
        thickness: rb.thickness,
        startScale: rb.startScale,
        midScale: rb.midScale,
        endScale: rb.endScale,
        closed: rb.closed,
        embedStart: rb.embedStart,
        embedEnd: rb.embedEnd,
      },
    };
  } else if (part.type === 'loft') {
    const profiles = part.loft.sections.map((sec) => ({
      points2D: ensureCCW(sec.contour),
      plane: getNamedPlane(sec.planeName, sec.depthOffset),
    }));
    geo = createLoftGeometry(profiles, { samples: part.loft.samples });
  } else if (part.type === 'primitive') {
    const pr = part.primitive;
    geo = buildPrimitiveGeometry({ type: pr.shape, params: pr });
  }

  // Apply transform
  applyTransform(geo, part.transform.position, part.transform.rotationDeg, part.transform.scale);

  // Apply optional bend
  if (part.bend && Math.abs(part.bend.angleDeg) >= 0.05) {
    const bent = bendGeometry(geo, part.bend);
    geo.dispose();
    geo = bent;
    meta.bendAxis = part.bend.axis;
    meta.bendAngleDeg = part.bend.angleDeg;
  }

  // Apply optional hollow
  if (part.hollow) {
    const shelled = createShellGeometry(geo, part.hollow);
    const check = analyzeManifold(shelled);
    if (!check.isWatertight) {
      shelled.dispose();
      geo.dispose();
      throw new Error(`Hollow on "${part.id}" produced a non-watertight mesh.`);
    }
    geo.dispose();
    geo = shelled;
  }

  if (part.layFlat) {
    geo.computeBoundingBox();
    const minY = geo.boundingBox.min.y;
    if (Math.abs(minY) > 1e-6) {
      geo.translate(0, -minY, 0);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }
  }

  ensureOutwardNormals(geo);
  if (!analyzeManifold(geo).isWatertight) {
    geo.dispose();
    throw new Error(`Part "${part.id}" produced a non-watertight mesh.`);
  }

  return { geo, meta };
}

function reconstructRecipeV2(payload) {
  const check = validateRecipeV2(payload);
  if (!check.ok) {
    throw new Error(`Invalid Recipe v2 JSON:\n${check.errors.join('\n')}`);
  }

  const { name: recipeName, mode, ghostSketches, parts, operations } = check.normalized;
  const registry = new Map();
  const consumed = new Set();
  const mirrorPairs = [];

  try {
    for (const part of parts) {
      const { geo, meta } = buildV2Part(part);

      if (part.mirrorX && part.mirrorMerge) {
        const mGeo = createMirroredGeometry(geo, { x: true, y: false, z: false });
        let merged = null;
        try {
          merged = performBoolean(geo, null, mGeo, null, 'union');
          if (!analyzeManifold(merged).isWatertight) {
            merged.dispose();
            throw new Error(`Mirror merge on "${part.id}" produced a non-watertight mesh.`);
          }
        } finally {
          mGeo.dispose();
          geo.dispose();
        }
        registry.set(part.id, {
          id: part.id,
          name: part.name,
          kind: part.type,
          geometry: merged,
          meta,
        });
      } else if (part.mirrorX) {
        const pairId = nextId('mpair');
        const primaryMeta = { ...meta, mirrorPairId: pairId };
        const mGeo = createMirroredGeometry(geo, { x: true, y: false, z: false });
        const mMeta = { ...meta, mirrorPairId: pairId };
        if (meta.ribbonParams) {
          mMeta.points3D = meta.ribbonParams.points3D.map((p) => [-p[0], p[1], p[2]]);
          mMeta.ribbonParams = {
            ...meta.ribbonParams,
            points3D: mMeta.points3D,
            planeNormal: [
              -meta.ribbonParams.planeNormal[0],
              meta.ribbonParams.planeNormal[1],
              meta.ribbonParams.planeNormal[2],
            ],
          };
        }
        registry.set(part.id, {
          id: part.id,
          name: part.name,
          kind: part.type,
          geometry: geo,
          meta: primaryMeta,
        });
        const mirrorId = `${part.id}__mirrorX`;
        mirrorPairs.push({
          id: mirrorId,
          sourceId: part.id,
          name: `${part.name} [M:X]`,
          kind: part.type,
          geometry: mGeo,
          meta: mMeta,
        });
      } else {
        registry.set(part.id, {
          id: part.id,
          name: part.name,
          kind: part.type,
          geometry: geo,
          meta,
        });
      }
    }

    for (const op of operations) {
      const targetRec = registry.get(op.target);
      let acc = targetRec.geometry.clone();
      try {
        for (const toolId of op.tools) {
          const toolRec = registry.get(toolId);
          const toolGeo = op.op === 'subtract' && op.clearanceMm > 0
            ? expandGeometryByClearance(toolRec.geometry, op.clearanceMm)
            : toolRec.geometry.clone();
          try {
            const next = performBoolean(acc, null, toolGeo, null, op.op);
            if (!analyzeManifold(next).isWatertight) {
              next.dispose();
              throw new Error(`Operation "${op.id}" (${op.op}) produced a non-watertight mesh.`);
            }
            acc.dispose();
            acc = next;
          } finally {
            toolGeo.dispose();
          }
          consumed.add(toolId);
        }
        consumed.add(op.target);

        if (op.bend && Math.abs(op.bend.angleDeg) >= 0.05) {
          const bent = bendGeometry(acc, op.bend);
          acc.dispose();
          acc = bent;
        }
        if (op.hollow) {
          const shelled = createShellGeometry(acc, op.hollow);
          if (!analyzeManifold(shelled).isWatertight) {
            shelled.dispose();
            throw new Error(`Operation "${op.id}" hollow produced a non-watertight mesh.`);
          }
          acc.dispose();
          acc = shelled;
        }
        if (op.mirrorX && op.mirrorMerge) {
          const mGeo = createMirroredGeometry(acc, { x: true, y: false, z: false });
          try {
            const merged = performBoolean(acc, null, mGeo, null, 'union');
            if (!analyzeManifold(merged).isWatertight) {
              merged.dispose();
              throw new Error(`Operation "${op.id}" mirrorMerge produced a non-watertight mesh.`);
            }
            acc.dispose();
            acc = merged;
          } finally {
            mGeo.dispose();
          }
        }
        if (op.layFlat) {
          acc.computeBoundingBox();
          const minY = acc.boundingBox.min.y;
          if (Math.abs(minY) > 1e-6) {
            acc.translate(0, -minY, 0);
            acc.computeBoundingBox();
            acc.computeBoundingSphere();
          }
        }
        ensureOutwardNormals(acc);

        registry.set(op.id, {
          id: op.id,
          name: op.name,
          kind: 'boolean',
          geometry: acc,
          meta: { aiGenerated: true, recipeV2: true, operation: op.op },
        });
        acc = null;
      } finally {
        acc?.dispose();
      }
    }

    const solids = [];
    for (const [id, rec] of registry.entries()) {
      if (consumed.has(id)) {
        rec.geometry.dispose();
      } else {
        solids.push(rec);
      }
    }
    for (const mp of mirrorPairs) {
      if (consumed.has(mp.sourceId)) {
        mp.geometry.dispose();
      } else {
        solids.push({
          id: mp.id,
          name: mp.name,
          kind: mp.kind,
          geometry: mp.geometry,
          meta: mp.meta,
        });
      }
    }

    return { mode, ghostSketches, solids, recipeName };
  } catch (err) {
    for (const rec of registry.values()) rec.geometry?.dispose?.();
    for (const mp of mirrorPairs) mp.geometry?.dispose?.();
    throw err;
  }
}

/**
 * Reconstructs clean, watertight 3D BufferGeometries from a validated design payload (v1 or Recipe DSL v2).
 */
export function reconstructDesign(payload) {
  if (isRecipeV2(payload)) {
    return reconstructRecipeV2(payload);
  }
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
