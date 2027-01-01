import * as THREE from 'three';

export const PLANE_PRESETS = {
  XZ: {
    label: 'XZ',
    uAxis: new THREE.Vector3(1, 0, 0),
    vAxis: new THREE.Vector3(0, 0, -1),
    normal: new THREE.Vector3(0, 1, 0),
  },
  XY: {
    label: 'XY',
    uAxis: new THREE.Vector3(1, 0, 0),
    vAxis: new THREE.Vector3(0, 1, 0),
    normal: new THREE.Vector3(0, 0, 1),
  },
  YZ: {
    label: 'YZ',
    uAxis: new THREE.Vector3(0, 0, -1),
    vAxis: new THREE.Vector3(0, 1, 0),
    normal: new THREE.Vector3(1, 0, 0),
  },
};

export function computeAlignedPlaneOffset(worldPoint, planeNormal) {
  const p = worldPoint instanceof THREE.Vector3 ? worldPoint : new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z);
  const n = planeNormal instanceof THREE.Vector3 ? planeNormal : new THREE.Vector3(planeNormal.x, planeNormal.y, planeNormal.z);
  return p.dot(n.clone().normalize());
}

/**
 * Projects any 3D world point perpendicularly onto `planeDef` without shifting the plane's depth offset.
 */
export function projectWorldPointOntoPlane(worldPoint, planeDef) {
  const p = worldPoint instanceof THREE.Vector3 ? worldPoint : new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z);
  const n = planeDef.normal.clone().normalize();
  const dist = new THREE.Vector3().subVectors(p, planeDef.origin).dot(n);
  return p.clone().addScaledVector(n, -dist);
}

/**
 * Smart Side-View Depth Alignment rule:
 * - If snapped 3D point is > thresholdMm (5 mm) away from the active plane (e.g. RIGHT view at x=0
 *   snapping to a glasses rim at x=+55 mm), shift ONLY the plane depth offset to match snapWorldPt.
 * - If <= thresholdMm (e.g. FRONT view at z=0 snapping to a +2 mm rim front face), keep the plane
 *   depth locked and project the point perpendicularly onto the active plane.
 */
export function resolveDepthAlignmentForSnap(snapWorldPoint, activePlane, thresholdMm = 5.0) {
  const p = snapWorldPoint instanceof THREE.Vector3
    ? snapWorldPoint.clone()
    : new THREE.Vector3(snapWorldPoint.x, snapWorldPoint.y, snapWorldPoint.z);
  const n = activePlane.normal.clone().normalize();
  const signedDist = new THREE.Vector3().subVectors(p, activePlane.origin).dot(n);
  const perpDist = Math.abs(signedDist);

  if (perpDist > thresholdMm) {
    const offsetMm = Math.round(computeAlignedPlaneOffset(p, n) * 1000) / 1000;
    return { shifted: true, offsetMm, perpDist, pointOnPlane: p };
  }

  return {
    shifted: false,
    offsetMm: Math.round(computeAlignedPlaneOffset(activePlane.origin, n) * 1000) / 1000,
    perpDist,
    pointOnPlane: projectWorldPointOntoPlane(p, activePlane),
  };
}

export const PLANE_DISPLAY_NAMES = {
  XZ: 'Floor XZ',
  XY: 'Front XY',
  YZ: 'Side YZ',
};

/**
 * Picks the dominant auto-plane with pitch threshold (>= 35° -> XZ floor)
 * and ±12° angular hysteresis to prevent XZ <-> XY <-> YZ flickering.
 */
export function pickAutoPlaneWithHysteresis(cameraDir, currentKey = 'XZ', hysteresisDeg = 12) {
  const ax = Math.abs(cameraDir.x);
  const ay = Math.abs(cameraDir.y);
  const az = Math.abs(cameraDir.z);
  const horiz = Math.hypot(ax, az);
  const pitchDeg = (Math.atan2(ay, Math.max(horiz, 1e-6)) * 180) / Math.PI;

  let bestKey;
  if (currentKey === 'XZ') {
    // Stay on XZ until pitch drops below 35 - hysteresis (23°)
    if (pitchDeg >= 35 - hysteresisDeg) {
      return 'XZ';
    }
    bestKey = az >= ax ? 'XY' : 'YZ';
  } else {
    // Switch back to XZ when looking down sharply enough (pitch >= 35°)
    if (pitchDeg >= 35) {
      return 'XZ';
    }
    bestKey = az >= ax ? 'XY' : 'YZ';
  }

  if (bestKey === currentKey) return currentKey;

  // Switching between vertical planes (XY <-> YZ) uses ±12° yaw hysteresis around 45°
  if ((currentKey === 'XY' || currentKey === 'YZ') && (bestKey === 'XY' || bestKey === 'YZ')) {
    const curVal = currentKey === 'XY' ? az : ax;
    const bestVal = bestKey === 'XY' ? az : ax;
    const yawAngleDeg = (Math.atan2(bestVal, Math.max(curVal, 1e-6)) * 180) / Math.PI;
    return yawAngleDeg > 45 + hysteresisDeg ? bestKey : currentKey;
  }

  return bestKey;
}

