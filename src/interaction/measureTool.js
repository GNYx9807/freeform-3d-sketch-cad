import * as THREE from 'three';

/**
 * Interactive 3D two-point measurement ruler with vertex snapping and projected DOM label.
 */
export class MeasureTool {
  constructor(scene, camera, labelEl) {
    this.scene = scene;
    this.camera = camera;
    this.labelEl = labelEl;

    this.group = new THREE.Group();
    this.group.name = 'MeasureToolGroup';

    const markerGeo = new THREE.SphereGeometry(1.4, 14, 14);
    const markerMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false });
    this.markerA = new THREE.Mesh(markerGeo, markerMat);
    this.markerB = new THREE.Mesh(markerGeo, markerMat);
    this.markerA.renderOrder = 999;
    this.markerB.renderOrder = 999;
    this.markerA.visible = false;
    this.markerB.visible = false;

    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false });
    this.line = new THREE.Line(lineGeo, lineMat);
    this.line.renderOrder = 998;
    this.line.visible = false;

    this.group.add(this.markerA, this.markerB, this.line);
    this.scene.add(this.group);

    this.pointA = null;
    this.pointB = null;
    this.midpoint = new THREE.Vector3();
    this.projected = new THREE.Vector3();
  }

  /**
   * Finds the nearest triangle vertex on the hit mesh within `snapMm`, else returns hitPoint.
   */
  snapToNearestVertex(hit, snapMm = 3.0) {
    if (!hit || !hit.face || !hit.object?.geometry) return hit.point.clone();
    const pos = hit.object.geometry.getAttribute('position');
    if (!pos) return hit.point.clone();

    const mat = hit.object.matrixWorld;
    const candidates = [hit.face.a, hit.face.b, hit.face.c];
    let bestPt = hit.point.clone();
    let bestDist = snapMm;

    for (const idx of candidates) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, idx).applyMatrix4(mat);
      const d = v.distanceTo(hit.point);
      if (d < bestDist) {
        bestDist = d;
        bestPt = v;
      }
    }
    return bestPt;
  }

  pickPoint(raycaster, solidMeshes, workplane) {
    const hits = solidMeshes.length > 0 ? raycaster.intersectObjects(solidMeshes, false) : [];
    if (hits.length > 0) {
      return this.snapToNearestVertex(hits[0], 3.0);
    }
    const plane = workplane.getThreePlane();
    const pt = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(plane, pt)) {
      return pt;
    }
    return null;
  }

  addPoint(pt) {
    if (!pt) return null;

    if (!this.pointA || (this.pointA && this.pointB)) {
      // Start fresh measurement
      this.pointA = pt.clone();
      this.pointB = null;
      this.markerA.position.copy(this.pointA);
      this.markerA.visible = true;
      this.markerB.visible = false;
      this.line.visible = false;
      if (this.labelEl) this.labelEl.hidden = true;
      return { stage: 'first', pointA: this.pointA.clone() };
    }

    this.pointB = pt.clone();
    this.markerB.position.copy(this.pointB);
    this.markerB.visible = true;

    const attr = this.line.geometry.getAttribute('position');
    attr.setXYZ(0, this.pointA.x, this.pointA.y, this.pointA.z);
    attr.setXYZ(1, this.pointB.x, this.pointB.y, this.pointB.z);
    attr.needsUpdate = true;
    this.line.visible = true;

    const dx = this.pointB.x - this.pointA.x;
    const dy = this.pointB.y - this.pointA.y;
    const dz = this.pointB.z - this.pointA.z;
    const distance = Math.hypot(dx, dy, dz);

    this.midpoint.addVectors(this.pointA, this.pointB).multiplyScalar(0.5);
    if (this.labelEl) {
      const distText = this.labelEl.querySelector('#measure-dist-text');
      const targetInp = this.labelEl.querySelector('#measure-target-mm');
      const msg = `${distance.toFixed(1)} mm  (ΔX ${Math.abs(dx).toFixed(1)} · ΔY ${Math.abs(dy).toFixed(1)} · ΔZ ${Math.abs(dz).toFixed(1)})`;
      if (distText) distText.textContent = msg;
      else this.labelEl.textContent = msg;
      if (targetInp) targetInp.value = distance.toFixed(1);
      this.labelEl.hidden = false;
    }

    return {
      stage: 'complete',
      distance,
      dx,
      dy,
      dz,
      pointA: this.pointA.clone(),
      pointB: this.pointB.clone(),
    };
  }

  updateLabelPosition(canvas) {
    if (!this.labelEl || this.labelEl.hidden || !this.pointA || !this.pointB) return;
    this.projected.copy(this.midpoint).project(this.camera);
    if (this.projected.z > 1) {
      this.labelEl.style.opacity = '0';
      return;
    }
    const w = canvas.clientWidth || canvas.width;
    const h = canvas.clientHeight || canvas.height;
    const x = (this.projected.x * 0.5 + 0.5) * w;
    const y = (-this.projected.y * 0.5 + 0.5) * h;
    this.labelEl.style.opacity = '1';
    this.labelEl.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  }

  clear() {
    this.pointA = null;
    this.pointB = null;
    this.markerA.visible = false;
    this.markerB.visible = false;
    this.line.visible = false;
    if (this.labelEl) this.labelEl.hidden = true;
  }

  dispose() {
    this.clear();
    this.markerA?.geometry?.dispose();
    this.markerA?.material?.dispose();
    this.line?.geometry?.dispose();
    this.line?.material?.dispose();
    this.scene?.remove(this.group);
  }
}
