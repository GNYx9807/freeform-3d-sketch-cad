import * as THREE from 'three';

const VIEW_FACE_DEFS = {
  FRONT:  { dir: [0, 0, 1],  up: [0, 1, 0],  planeMode: 'XY' },
  BACK:   { dir: [0, 0, -1], up: [0, 1, 0],  planeMode: 'XY' },
  RIGHT:  { dir: [1, 0, 0],  up: [0, 1, 0],  planeMode: 'YZ' },
  LEFT:   { dir: [-1, 0, 0], up: [0, 1, 0],  planeMode: 'YZ' },
  TOP:    { dir: [0, 1, 0],  up: [0, 0, -1], planeMode: 'XZ' },
  BOTTOM: { dir: [0, -1, 0], up: [0, 0, 1],  planeMode: 'XZ' },
};

const ADJACENT_FACE_MAP = {
  FRONT:  { up: 'TOP',   down: 'BOTTOM', right: 'RIGHT', left: 'LEFT' },
  BACK:   { up: 'TOP',   down: 'BOTTOM', right: 'LEFT',  left: 'RIGHT' },
  RIGHT:  { up: 'TOP',   down: 'BOTTOM', right: 'BACK',  left: 'FRONT' },
  LEFT:   { up: 'TOP',   down: 'BOTTOM', right: 'FRONT', left: 'BACK' },
  TOP:    { up: 'BACK',  down: 'FRONT',  right: 'RIGHT', left: 'LEFT' },
  BOTTOM: { up: 'FRONT', down: 'BACK',   right: 'RIGHT', left: 'LEFT' },
};

/**
 * Pure helper: returns the adjacent 90° ViewCube face & matching workplane mode
 * when stepping `up | down | left | right` from `currentFace`.
 */
export function getAdjacentViewCubeFace(currentFace, direction) {
  const key = String(currentFace || 'FRONT').toUpperCase();
  const dir = String(direction || '').toLowerCase();
  const table = ADJACENT_FACE_MAP[key] || ADJACENT_FACE_MAP.FRONT;
  const nextFace = table[dir] || 'FRONT';
  const def = VIEW_FACE_DEFS[nextFace] || VIEW_FACE_DEFS.FRONT;
  return { face: nextFace, planeMode: def.planeMode };
}

/**
 * Pure helper: detects which canonical ViewCube face the camera is closest to looking from.
 */
export function getNearestViewCubeFace(cameraPos, target = new THREE.Vector3(0, 12, 0)) {
  if (!cameraPos) return 'FRONT';
  const dir = new THREE.Vector3().subVectors(cameraPos, target);
  if (dir.lengthSq() < 1e-8) return 'FRONT';
  dir.normalize();
  let bestFace = 'FRONT';
  let bestDot = -Infinity;
  for (const [face, def] of Object.entries(VIEW_FACE_DEFS)) {
    const dot = dir.x * def.dir[0] + dir.y * def.dir[1] + dir.z * def.dir[2];
    if (dot > bestDot) {
      bestDot = dot;
      bestFace = face;
    }
  }
  return bestFace;
}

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
    this.sceneEl = rootEl?.querySelector('.viewcube-scene') || null;
    this._mat = new THREE.Matrix4();
    this.activeFace = 'FRONT';

    this._dragPointerId = null;
    this._dragStart = null;
    this._dragLast = null;
    this._didDrag = false;

    if (!this.root) return;

    this._onRootDown = (e) => {
      e.stopPropagation();
      if (this._dragPointerId !== null) return;
      if (this.sceneEl && this.sceneEl.contains(e.target)) {
        this._dragPointerId = e.pointerId;
        this._dragStart = { x: e.clientX, y: e.clientY };
        this._dragLast = { x: e.clientX, y: e.clientY };
        this._didDrag = false;
      }
    };
    this.root.addEventListener('pointerdown', this._onRootDown);

    this._onWindowMove = (e) => {
      if (this._dragPointerId === null || e.pointerId !== this._dragPointerId) return;
      const totalDist = Math.hypot(e.clientX - this._dragStart.x, e.clientY - this._dragStart.y);
      if (totalDist >= 6) {
        this._didDrag = true;
      }
      if (this._didDrag) {
        const dx = e.clientX - this._dragLast.x;
        const dy = e.clientY - this._dragLast.y;
        this._dragLast = { x: e.clientX, y: e.clientY };
        this.cb.onDragOrbit?.(dx, dy);
      }
    };

    this._onWindowEnd = (e) => {
      if (this._dragPointerId === null || e.pointerId !== this._dragPointerId) return;
      this._dragPointerId = null;
      if (this._didDrag) {
        // If pointer ended outside the widget or was cancelled, no trailing `click` will fire on root;
        // reset `_didDrag` so the next button tap (3D / Fit / arrows) is never swallowed!
        const insideRoot = typeof Node !== 'undefined' && e.target instanceof Node && this.root.contains(e.target);
        if (e.type === 'pointercancel' || !insideRoot) {
          this._didDrag = false;
        } else {
          setTimeout(() => { this._didDrag = false; }, 0);
        }
      }
    };
    window.addEventListener('pointermove', this._onWindowMove);
    window.addEventListener('pointerup', this._onWindowEnd);
    window.addEventListener('pointercancel', this._onWindowEnd);

    this._onRootClick = (e) => {
      e.stopPropagation();
      if (this._didDrag) {
        this._didDrag = false;
        return;
      }
      const arrowBtn = e.target.closest('[data-vc-dir]');
      if (arrowBtn) {
        const curFace = this.cb.getCurrentFace?.() || this.activeFace;
        const next = getAdjacentViewCubeFace(curFace, arrowBtn.dataset.vcDir);
        this.activeFace = next.face;
        this.cb.onSelectFace?.(next.face);
        return;
      }
      const faceBtn = e.target.closest('[data-view-face]');
      if (faceBtn) {
        this.activeFace = faceBtn.dataset.viewFace;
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
    };
    this.root.addEventListener('click', this._onRootClick);
  }

  dispose() {
    if (this._onWindowMove) window.removeEventListener('pointermove', this._onWindowMove);
    if (this._onWindowEnd) {
      window.removeEventListener('pointerup', this._onWindowEnd);
      window.removeEventListener('pointercancel', this._onWindowEnd);
    }
    if (this.root) {
      if (this._onRootDown) this.root.removeEventListener('pointerdown', this._onRootDown);
      if (this._onRootClick) this.root.removeEventListener('click', this._onRootClick);
    }
    this._dragPointerId = null;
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