/**
 * Safe grazing-angle ray-to-workplane intersection:
 * - sinAngle < 0.10: rejects intersection (returns { point: null, grazing: true, clamped: false })
 * - sinAngle < 0.21 or distance > maxDistMm: clamps point inside `maxDistMm` radius around plane origin
 */
export function intersectWorkplaneSafe(ray, planeDef, options = {}) {
  const maxDistMm = options.maxDistMm ?? 500;
  const normal = planeDef.normal.clone().normalize();
  const sinAngle = Math.abs(ray.direction.dot(normal));

  if (sinAngle < 0.10) {
    return { point: null, grazing: true, clamped: false, sinAngle };
  }

  const threePlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, planeDef.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(threePlane, hit)) {
    return { point: null, grazing: true, clamped: false, sinAngle };
  }

  const offset = new THREE.Vector3().subVectors(hit, planeDef.origin);
  const dist = offset.length();
  let clamped = false;
  if (dist > maxDistMm) {
    offset.setLength(maxDistMm);
    hit.copy(planeDef.origin).add(offset);
    clamped = true;
  }

  return {
    point: hit,
    grazing: sinAngle < 0.21 || clamped,
    clamped,
    sinAngle,
  };
}

/**
 * Computes a perpendicular camera pose looking directly at the active workplane origin.
 */
export function computeLookAtPlaneCameraPose(plane, distance = 160) {
  const origin = plane.origin.clone();
  const normal = plane.normal.clone().normalize();
  const vAxis = plane.vAxis ? plane.vAxis.clone().normalize() : new THREE.Vector3(0, 1, 0);
  const up = Math.abs(normal.y) > 0.9 ? new THREE.Vector3(0, 0, -1) : vAxis;
  const position = origin.clone().addScaledVector(normal, distance);
  const lookDir = new THREE.Vector3().subVectors(origin, position).normalize();
  return { position, target: origin, up, lookDir };
}

