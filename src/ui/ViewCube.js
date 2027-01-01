import * as THREE from 'three';

const VIEW_FACE_DEFS = {
  FRONT:  { dir: [0, 0, 1],  up: [0, 1, 0],  planeMode: 'XY' },
  BACK:   { dir: [0, 0, -1], up: [0, 1, 0],  planeMode: 'XY' },
  RIGHT:  { dir: [1, 0, 0],  up: [0, 1, 0],  planeMode: 'YZ' },
  LEFT:   { dir: [-1, 0, 0], up: [0, 1, 0],  planeMode: 'YZ' },
  TOP:    { dir: [0, 1, 0],  up: [0, 0, -1], planeMode: 'XZ' },
  BOTTOM: { dir: [0, -1, 0], up: [0, 0, 1],  planeMode: 'XZ' },
};

/**
 * Pure helper: computes perpendicular camera pose & matching workplane for any ViewCube face
 * (`FRONT`, `BACK`, `RIGHT`, `LEFT`, `TOP`, `BOTTOM`) or `'ISO'` for 3D home view.
 */
export function getViewCubePose(face, target = new THREE.Vector3(0, 12, 0), distance = 160) {
  const t = target instanceof THREE.Vector3 ? target.clone() : new THREE.Vector3(target.x, target.y, target.z);
  const d = Math.max(60, distance || 160);

  if (face === 'ISO' || face === '3D') {
    const dir = new THREE.Vector3(115, 83, 130).normalize();
    const position = t.clone().addScaledVector(dir, d);
    return {
      face: 'ISO',
      position,
      target: t,
      up: new THREE.Vector3(0, 1, 0),
      lookDir: new THREE.Vector3().subVectors(t, position).normalize(),
      planeMode: 'auto',
    };
  }

  const key = String(face || 'FRONT').toUpperCase();
  const def = VIEW_FACE_DEFS[key] || VIEW_FACE_DEFS.FRONT;
  const normal = new THREE.Vector3(...def.dir).normalize();
  const position = t.clone().addScaledVector(normal, d);
  return {
    face: key,
    position,
    target: t,
    up: new THREE.Vector3(...def.up).normalize(),
    lookDir: normal.clone().negate(),
    planeMode: def.planeMode,
  };
}

/**
 * Pure helper: computes a smooth Zoom-to-Fit camera pose framing a 3D bounding box
 * while preserving the current camera viewing angle.
 */
export function computeZoomToFitPose(box, currentCameraPos, currentTarget, fovDeg = 42, padding = 1.45) {
  if (!box || box.isEmpty()) {
    return getViewCubePose('ISO', new THREE.Vector3(0, 12, 0), 160);
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(8, size.length() * 0.5);
  const halfFovRad = ((fovDeg * 0.5) * Math.PI) / 180;
  const distance = Math.max(45, Math.min(900, (radius / Math.max(0.1, Math.sin(halfFovRad))) * padding));

  const dir = new THREE.Vector3();
  if (currentCameraPos && currentTarget) {
    dir.subVectors(currentCameraPos, currentTarget);
  }
  if (dir.lengthSq() < 1e-6) {
    dir.set(115, 83, 130);
  }
  dir.normalize();
  const position = center.clone().addScaledVector(dir, distance);
  return {
    position,
    target: center,
    distance,
  };
}

/**
 * Zero-WebGL-context CSS 3D Interactive ViewCube synced in real time with the main Three.js camera.
 * Clicking any face snaps smoothly to a flat 90° view and locks the matching workplane;
 * clicking the `3D` button returns smoothly to a comfortable 3D isometric orbit view.
 */
export class ViewCubeController {
  constructor(rootEl, callbacks) {
    this.root = rootEl;
    this.cb = callbacks || {};
    this.cubeEl = rootEl?.querySelector('.viewcube-cube') || null;
    this._mat = new THREE.Matrix4();

    if (!this.root) return;
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.root.addEventListener('click', (e) => {
      e.stopPropagation();
      const faceBtn = e.target.closest('[data-view-face]');
      if (faceBtn) {
        this.cb.onSelectFace?.(faceBtn.dataset.viewFace);
        return;
      }
      if (e.target.closest('#btn-viewcube-3d')) {
        this.cb.onSelectFace?.('ISO');
        return;
      }
      if (e.target.closest('#btn-viewcube-fit')) {
        this.cb.onFitView?.();
      }
    });
  }

  /**
   * Syncs the CSS 3D cube transform to match `camera`'s current world orientation.
   */
  syncFromCamera(camera) {
    if (!this.cubeEl || !camera) return;
    camera.updateMatrixWorld();
    this._mat.extractRotation(camera.matrixWorldInverse);
    const e = this._mat.elements;
    // Flip Y for CSS 3D coordinate system (+Y down vs Three.js +Y up)
    const m = [
      e[0], -e[1], e[2], 0,
      -e[4], e[5], -e[6], 0,
      e[8], -e[9], e[10], 0,
      0, 0, 0, 1,
    ];
    this.cubeEl.style.transform = `translateZ(-36px) matrix3d(${m.map((v) => v.toFixed(5)).join(',')})`;
  }
}
