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
 * Picks the dominant auto-plane with angular hysteresis (default ±12° around 45°),
 * preventing XZ <-> XY <-> YZ flickering when orbiting near diagonal angles.
 */
export function pickAutoPlaneWithHysteresis(cameraDir, currentKey = 'XZ', hysteresisDeg = 12) {
  const ax = Math.abs(cameraDir.x);
  const ay = Math.abs(cameraDir.y);
  const az = Math.abs(cameraDir.z);

  const scores = { XZ: ay, XY: az, YZ: ax };
  let bestKey = 'XZ';
  if (ay >= ax && ay >= az) bestKey = 'XZ';
  else if (az >= ax && az >= ay) bestKey = 'XY';
  else bestKey = 'YZ';

  if (bestKey === currentKey) return currentKey;

  const curVal = scores[currentKey] ?? 0;
  const bestVal = scores[bestKey] ?? 0;
  const angleDeg = (Math.atan2(bestVal, Math.max(curVal, 1e-6)) * 180) / Math.PI;
  return angleDeg > 45 + hysteresisDeg ? bestKey : currentKey;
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
    this.mode = 'XZ'; // Default fixed floor plane ('XZ' | 'XY' | 'YZ' | 'auto')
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
      origin: hitPoint.clone().addScaledVector(n, 0.05),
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
    return {
      origin,
      uAxis: preset.uAxis.clone(),
      vAxis: preset.vAxis.clone(),
      normal,
      label: this.mode === 'auto' ? `Auto (${preset.label})` : preset.label,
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

    // Highlight grid amber when locked to a solid surface
    const isSurface = Boolean(this.surfaceLock);
    this.planeMesh.material.color.setHex(isSurface ? 0xf59e0b : 0x3b82f6);
    this.planeMesh.material.opacity = isSurface ? 0.09 : 0.045;
  }
}