export class WorkplaneManager {
  constructor(scene) {
    this.scene = scene;
    this.mode = 'auto'; // Default smart Auto-Plane ('auto' | 'XZ' | 'XY' | 'YZ')
    this.depthOffset = 0;
    this.activeKey = 'XZ';
    this.surfaceLock = null; // { origin, uAxis, vAxis, normal, label }

    this.group = new THREE.Group();
    this.group.name = 'WorkplaneHelper';

    // 10 mm grid (240x240 mm total)
    this.grid = new THREE.GridHelper(240, 24, 0x3b82f6, 0x263246);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.48;
    this.grid.material.depthWrite = false;
    this.group.add(this.grid);

    // Subtle glowing border frame around active workplane
    const borderPts = [
      new THREE.Vector3(-120, 0.08, -120),
      new THREE.Vector3(120, 0.08, -120),
      new THREE.Vector3(120, 0.08, 120),
      new THREE.Vector3(-120, 0.08, 120),
    ];
    const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPts);
    const borderMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
    });
    this.borderFrame = new THREE.LineLoop(borderGeo, borderMat);
    this.group.add(this.borderFrame);

    // Subtle translucent plane fill
    const planeGeo = new THREE.PlaneGeometry(240, 240);
    planeGeo.rotateX(-Math.PI / 2);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.045,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.planeMesh = new THREE.Mesh(planeGeo, planeMat);
    this.group.add(this.planeMesh);

    // Normal indicator arrow at center
    this.normalArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
      18,
      0x38bdf8,
      4,
      2.5
    );
    this.group.add(this.normalArrow);

    this.scene.add(this.group);
    this.syncVisual();
  }

  setMode(mode) {
    this.mode = mode;
    if (mode !== 'auto') {
      this.activeKey = mode;
    }
    this.surfaceLock = null;
    this.syncVisual();
  }

  setDepthOffset(offsetMm) {
    this.depthOffset = Math.max(-150, Math.min(150, offsetMm));
    this.syncVisual();
  }

  /**
   * Aligns the active workplane depth offset so the plane passes precisely through `worldPoint`.
   */
  alignDepthToPoint(worldPoint) {
    this.surfaceLock = null;
    const preset = PLANE_PRESETS[this.activeKey] || PLANE_PRESETS.XZ;
    this.depthOffset = Math.round(computeAlignedPlaneOffset(worldPoint, preset.normal) * 1000) / 1000;
    this.syncVisual();
    return this.getActivePlane(true);
  }

  clearSurfaceLock() {
    this.surfaceLock = null;
    this.syncVisual();
  }

  lockToSurface(hitPoint, worldNormal) {
    const n = worldNormal.clone().normalize();
    const ref = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(ref, n).normalize();
    const v = new THREE.Vector3().crossVectors(n, u).normalize();
    this.surfaceLock = {
      origin: hitPoint.clone(),
      uAxis: u,
      vAxis: v,
      normal: n,
      label: 'Surface',
    };
    this.syncVisual();
    return this.getActivePlane();
  }

  updateFromCamera(camera) {
    if (this.mode !== 'auto' || this.surfaceLock) return false;
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const nextKey = pickAutoPlaneWithHysteresis(dir, this.activeKey, 12);

    if (nextKey !== this.activeKey) {
      this.activeKey = nextKey;
      this.syncVisual();
      return true;
    }
    return false;
  }

  getActivePlane(includeDepthOffset = true) {
    if (this.surfaceLock) {
      return {
        origin: this.surfaceLock.origin.clone(),
        uAxis: this.surfaceLock.uAxis.clone(),
        vAxis: this.surfaceLock.vAxis.clone(),
        normal: this.surfaceLock.normal.clone(),
        label: 'Surface',
      };
    }

    const preset = PLANE_PRESETS[this.activeKey] || PLANE_PRESETS.XZ;
    const normal = preset.normal.clone();
    const origin = includeDepthOffset
      ? normal.clone().multiplyScalar(this.depthOffset)
      : new THREE.Vector3(0, 0, 0);
    const display = PLANE_DISPLAY_NAMES[preset.label] || preset.label;
    return {
      origin,
      uAxis: preset.uAxis.clone(),
      vAxis: preset.vAxis.clone(),
      normal,
      label: this.mode === 'auto' ? `Auto · ${display}` : display,
    };
  }

  getThreePlane(planeDef = null) {
    const p = planeDef || this.getActivePlane();
    return new THREE.Plane().setFromNormalAndCoplanarPoint(p.normal, p.origin);
  }

  projectPointTo2D(worldPt, planeDef) {
    const d = new THREE.Vector3().subVectors(worldPt, planeDef.origin);
    return {
      x: d.dot(planeDef.uAxis),
      y: d.dot(planeDef.vAxis),
    };
  }

  syncVisual() {
    const p = this.getActivePlane();
    this.group.position.copy(p.origin);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.normal);
    this.group.quaternion.copy(q);

    // Highlight grid amber when locked to a solid surface, cyan when Auto, blue when manual
    const isSurface = Boolean(this.surfaceLock);
    const color = isSurface ? 0xf59e0b : this.mode === 'auto' ? 0x38bdf8 : 0x3b82f6;
    this.planeMesh.material.color.setHex(color);
    this.planeMesh.material.opacity = isSurface ? 0.09 : 0.045;
    if (this.borderFrame) {
      this.borderFrame.material.color.setHex(color);
    }
  }

  dispose() {
    this.grid.geometry?.dispose();
    this.grid.material?.dispose();
    this.borderFrame?.geometry?.dispose();
    this.borderFrame?.material?.dispose();
    this.planeMesh.geometry?.dispose();
    this.planeMesh.material?.dispose();
    this.normalArrow.line?.geometry?.dispose();
    this.normalArrow.line?.material?.dispose();
    this.normalArrow.cone?.geometry?.dispose();
    this.normalArrow.cone?.material?.dispose();
    this.scene.remove(this.group);
  }
}
