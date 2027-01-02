import * as THREE from 'three';
import { computeCalibrationScaleFactor } from '../scene/referenceImage.js';
import { createMirroredGeometry } from '../geometry/mirror.js';
import { nextId } from '../core/state.js';

/**
 * Controller for Side-View Knife Slice and Trace Photo + 2-point millimeter calibration.
 */
export class ReferenceAndSliceController {
  constructor(app) {
    this.app = app;
    this.pendingSlice = null;
    this.calPoints = [];
  }

  getSliceTargetSolid() {
    const { state } = this.app;
    const selected = state.selectedIds
      .map((id) => state.solids.get(id))
      .find((s) => s && s.visible);
    if (selected) return selected;
    return Array.from(state.solids.values()).find((s) => s.visible) || null;
  }

  getSliceTargetCenter() {
    const target = this.getSliceTargetSolid();
    if (!target) return this.app.sceneMgr.controls.target.clone();
    target.geometry.computeBoundingBox();
    const bb = target.geometry.boundingBox.clone();
    const mat = new THREE.Matrix4().compose(
      target.position,
      new THREE.Quaternion().setFromEuler(target.rotation),
      target.scale
    );
    bb.applyMatrix4(mat);
    const c = new THREE.Vector3();
    bb.getCenter(c);
    return c;
  }

  async performKnifeSlice(pts2D, viewPlane) {
    const target = this.getSliceTargetSolid();
    if (!target) {
      this.app.ui.showToast('No visible 3D solid to slice.');
      return null;
    }
    try {
      const { sliceSolidWithCurve } = await import('../modeling/sliceTool.js');
      const mat = new THREE.Matrix4().compose(
        target.position,
        new THREE.Quaternion().setFromEuler(target.rotation),
        target.scale
      );
      const res = sliceSolidWithCurve(target.geometry, mat, pts2D, viewPlane);
      if (!res.sliced) {
        this.app.ui.showToast(res.reason || 'Slice line did not split the solid.', res.reverted ? 4500 : 2800);
        return null;
      }

      if (this.pendingSlice) this.resolvePendingSlice('cancel');
      this.pendingSlice = {
        targetId: target.id,
        wasVisible: target.visible,
        ...res,
      };
      target.visible = false;
      this.app.sceneMgr.syncSolids(
        this.app.state.solids,
        this.app.state.selectedIds,
        this.app.state.materialMode,
        this.app.state.transformMode,
        this.app.state.tool
      );
      this.app.sceneMgr.showSlicePreview(res.partA, res.partB, res.smaller);
      const bar = document.getElementById('slice-bar');
      if (bar) bar.hidden = false;
      this.app.ui.showToast('Slice preview ready — choose which side to keep.');
      return res;
    } catch (err) {
      this.app.ui.showToast(`Slice failed: ${err.message}`);
      return null;
    }
  }

  cancelPendingSliceSilent(restoreTargetVisibility = false) {
    if (!this.pendingSlice) return;
    const { targetId, wasVisible, partA, partB } = this.pendingSlice;
    this.pendingSlice = null;
    partA?.dispose();
    partB?.dispose();
    this.app.sceneMgr.clearSlicePreview();
    const bar = document.getElementById('slice-bar');
    if (bar) bar.hidden = true;
    if (restoreTargetVisibility) {
      const target = this.app.state.solids.get(targetId);
      if (target) target.visible = wasVisible;
    }
  }

  resolvePendingSlice(choice) {
    if (!this.pendingSlice) return;
    const { targetId, wasVisible, partA, partB } = this.pendingSlice;
    this.pendingSlice = null;
    this.app.sceneMgr.clearSlicePreview();
    const bar = document.getElementById('slice-bar');
    if (bar) bar.hidden = true;

    const { state } = this.app;
    const target = state.solids.get(targetId);
    if (choice === 'cancel' || !target) {
      partA?.dispose();
      partB?.dispose();
      if (target) target.visible = wasVisible;
      this.app.refreshUI();
      return;
    }

    const partner = this.app.getActiveMirrorPartner?.(target);
    if (partner) {
      partner.geometry.dispose();
      state.solids.delete(partner.id);
    }

    target.geometry.dispose();
    state.solids.delete(target.id);

    const created = [];
    if (choice === 'dropA') {
      partA.dispose();
      const pairId = partner ? nextId('mpair') : null;
      const kept = this.app.createSolidRecord(`${target.name}`, 'slice', partB, pairId ? { mirrorPairId: pairId } : {});
      state.solids.set(kept.id, kept);
      if (partner) {
        const pGeo = createMirroredGeometry(partB, { x: true, y: false, z: false });
        const pKept = this.app.createSolidRecord(`${partner.name}`, 'slice', pGeo, { mirrorPairId: pairId });
        state.solids.set(pKept.id, pKept);
      }
      created.push(kept.id);
    } else if (choice === 'dropB') {
      partB.dispose();
      const pairId = partner ? nextId('mpair') : null;
      const kept = this.app.createSolidRecord(`${target.name}`, 'slice', partA, pairId ? { mirrorPairId: pairId } : {});
      state.solids.set(kept.id, kept);
      if (partner) {
        const pGeo = createMirroredGeometry(partA, { x: true, y: false, z: false });
        const pKept = this.app.createSolidRecord(`${partner.name}`, 'slice', pGeo, { mirrorPairId: pairId });
        state.solids.set(pKept.id, pKept);
      }
      created.push(kept.id);
    } else {
      const pairA = partner ? nextId('mpair') : null;
      const pairB = partner ? nextId('mpair') : null;
      const a = this.app.createSolidRecord(`${target.name} A`, 'slice', partA, pairA ? { mirrorPairId: pairA } : {});
      const b = this.app.createSolidRecord(`${target.name} B`, 'slice', partB, pairB ? { mirrorPairId: pairB } : {});
      state.solids.set(a.id, a);
      state.solids.set(b.id, b);
      if (partner) {
        const pA = this.app.createSolidRecord(`${partner.name} A`, 'slice', createMirroredGeometry(partA, { x: true, y: false, z: false }), { mirrorPairId: pairA });
        const pB = this.app.createSolidRecord(`${partner.name} B`, 'slice', createMirroredGeometry(partB, { x: true, y: false, z: false }), { mirrorPairId: pairB });
        state.solids.set(pA.id, pA);
        state.solids.set(pB.id, pB);
      }
      created.push(a.id, b.id);
    }

    state.selectedIds = created;
    state.tool = 'select';
    state.pushHistory();
    this.app.refreshUI();
    this.app.ui.showToast(choice === 'keepBoth' ? 'Solid split into two watertight parts.' : 'Slice applied.');
  }

