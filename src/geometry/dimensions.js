import * as THREE from 'three';
import { boundingBox2D, dist2, ensureCCW, generatePointsFromParams, polylineLength } from '../sketch/autoClean.js';
import { computeSolidWorldBBox } from './layFlat.js';
import { ensureOutwardNormals } from './manifold.js';

function bakeRotatedTransformIfNeeded(solid) {
  const hasRot =
    Math.abs(solid.rotation?.x || 0) > 1e-6 ||
    Math.abs(solid.rotation?.y || 0) > 1e-6 ||
    Math.abs(solid.rotation?.z || 0) > 1e-6;
  if (!hasRot) return;
  const mat = new THREE.Matrix4().compose(
    solid.position,
    new THREE.Quaternion().setFromEuler(solid.rotation),
    solid.scale
  );
  const baked = solid.geometry.clone();
  baked.applyMatrix4(mat);
  ensureOutwardNormals(baked);
  solid.geometry.dispose();
  solid.geometry = baked;
  solid.position.set(0, 0, 0);
  solid.rotation.set(0, 0, 0);
  solid.scale.set(1, 1, 1);
}

/**
 * Computes real-time cursor feedback metrics while drawing a 2D stroke on a workplane.
 */
export function computeStrokeLiveMetrics(points2D) {
  if (!points2D || points2D.length < 2) {
    return { kind: 'line', length: 0, angleDeg: 0, label: '0.0 mm' };
  }

  const bb = boundingBox2D(points2D);
  const start = points2D[0];
  const end = points2D[points2D.length - 1];
  const startEndDist = dist2(start, end);
  const isNearlyClosed = points2D.length >= 6 && startEndDist <= Math.max(8, bb.diag * 0.22);

  if (isNearlyClosed) {
    const aspect = bb.width > 0.1 && bb.height > 0.1 ? Math.max(bb.width, bb.height) / Math.min(bb.width, bb.height) : 99;
    if (aspect < 1.25) {
      const diameter = (bb.width + bb.height) * 0.5;
      return {
        kind: 'circle',
        diameter,
        label: `Ø ${diameter.toFixed(1)} mm`,
      };
    }
    return {
      kind: 'rect',
      width: bb.width,
      height: bb.height,
      label: `${bb.width.toFixed(1)} × ${bb.height.toFixed(1)} mm`,
    };
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const straightDist = Math.hypot(dx, dy);
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const length = points2D.length <= 12 ? straightDist : polylineLength(points2D, false);

  return {
    kind: 'line',
    length,
    angleDeg,
    label: `L: ${length.toFixed(1)} mm · ${angleDeg.toFixed(0)}°`,
  };
}

/**
 * Summarizes the primary editable mm dimension for a selected sketch badge.
 */
export function getSketchDimensionSummary(sketch) {
  if (!sketch) return null;
  if (sketch.type === 'circle') {
    const d = Number(sketch.params?.radius ?? 10) * 2;
    return {
      field: 'diameter',
      primaryValue: round2(d),
      secondaryValue: null,
      label: `Ø ${d.toFixed(1)} mm`,
    };
  }
  if (sketch.type === 'rectangle') {
    const w = Number(sketch.params?.width ?? 30);
    const h = Number(sketch.params?.height ?? 20);
    return {
      field: 'width',
      primaryValue: round2(w),
      secondaryValue: round2(h),
      label: `${w.toFixed(1)} × ${h.toFixed(1)} mm`,
    };
  }
  if (sketch.type === 'line') {
    const len = Number(sketch.params?.length ?? 20);
    return {
      field: 'length',
      primaryValue: round2(len),
      secondaryValue: null,
      label: `L: ${len.toFixed(1)} mm`,
    };
  }
  const pts = sketch.points || [];
  const bb = pts.length > 0 ? boundingBox2D(pts) : { width: 0, height: 0, diag: 0 };
  const val = sketch.closed ? Math.max(bb.width, bb.height) : polylineLength(pts, false);
  return {
    field: 'primary',
    primaryValue: round2(val),
    secondaryValue: null,
    label: `${val.toFixed(1)} mm`,
  };
}

/**
 * Resizes a sketch to an exact millimeter value while preserving its anchor point/edge.
 */
export function resizeSketchToDimension(sketch, targetMm, field = 'primary') {
  const val = Number(targetMm);
  if (!sketch || !Number.isFinite(val) || val <= 0.1) return false;

  if (sketch.type === 'line') {
    const s = sketch.params.start || { x: 0, y: 0 };
    const e = sketch.params.end || { x: 10, y: 0 };
    const angle = Math.atan2(e.y - s.y, e.x - s.x);
    sketch.params.start = { x: round2(s.x), y: round2(s.y) };
    sketch.params.end = {
      x: round2(s.x + Math.cos(angle) * val),
      y: round2(s.y + Math.sin(angle) * val),
    };
    sketch.params.length = round2(val);
    const pts = generatePointsFromParams('line', sketch.params, 2);
    sketch.cleanPoints = pts;
    sketch.points = pts.map((p) => ({ x: p.x, y: p.y }));
    sketch.mode = 'clean';
    return true;
  }

  if (sketch.type === 'circle') {
    // Badge represents diameter (Ø) unless field explicitly says 'radius'
    sketch.params.radius = round2(field === 'radius' ? val : val * 0.5);
    const pts = ensureCCW(generatePointsFromParams('circle', sketch.params, 64));
    sketch.cleanPoints = pts;
    sketch.points = pts.map((p) => ({ x: p.x, y: p.y }));
    sketch.mode = 'clean';
    return true;
  }

  if (sketch.type === 'rectangle') {
    const rad = ((sketch.params.angleDeg || 0) * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const vx = -uy;
    const vy = ux;

    if (field === 'height') {
      const oldH = sketch.params.height || 1;
      const delta = val - oldH;
      sketch.params.height = round2(val);
      sketch.params.cx = round2((sketch.params.cx || 0) + vx * delta * 0.5);
      sketch.params.cy = round2((sketch.params.cy || 0) + vy * delta * 0.5);
    } else {
      const oldW = sketch.params.width || 1;
      const delta = val - oldW;
      sketch.params.width = round2(val);
      sketch.params.cx = round2((sketch.params.cx || 0) + ux * delta * 0.5);
      sketch.params.cy = round2((sketch.params.cy || 0) + uy * delta * 0.5);
    }
    const pts = ensureCCW(generatePointsFromParams('rectangle', sketch.params, 64));
    sketch.cleanPoints = pts;
    sketch.points = pts.map((p) => ({ x: p.x, y: p.y }));
    sketch.mode = 'clean';
    return true;
  }

  // Freeform scaling around start vertex
  const pts = sketch.points || [];
  if (pts.length < 2) return false;
  const bb = boundingBox2D(pts);
  const current = sketch.closed ? Math.max(bb.width, bb.height) : polylineLength(pts, false);
  if (current < 1e-4) return false;
  const factor = val / current;
  const ax = pts[0].x;
  const ay = pts[0].y;
  const scaleList = (arr) => arr.map((p) => ({ x: ax + (p.x - ax) * factor, y: ay + (p.y - ay) * factor }));
  sketch.cleanPoints = scaleList(sketch.cleanPoints || pts);
  sketch.points = scaleList(pts);
  sketch.mode = 'clean';
  return true;
}

/**
 * Resizes a solid along `axis` ('x'|'y'|'z') to `targetMm`, keeping the selected
 * world bounding-box anchor strictly fixed. Supports proportional `aspectLock`.
 */
export function resizeSolidAnchored(solid, axis, targetMm, options = {}) {
  const val = Number(targetMm);
  if (!solid || !['x', 'y', 'z'].includes(axis) || !Number.isFinite(val) || val <= 0.1) {
    return null;
  }
  const anchor = options.anchor || 'center';
  const aspectLock = Boolean(options.aspectLock);

  const beforeBB = computeSolidWorldBBox(solid);
  const beforeSize = new THREE.Vector3();
  const beforeCenter = new THREE.Vector3();
  beforeBB.getSize(beforeSize);
  beforeBB.getCenter(beforeCenter);

  const curDim = beforeSize[axis];
  if (curDim < 1e-4) return null;
  const ratio = val / curDim;

  if (aspectLock) {
    solid.scale.multiplyScalar(ratio);
  } else {
    bakeRotatedTransformIfNeeded(solid);
    solid.scale[axis] *= ratio;
  }

  const afterBB = computeSolidWorldBBox(solid);
  const afterCenter = new THREE.Vector3();
  afterBB.getCenter(afterCenter);

  if (anchor === 'minX') {
    solid.position.x += beforeBB.min.x - afterBB.min.x;
    solid.position.y += beforeCenter.y - afterCenter.y;
    solid.position.z += beforeCenter.z - afterCenter.z;
  } else if (anchor === 'maxX') {
    solid.position.x += beforeBB.max.x - afterBB.max.x;
    solid.position.y += beforeCenter.y - afterCenter.y;
    solid.position.z += beforeCenter.z - afterCenter.z;
  } else if (anchor === 'minY') {
    solid.position.x += beforeCenter.x - afterCenter.x;
    solid.position.y += beforeBB.min.y - afterBB.min.y;
    solid.position.z += beforeCenter.z - afterCenter.z;
  } else if (anchor === 'maxY') {
    solid.position.x += beforeCenter.x - afterCenter.x;
    solid.position.y += beforeBB.max.y - afterBB.max.y;
    solid.position.z += beforeCenter.z - afterCenter.z;
  } else if (anchor === 'minZ') {
    solid.position.x += beforeCenter.x - afterCenter.x;
    solid.position.y += beforeCenter.y - afterCenter.y;
    solid.position.z += beforeBB.min.z - afterBB.min.z;
  } else if (anchor === 'maxZ') {
    solid.position.x += beforeCenter.x - afterCenter.x;
    solid.position.y += beforeCenter.y - afterCenter.y;
    solid.position.z += beforeBB.max.z - afterBB.max.z;
  } else {
    solid.position.x += beforeCenter.x - afterCenter.x;
    solid.position.y += beforeCenter.y - afterCenter.y;
    solid.position.z += beforeCenter.z - afterCenter.z;
  }

  return computeSolidWorldBBox(solid);
}

/**
 * Scales a solid so the measured distance between `pointA` and `pointB` becomes
 * `targetDistanceMm` ('uniform' scales all axes; 'axis' scales the dominant delta axis).
 */
export function scaleSolidToMeasuredDistance(solid, pointA, pointB, targetDistanceMm, mode = 'uniform') {
  const target = Number(targetDistanceMm);
  if (!solid || !pointA || !pointB || !Number.isFinite(target) || target <= 0.1) return null;

  const dx = Math.abs(pointB.x - pointA.x);
  const dy = Math.abs(pointB.y - pointA.y);
  const dz = Math.abs(pointB.z - pointA.z);
  const curDist = Math.hypot(dx, dy, dz);
  if (curDist < 1e-4) return null;

  const beforeBB = computeSolidWorldBBox(solid);
  const ratio = target / curDist;
  const domAxis = dx >= dy && dx >= dz ? 'x' : dy >= dz ? 'y' : 'z';

  if (mode === 'axis') {
    bakeRotatedTransformIfNeeded(solid);
    solid.scale[domAxis] *= ratio;
  } else {
    solid.scale.multiplyScalar(ratio);
  }

  const afterBB = computeSolidWorldBBox(solid);
  // Keep bed contact on Y=0 if it was sitting on the bed
  if (Math.abs(beforeBB.min.y) < 0.05) {
    solid.position.y -= afterBB.min.y;
  }
  return { ratio, domAxis, newBBox: computeSolidWorldBBox(solid) };
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
