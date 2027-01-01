import * as THREE from 'three';

/**
 * Pure math helper: computes uniform scale multiplier so distance between two calibrated
 * points becomes exactly `targetMm`.
 */
export function computeCalibrationScaleFactor(pointA, pointB, targetMm) {
  const a = pointA instanceof THREE.Vector3 ? pointA : new THREE.Vector3(pointA.x, pointA.y, pointA.z);
  const b = pointB instanceof THREE.Vector3 ? pointB : new THREE.Vector3(pointB.x, pointB.y, pointB.z);
  const currentDist = a.distanceTo(b);
  if (!Number.isFinite(targetMm) || targetMm <= 0.1 || !Number.isFinite(currentDist) || currentDist < 1e-4) {
    return { valid: false, reason: 'Invalid calibration points or target distance.' };
  }
  return {
    valid: true,
    currentDist,
    targetMm,
    scaleFactor: targetMm / currentDist,
  };
}

/**
 * Downscales large phone/tablet photos onto an offscreen canvas (max side <= 1600 px)
 * before creating a WebGL texture to protect tablet VRAM.
 */
export function downscaleImageToCanvas(img, maxSide = 1600) {
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

/**
 * Manages a single translucent reference photo plane on the active workplane
 * for tracing real-world parts with 2-point millimeter calibration.
 */
export class ReferenceImageManager {
  constructor(scene) {
    this.scene = scene;
    this.mesh = null;
    this.texture = null;
    this.opacity = 0.45;
    this.visible = true;
    this.widthMm = 120;
    this.heightMm = 90;
    this.plane = null;
  }

  hasImage() {
    return Boolean(this.mesh);
  }

  loadFromImageElement(img, planeDef) {
    this.clear();
    const canvas = downscaleImageToCanvas(img, 1600);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;

    const aspect = canvas.height / Math.max(1, canvas.width);
    this.widthMm = 120;
    this.heightMm = 120 * aspect;
    this.plane = {
      origin: planeDef.origin.clone(),
      uAxis: planeDef.uAxis.clone().normalize(),
      vAxis: planeDef.vAxis.clone().normalize(),
      normal: planeDef.normal.clone().normalize(),
    };

    const geo = new THREE.PlaneGeometry(this.widthMm, this.heightMm);
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: this.opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'ReferenceTraceImage';
    mesh.renderOrder = -1;

    const basis = new THREE.Matrix4().makeBasis(this.plane.uAxis, this.plane.vAxis, this.plane.normal);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.position.copy(this.plane.origin).addScaledVector(this.plane.normal, -0.15);
    mesh.visible = this.visible;

    this.texture = texture;
    this.mesh = mesh;
    this.scene.add(mesh);
    return { widthMm: this.widthMm, heightMm: this.heightMm };
  }

  async loadFromFile(file, planeDef) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image file.'));
        el.src = url;
      });
      return this.loadFromImageElement(img, planeDef);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  setOpacity(value) {
    this.opacity = Math.max(0.15, Math.min(0.9, value));
    if (this.mesh?.material) {
      this.mesh.material.opacity = this.opacity;
      this.mesh.material.needsUpdate = true;
    }
  }

  setVisible(bool) {
    this.visible = Boolean(bool);
    if (this.mesh) this.mesh.visible = this.visible;
  }

  applyScaleFactor(factor) {
    if (!this.mesh || !Number.isFinite(factor) || factor <= 0.01) return false;
    this.widthMm = Math.max(5, Math.min(2000, this.widthMm * factor));
    this.heightMm = Math.max(5, Math.min(2000, this.heightMm * factor));
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.PlaneGeometry(this.widthMm, this.heightMm);
    return { widthMm: this.widthMm, heightMm: this.heightMm };
  }

  clear() {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry?.dispose();
      this.mesh.material?.dispose();
      this.mesh = null;
    }
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
    this.plane = null;
  }
}
