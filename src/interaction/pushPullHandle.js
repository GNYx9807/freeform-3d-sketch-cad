import * as THREE from 'three';
import { plane2DTo3D } from '../geometry/manifold.js';
import { createExtrudeGeometry } from '../geometry/extrude.js';

/**
 * Interactive 3D Push/Pull arrow handle displayed at the center of a selected closed sketch.
 * Dragging along the sketch normal previews a live extrusion or cut before committing.
 */
export class PushPullHandle {
  constructor(scene, camera, callbacks) {
    this.scene = scene;
    this.camera = camera;
    this.cb = callbacks;

    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.name = 'PushPullHandle';

    const shaftGeo = new THREE.CylinderGeometry(0.9, 0.9, 18, 12);
    shaftGeo.translate(0, 9, 0);
    const coneGeo = new THREE.ConeGeometry(3.2, 7.5, 16);
    coneGeo.translate(0, 20, 0);
    const matPos = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      roughness: 0.3,
    });
    this.arrowMesh = new THREE.Group();
    const shaft = new THREE.Mesh(shaftGeo, matPos);
    const cone = new THREE.Mesh(coneGeo, matPos);
    shaft.userData.isPushPullHandle = true;
    cone.userData.isPushPullHandle = true;
    this.arrowMesh.add(shaft, cone);
    this.group.add(this.arrowMesh);

    this.previewMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.45,
        roughness: 0.35,
      })
    );
    this.previewMesh.visible = false;
    this.scene.add(this.previewMesh);
    this.scene.add(this.group);

    this.sketch = null;
    this.dragging = false;
    this.dragPlane = new THREE.Plane();
    this.dragStartProj = 0;
    this.currentHeight = 0;
    this.raycaster = new THREE.Raycaster();
    this.originWorld = new THREE.Vector3();
    this.normalWorld = new THREE.Vector3(0, 1, 0);
  }

  attachToSketch(sketch) {
    this.sketch = sketch;
    if (!sketch || !sketch.closed || !sketch.visible) {
      this.group.visible = false;
      this.previewMesh.visible = false;
      return;
    }

    const pts = sketch.mode === 'raw' ? sketch.rawPoints : sketch.points;
    if (!pts || pts.length < 3) {
      this.group.visible = false;
      return;
    }

    let cx = 0, cy = 0;
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= pts.length;
    cy /= pts.length;

    this.originWorld.copy(plane2DTo3D({ x: cx, y: cy }, sketch.plane));
    this.normalWorld.copy(sketch.plane.normal).normalize();

    this.group.position.copy(this.originWorld);
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.normalWorld);
    this.group.visible = true;
  }

  onPointerDown(ndc) {
    if (!this.group.visible || !this.sketch) return false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.arrowMesh.children, false);
    if (hits.length === 0) return false;

    // Build a drag plane containing the sketch normal and facing the camera
    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    const tangent = new THREE.Vector3().crossVectors(this.normalWorld, camDir);
    if (tangent.lengthSq() < 1e-4) {
      tangent.set(1, 0, 0);
    }
    const planeNormal = new THREE.Vector3().crossVectors(tangent, this.normalWorld).normalize();
    this.dragPlane.setFromNormalAndCoplanarPoint(planeNormal, this.originWorld);

    const hitPt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) return false;

    this.dragging = true;
    this.dragStartProj = new THREE.Vector3().subVectors(hitPt, this.originWorld).dot(this.normalWorld);
    this.currentHeight = 0;
    return true;
  }

  onPointerMove(ndc) {
    if (!this.dragging || !this.sketch) return false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const hitPt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) return true;

    const proj = new THREE.Vector3().subVectors(hitPt, this.originWorld).dot(this.normalWorld);
    const rawH = proj - this.dragStartProj;
    this.currentHeight = Math.round(rawH);

    if (Math.abs(this.currentHeight) >= 1) {
      try {
        const pts = this.sketch.mode === 'raw' ? this.sketch.rawPoints : this.sketch.points;
        const geo = createExtrudeGeometry(pts, this.sketch.plane, { height: this.currentHeight, bevel: 0 });
        this.previewMesh.geometry.dispose();
        this.previewMesh.geometry = geo;
        this.previewMesh.material.color.setHex(this.currentHeight < 0 ? 0xf87171 : 0x38bdf8);
        this.previewMesh.visible = true;
      } catch {
        this.previewMesh.visible = false;
      }
    } else {
      this.previewMesh.visible = false;
    }
    return true;
  }

  onPointerUp() {
    if (!this.dragging) return false;
    this.dragging = false;
    this.previewMesh.visible = false;

    if (Math.abs(this.currentHeight) >= 1 && this.sketch) {
      const h = this.currentHeight;
      const sketch = this.sketch;
      this.currentHeight = 0;
      this.cb.onCommit(sketch, h);
    }
    return true;
  }
}
