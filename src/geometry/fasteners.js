import * as THREE from 'three';
import { generatePointsFromParams, ensureCCW } from '../sketch/autoClean.js';
import { createExtrudeGeometry } from './extrude.js';
import { createLoftGeometry } from './loft.js';
import { ensureOutwardNormals } from './manifold.js';

// ISO metric socket head cap screw & hex nut nominal specs (mm)
export const METRIC_SPECS = {
  M2: { shaftDia: 2.0, headDia: 3.8, headHeight: 2.0, csDia: 4.0, csHeight: 1.2, nutAF: 4.0, nutThickness: 1.6 },
  M3: { shaftDia: 3.0, headDia: 5.5, headHeight: 3.0, csDia: 6.0, csHeight: 1.7, nutAF: 5.5, nutThickness: 2.4 },
  M4: { shaftDia: 4.0, headDia: 7.0, headHeight: 4.0, csDia: 8.0, csHeight: 2.3, nutAF: 7.0, nutThickness: 3.2 },
  M5: { shaftDia: 5.0, headDia: 8.5, headHeight: 5.0, csDia: 10.0, csHeight: 2.8, nutAF: 8.0, nutThickness: 4.0 },
};

export const CLEARANCE_PRESETS = {
  tight: 0.15,
  normal: 0.25,
  loose: 0.35,
};

const XZ_PLANE = {
  origin: new THREE.Vector3(0, 0, 0),
  uAxis: new THREE.Vector3(1, 0, 0),
  vAxis: new THREE.Vector3(0, 0, -1),
  normal: new THREE.Vector3(0, 1, 0),
};

export function getFastenerDimensions(size = 'M3', clearancePreset = 'normal') {
  const spec = METRIC_SPECS[size] || METRIC_SPECS.M3;
  const clearanceMm = typeof clearancePreset === 'number' && Number.isFinite(clearancePreset)
    ? Math.max(0, clearancePreset)
    : (CLEARANCE_PRESETS[clearancePreset] ?? CLEARANCE_PRESETS.normal);

  const holeDia = round2(spec.shaftDia + clearanceMm);
  const headDia = round2(spec.headDia + clearanceMm);
  const csDia = round2(spec.csDia + clearanceMm);
  const nutAF = round2(spec.nutAF + clearanceMm);
  const nutCircumRadius = round2(nutAF / Math.sqrt(3));

  return {
    size,
    clearanceMm,
    holeDia,
    headDia,
    headHeight: round2(spec.headHeight + clearanceMm * 0.5),
    csDia,
    csHeight: round2(spec.csHeight),
    nutAF,
    nutCircumRadius,
    nutThickness: round2(spec.nutThickness + clearanceMm * 0.5),
  };
}

function makeHexPoints(circumRadius) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * circumRadius, y: Math.sin(a) * circumRadius });
  }
  return ensureCCW(pts);
}

/**
 * Generates a strictly watertight fastener cutter mesh oriented along -Y
 * with its entry lip above Y=0 (from Y=+2 down to Y=-depthMm).
 * Types: 'through' | 'counterbore' | 'countersink' | 'hexNutTrap'
 */
export function createFastenerCutterGeometry(options = {}) {
  const size = options.size && METRIC_SPECS[options.size] ? options.size : 'M3';
  const type = options.type || 'counterbore';
  const clearance = options.clearance ?? 'normal';
  const rawDepth = Number(options.depthMm ?? 16);
  const depthMm = Math.max(2, Number.isFinite(rawDepth) ? rawDepth : 16);
  const rawSegs = Number(options.segments ?? 28);
  const segments = Math.max(16, Math.round(Number.isFinite(rawSegs) ? rawSegs : 28));
  const dims = getFastenerDimensions(size, clearance);

  const topOver = 2.0; // Extend slightly above surface for clean Boolean subtract

  if (type === 'through') {
    const pts = ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: dims.holeDia * 0.5 }, segments));
    const plane = { ...XZ_PLANE, origin: new THREE.Vector3(0, -depthMm, 0) };
    return createExtrudeGeometry(pts, plane, { height: depthMm + topOver, bevel: 0 });
  }

  if (type === 'counterbore') {
    const rShaft = dims.holeDia * 0.5;
    const rHead = dims.headDia * 0.5;
    const hHead = Math.min(dims.headHeight, depthMm - 0.5);
    const profiles = [
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -depthMm, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -hHead - 0.02, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rHead }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -hHead, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rHead }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, topOver, 0) },
      },
    ];
    return createLoftGeometry(profiles, { samples: segments });
  }

  if (type === 'countersink') {
    const rShaft = dims.holeDia * 0.5;
    const rCS = dims.csDia * 0.5;
    const csY = -Math.min(dims.csHeight, depthMm - 0.5);
    const profiles = [
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -depthMm, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, csY, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rCS }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, 0, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rCS }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, topOver, 0) },
      },
    ];
    return createLoftGeometry(profiles, { samples: segments });
  }

  if (type === 'hexNutTrap') {
    const rShaft = dims.holeDia * 0.5;
    const hNut = Math.min(dims.nutThickness, depthMm - 0.5);
    const hexPts = makeHexPoints(dims.nutCircumRadius);
    const profiles = [
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -depthMm, 0) },
      },
      {
        points2D: ensureCCW(generatePointsFromParams('circle', { cx: 0, cy: 0, radius: rShaft }, segments)),
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -hNut - 0.02, 0) },
      },
      {
        points2D: hexPts,
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, -hNut, 0) },
      },
      {
        points2D: hexPts,
        plane: { ...XZ_PLANE, origin: new THREE.Vector3(0, topOver, 0) },
      },
    ];
    return createLoftGeometry(profiles, { samples: segments });
  }

  throw new Error(`Unknown fastener type: ${type}`);
}

/**
 * Aligns a fastener cutter's local +Y axis with `faceNormalWorld` and moves its
 * entry plane (Y=0) onto `hitPoint`.
 */
export function orientGeometryToSurface(geometry, hitPoint, faceNormalWorld) {
  const n = faceNormalWorld && Number.isFinite(faceNormalWorld.x) && Number.isFinite(faceNormalWorld.y) && Number.isFinite(faceNormalWorld.z) && faceNormalWorld.lengthSq() > 1e-10
    ? faceNormalWorld.clone().normalize()
    : new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  const mat = new THREE.Matrix4().compose(hitPoint, q, new THREE.Vector3(1, 1, 1));
  const out = geometry.clone();
  out.applyMatrix4(mat);
  ensureOutwardNormals(out);
  return out;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