  async loadReferenceImageFile(file) {
    try {
      const plane = this.app.sceneMgr.workplane.getActivePlane(true);
      await this.app.sceneMgr.refImage.loadFromFile(file, plane);
      const bar = document.getElementById('ref-image-bar');
      if (bar) bar.hidden = false;
      this.app.sceneMgr.requestRender();
      this.app.ui.showToast('Trace photo added — use Calibrate (2 pts) to scale in mm.');
    } catch (err) {
      this.app.ui.showToast(`Could not load photo: ${err.message}`);
    }
  }

  loadReferenceImageElement(img) {
    const plane = this.app.sceneMgr.workplane.getActivePlane(true);
    const info = this.app.sceneMgr.refImage.loadFromImageElement(img, plane);
    const bar = document.getElementById('ref-image-bar');
    if (bar) bar.hidden = false;
    this.app.sceneMgr.requestRender();
    return info;
  }

  setReferenceImageOpacity(opacity) {
    this.app.sceneMgr.refImage.setOpacity(opacity);
    this.app.sceneMgr.requestRender();
  }

  toggleReferenceImageVisible() {
    const next = !this.app.sceneMgr.refImage.visible;
    this.app.sceneMgr.refImage.setVisible(next);
    this.app.sceneMgr.requestRender();
    return next;
  }

  removeReferenceImage() {
    this.cancelReferenceCalibration();
    this.app.sceneMgr.refImage.clear();
    const bar = document.getElementById('ref-image-bar');
    if (bar) bar.hidden = true;
    this.app.sceneMgr.requestRender();
    this.app.ui.showToast('Trace photo removed.');
  }

  startReferenceCalibration() {
    if (!this.app.sceneMgr.refImage.hasImage()) return;
    this.calPoints = [];
    this.app.state.tool = 'calibrateImage';
    this.app.refreshUI();
    this.app.ui.showToast('Click the first known point on the photo.');
  }

  pickCalibrationPoint(ndc) {
    const { sceneMgr } = this.app;
    const plane = sceneMgr.refImage.plane || sceneMgr.workplane.getActivePlane(true);
    sceneMgr.raycaster.setFromCamera(ndc, sceneMgr.camera);
    const threePlane = new THREE.Plane().setFromNormalAndCoplanarPoint(plane.normal, plane.origin);
    const pt = new THREE.Vector3();
    if (!sceneMgr.raycaster.ray.intersectPlane(threePlane, pt)) return;

    this.calPoints.push(pt);
    if (this.calPoints.length === 1) {
      this.app.ui.showToast('First point set. Now click the second known point.');
      return;
    }

    const pop = document.getElementById('ref-cal-popover');
    if (pop) pop.hidden = false;
    const inp = document.getElementById('ref-cal-mm');
    if (inp && this.app.numpad?.isTouchMode?.()) {
      this.app.numpad.openFor(inp);
    } else if (inp) {
      inp.focus();
      inp.select();
    }
    this.app.ui.showToast('Enter the real distance in mm between the two points.');
  }

  applyReferenceCalibration(targetMm) {
    if (this.calPoints.length < 2) return null;
    const res = computeCalibrationScaleFactor(this.calPoints[0], this.calPoints[1], targetMm);
    if (!res.valid) {
      this.app.ui.showToast('Invalid calibration points or distance.');
      return null;
    }
    this.app.sceneMgr.refImage.applyScaleFactor(res.scaleFactor);
    this.cancelReferenceCalibration();
    this.app.state.tool = 'sketch';
    this.app.refreshUI();
    this.app.sceneMgr.requestRender();
    this.app.ui.showToast(`Photo calibrated to ${targetMm} mm (×${res.scaleFactor.toFixed(2)}).`);
    return res;
  }

  cancelReferenceCalibration() {
    this.calPoints = [];
    const pop = document.getElementById('ref-cal-popover');
    if (pop) pop.hidden = true;
    if (this.app.state.tool === 'calibrateImage') {
      this.app.state.tool = 'sketch';
      this.app.refreshUI();
    }
  }
}
