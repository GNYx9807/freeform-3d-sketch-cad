import * as THREE from 'three';
import { plane2DTo3D } from '../geometry/manifold.js';
import { deserializePlane } from '../core/state.js';
import { createExtrudeGeometry } from '../geometry/extrude.js';

/**
 * Pure helper: computes world-space Push/Pull arrow origin and normal for an autoSolid or ribbon solid.
 */
export function computeSolidPushPullAnchor(solid) {
  if (!solid || !solid.meta) return null;
  const st = solid.meta.sourceType;
  if (st !== 'autoSolid' && st !== 'ribbon') return null;

  const plane = deserializePlane(solid.meta.plane);
  const normalWorld = plane.normal.clone().normalize();
  const baseOrigin = new THREE.Vector3();

  if (st === 'autoSolid' && Array.isArray(solid.meta.points2D) && solid.meta.points2D.length >= 3) {
    let cx = 0;
    let cy = 0;
    for (const p of solid.meta.points2D) {
      cx += p.x;
      cy += p.y;
    }
    cx /= solid.meta.points2D.length;
    cy /= solid.meta.points2D.length;
    const h = Number.isFinite(solid.meta.height) ? solid.meta.height : 6;
    baseOrigin.copy(plane2DTo3D({ x: cx, y: cy }, plane)).addScaledVector(normalWorld, h);
    return { originWorld: baseOrigin, normalWorld, kind: 'autoSolid', value: h };
  }

  if (st === 'ribbon' && Array.isArray(solid.meta.points3D) && solid.meta.points3D.length >= 2) {
    for (const p of solid.meta.points3D) {
      baseOrigin.x += p[0];
      baseOrigin.y += p[1];
      baseOrigin.z += p[2];
    }
    baseOrigin.divideScalar(solid.meta.points3D.length);
    const t = Number.isFinite(solid.meta.thickness) ? solid.meta.thickness : 4;
    const w = Number.isFinite(solid.meta.width) ? solid.meta.width : 4;
    baseOrigin.addScaledVector(normalWorld, t * 0.5);
    return { originWorld: baseOrigin, normalWorld, kind: 'ribbon', width: w, thickness: t, value: t };
  }

  return null;
}

/**
 * Unified 3D Push/Pull arrow gizmo with floating clickable thickness badge (#pushpull-dim-badge).
 * Works on both:
 *  - Selected closed sketches (classic Tel mode: drag to extrude/cut)
 *  - Selected Auto-Solid / Ribbon solids (drag to resize thickness, push negative to CSG subtract from host,
 *    or click badge to type exact mm via #floating-numpad).
 */
export class PushPullGizmo {
  constructor(scene, camera, canvas, callbacks) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;
    this.cb = callbacks;
    this.badgeEl = document.getElementById('pushpull-dim-badge');

    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.name = 'PushPullGizmo';

    const shaftGeo = new THREE.CylinderGeometry(0.95, 0.95, 18, 12);
    shaftGeo.translate(0, 9, 0);
    const coneGeo = new THREE.ConeGeometry(3.4, 7.8, 16);
    coneGeo.translate(0, 20, 0);
    const matPos = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      roughness: 0.3,
    });
    this.arrowMesh = new THREE.Group();
    this.shaft = new THREE.Mesh(shaftGeo, matPos);
    this.cone = new THREE.Mesh(coneGeo, matPos);
    this.shaft.userData.isPushPullHandle = true;
    this.cone.userData.isPushPullHandle = true;
    this.arrowMesh.add(this.shaft, this.cone);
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
    this.solid = null;
    this.liveSession = null;
    this.mode = null; // 'sketch' | 'autoSolid' | 'ribbon' | 'liveSession'
    this.dragging = false;
    this.editing = false;
    this.dragPlane = new THREE.Plane();
    this.dragStartProj = 0;
    this.baseValue = 0;
    this.currentValue = 0;
    this.raycaster = new THREE.Raycaster();
    this.originWorld = new THREE.Vector3();
    this.normalWorld = new THREE.Vector3(0, 1, 0);
    this.tipWorld = new THREE.Vector3();
    this.projected = new THREE.Vector3();

    if (this.badgeEl) {
      this.badgeEl.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.badgeEl.addEventListener('click', (e) => {
        if (this.editing || (!this.solid && !this.liveSession)) return;
        e.stopPropagation();
        this.openEditor();
      });
    }
  }

  attachToLiveSession(session) {
    if (this.dragging) return;
    if (this.editing && this.liveSession === session) return;
    this.editing = false;
    this.sketch = null;
    this.solid = null;
    this.liveSession = session || null;

    if (!session || !Array.isArray(session.points2D) || session.points2D.length < 3) {
      this.mode = null;
      this.group.visible = false;
      this.previewMesh.visible = false;
      if (this.badgeEl) this.badgeEl.hidden = true;
      return;
    }

    let cx = 0;
    let cy = 0;
    for (const p of session.points2D) {
      cx += p.x;
      cy += p.y;
    }
    cx /= session.points2D.length;
    cy /= session.points2D.length;

    const normal = session.plane.normal.clone().normalize();
    const isCut = session.mode === 'cut';
    const offset = isCut ? 0 : session.height;
    this.originWorld.copy(plane2DTo3D({ x: cx, y: cy }, session.plane)).addScaledVector(normal, offset);
    this.normalWorld.copy(isCut ? normal.clone().negate() : normal);
    this.mode = 'liveSession';
    this.baseValue = isCut ? session.cutDepth : session.height;
    this.currentValue = this.baseValue;
    this.syncArrowTransform();
    this.renderBadgeText();
  }

  attachToSketch(sketch) {
    if (this.dragging) return;
    this.editing = false;
    this.solid = null;
    this.liveSession = null;
    this.sketch = sketch || null;
    this.mode = sketch ? 'sketch' : null;
    if (this.badgeEl) this.badgeEl.hidden = true;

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

    let cx = 0;
    let cy = 0;
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= pts.length;
    cy /= pts.length;

    this.originWorld.copy(plane2DTo3D({ x: cx, y: cy }, sketch.plane));
    this.normalWorld.copy(sketch.plane.normal).normalize();
    this.syncArrowTransform();
  }

  attachToSolid(solid) {
    if (this.dragging) return;
    if (this.editing && this.solid?.id === solid?.id) return;
    this.editing = false;
    this.sketch = null;
    this.liveSession = null;
    this.solid = solid || null;

    const anchor = solid && solid.visible ? computeSolidPushPullAnchor(solid) : null;
    if (!anchor) {
      this.mode = null;
      this.group.visible = false;
      this.previewMesh.visible = false;
      if (this.badgeEl) this.badgeEl.hidden = true;
      return;
    }

    this.mode = anchor.kind;
    this.originWorld.copy(anchor.originWorld);
    this.normalWorld.copy(anchor.normalWorld);
    this.baseValue = anchor.value;
    this.currentValue = anchor.value;
    this.syncArrowTransform();
    this.renderBadgeText();
  }

  syncArrowTransform() {
    this.group.position.copy(this.originWorld);
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.normalWorld);
    this.group.visible = true;
    this.tipWorld.copy(this.originWorld).addScaledVector(this.normalWorld, 24);
    this.updateBadgePosition();
  }

  renderBadgeText() {
    if (!this.badgeEl || (!this.solid && !this.liveSession) || this.editing) return;
    this.badgeEl.classList.remove('editing');
    if (this.mode === 'liveSession' && this.liveSession) {
      const isCut = this.liveSession.mode === 'cut';
      const val = this.dragging ? this.currentValue : (isCut ? this.liveSession.cutDepth : this.liveSession.height);
      this.badgeEl.textContent = isCut ? `Cut: ${Math.abs(val).toFixed(1)} mm` : `${Math.abs(val).toFixed(1)} mm`;
      this.badgeEl.classList.toggle('is-cut', isCut);
      this.badgeEl.title = isCut ? 'Click to set cut depth (mm)' : 'Click to set height (mm)';
      this.badgeEl.hidden = false;
    } else if (this.mode === 'autoSolid') {
      const h = this.dragging ? this.currentValue : (this.solid.meta.height ?? 6);
      this.badgeEl.textContent = h < 0 ? `Cut: ${h.toFixed(1)} mm` : `${h.toFixed(1)} mm`;
      this.badgeEl.classList.toggle('is-cut', h < 0);
      this.badgeEl.title = 'Click to set thickness (mm)';
      this.badgeEl.hidden = false;
    } else if (this.mode === 'ribbon') {
      const w = this.solid.meta.width ?? 4;
      const t = this.dragging ? this.currentValue : (this.solid.meta.thickness ?? 4);
      this.badgeEl.textContent = `${w.toFixed(1)} × ${t.toFixed(1)} mm`;
      this.badgeEl.classList.remove('is-cut');
      this.badgeEl.title = 'Click to edit width × thickness';
      this.badgeEl.hidden = false;
    } else {
      this.badgeEl.hidden = true;
    }
    this.updateBadgePosition();
  }

  openEditor() {
    if ((!this.solid && !this.liveSession) || !this.badgeEl) return;
    const solid = this.solid;
    const session = this.liveSession;
    this.editing = true;
    this.badgeEl.classList.add('editing');
    this.badgeEl.innerHTML = '';

    const form = document.createElement('form');
    form.className = 'dim-edit-form';

    const input1 = document.createElement('input');
    input1.type = 'number';
    input1.step = '0.5';
    input1.max = '200';
    input1.dataset.numpad = 'true';

    let input2 = null;
    if (this.mode === 'liveSession' && session) {
      const isCut = session.mode === 'cut';
      input1.id = 'pushpull-thickness-input';
      input1.min = '0.5';
      input1.dataset.label = isCut ? 'Cut Depth (mm)' : 'Height (mm)';
      input1.value = String(Number((isCut ? session.cutDepth : session.height).toFixed(1)));
      form.appendChild(input1);
    } else if (this.mode === 'autoSolid') {
      input1.id = 'pushpull-thickness-input';
      input1.min = '-200';
      input1.dataset.allowNegative = 'true';
      input1.dataset.label = 'Thickness (mm)';
      input1.value = String(solid.meta.height ?? 6);
      form.appendChild(input1);
    } else {
      input1.id = 'ribbon-width-input';
      input1.min = '0.6';
      input1.dataset.label = 'Width (mm)';
      input1.value = String(solid.meta.width ?? 4);
      const sep = document.createElement('span');
      sep.textContent = '×';
      input2 = document.createElement('input');
      input2.type = 'number';
      input2.id = 'ribbon-thickness-input';
      input2.step = '0.5';
      input2.min = '0.6';
      input2.max = '200';
      input2.dataset.numpad = 'true';
      input2.dataset.label = 'Thickness (mm)';
      input2.value = String(solid.meta.thickness ?? 4);
      form.append(input1, sep, input2);
    }

    const okBtn = document.createElement('button');
    okBtn.type = 'submit';
    okBtn.textContent = '✓';
    okBtn.ariaLabel = 'Apply';
    form.appendChild(okBtn);

    const cancel = () => {
      this.editing = false;
      this.renderBadgeText();
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v1 = parseFloat(input1.value);
      const v2 = input2 ? parseFloat(input2.value) : null;
      this.editing = false;
      if (this.mode === 'liveSession' && Number.isFinite(v1) && v1 >= 0.5) {
        this.cb.onLiveSessionDepthCommit?.(v1);
      } else if (this.mode === 'autoSolid' && Number.isFinite(v1) && Math.abs(v1) >= 0.5) {
        this.cb.onSolidThicknessCommit?.(solid, v1);
      } else if (this.mode === 'ribbon' && Number.isFinite(v1) && v1 >= 0.6 && Number.isFinite(v2) && v2 >= 0.6) {
        this.cb.onRibbonDimsCommit?.(solid, v1, v2);
      } else {
        cancel();
      }
    });

    form.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') cancel();
    });
    form.addEventListener('pointerdown', (e) => e.stopPropagation());
    form.addEventListener('click', (e) => e.stopPropagation());

    const isCoarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    if (isCoarse) {
      input1.setAttribute('inputmode', 'none');
      if (input2) input2.setAttribute('inputmode', 'none');
    }
    input1.addEventListener('numpadcancel', cancel);
    if (input2) input2.addEventListener('numpadcancel', cancel);

    this.badgeEl.appendChild(form);
    input1.focus();
    input1.select();
  }

  updateBadgePosition() {
    if (!this.badgeEl || this.badgeEl.hidden || !this.group.visible) return;
    this.projected.copy(this.tipWorld).project(this.camera);
    if (this.projected.z > 1) {
      this.badgeEl.style.opacity = '0';
      return;
    }
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    const x = (this.projected.x * 0.5 + 0.5) * w;
    const y = Math.max(56, (-this.projected.y * 0.5 + 0.5) * h - 18);
    this.badgeEl.style.opacity = '1';
    this.badgeEl.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  }

  onPointerDown(ndc) {
    if (!this.group.visible || (!this.sketch && !this.solid && !this.liveSession)) return false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.arrowMesh.children, false);
    if (hits.length === 0) return false;

    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    const tangent = new THREE.Vector3().crossVectors(this.normalWorld, camDir);
    if (tangent.lengthSq() < 1e-4) tangent.set(1, 0, 0);
    const planeNormal = new THREE.Vector3().crossVectors(tangent, this.normalWorld).normalize();
    this.dragPlane.setFromNormalAndCoplanarPoint(planeNormal, this.originWorld);

    const hitPt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) return false;

    this.dragging = true;
    this.dragStartProj = new THREE.Vector3().subVectors(hitPt, this.originWorld).dot(this.normalWorld);
    if (this.mode === 'liveSession' && this.liveSession) {
      this.baseValue = this.liveSession.mode === 'cut' ? this.liveSession.cutDepth : this.liveSession.height;
    } else if (this.mode === 'autoSolid') {
      this.baseValue = this.solid.meta.height ?? 6;
    } else if (this.mode === 'ribbon') {
      this.baseValue = this.solid.meta.thickness ?? 4;
    } else {
      this.baseValue = 0;
    }
    this.currentValue = this.baseValue;
    return true;
  }

  onPointerMove(ndc) {
    if (!this.dragging) return false;
    this.raycaster.setFromCamera(ndc, this.camera);
    const hitPt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) return true;

    const proj = new THREE.Vector3().subVectors(hitPt, this.originWorld).dot(this.normalWorld);
    const delta = proj - this.dragStartProj;
    const rawVal = this.baseValue + delta;
    const prevValue = this.currentValue;
    this.currentValue = Math.round(rawVal * 2) / 2;

    if (this.mode === 'sketch' && this.sketch) {
      if (this.currentValue === prevValue && this.previewMesh.visible === (Math.abs(this.currentValue) >= 1)) {
        return true;
      }
      if (Math.abs(this.currentValue) >= 1) {
        try {
          const pts = this.sketch.mode === 'raw' ? this.sketch.rawPoints : this.sketch.points;
          const geo = createExtrudeGeometry(pts, this.sketch.plane, { height: this.currentValue, bevel: 0 });
          this.previewMesh.geometry.dispose();
          this.previewMesh.geometry = geo;
          this.previewMesh.material.color.setHex(this.currentValue < 0 ? 0xf87171 : 0x38bdf8);
          this.previewMesh.visible = true;
        } catch {
          this.previewMesh.visible = false;
        }
      } else {
        this.previewMesh.visible = false;
      }
      this.cb.onPreviewChange?.();
      return true;
    }

    if (this.mode === 'liveSession' && this.liveSession) {
      this.currentValue = Math.max(0.5, Math.round((this.baseValue + delta) * 2) / 2);
      if (this.currentValue !== prevValue) {
        this.renderBadgeText();
        this.cb.onPreviewChange?.();
      }
      return true;
    }

    if (this.mode === 'autoSolid' && this.solid) {
      if (this.currentValue === prevValue && this.previewMesh.visible === (Math.abs(this.currentValue) >= 0.5)) {
        return true;
      }
      this.renderBadgeText();
      if (Math.abs(this.currentValue) >= 0.5) {
        try {
          const plane = deserializePlane(this.solid.meta.plane);
          const geo = createExtrudeGeometry(this.solid.meta.points2D, plane, {
            height: this.currentValue,
            bevel: this.solid.meta.bevel || 0,
          });
          this.previewMesh.geometry.dispose();
          this.previewMesh.geometry = geo;
          this.previewMesh.material.color.setHex(this.currentValue < 0 ? 0xf87171 : 0x38bdf8);
          this.previewMesh.visible = true;
        } catch {
          this.previewMesh.visible = false;
        }
      } else {
        this.previewMesh.visible = false;
      }
      this.cb.onPreviewChange?.();
      return true;
    }

    if (this.mode === 'ribbon' && this.solid) {
      this.currentValue = Math.max(0.6, this.currentValue);
      if (this.currentValue !== prevValue) {
        this.renderBadgeText();
        this.cb.onPreviewChange?.();
      }
      return true;
    }

    return true;
  }

  cancelDrag() {
    if (!this.dragging) return false;
    this.dragging = false;
    this.previewMesh.visible = false;
    this.currentValue = this.baseValue;
    this.renderBadgeText();
    this.cb.onPreviewChange?.();
    return true;
  }

  onPointerUp() {
    if (!this.dragging) return false;
    this.dragging = false;
    this.previewMesh.visible = false;
    this.cb.onPreviewChange?.();

    const val = this.currentValue;
    if (this.mode === 'liveSession' && this.liveSession && val >= 0.5 && Math.abs(val - this.baseValue) >= 0.25) {
      this.cb.onLiveSessionDepthCommit?.(val);
    } else if (this.mode === 'sketch' && this.sketch && Math.abs(val) >= 1) {
      const sk = this.sketch;
      this.currentValue = 0;
      this.cb.onCommit?.(sk, val);
    } else if (this.mode === 'autoSolid' && this.solid && Math.abs(val) >= 0.5 && Math.abs(val - this.baseValue) >= 0.25) {
      const so = this.solid;
      this.cb.onSolidPushPullCommit?.(so, val);
    } else if (this.mode === 'ribbon' && this.solid && val >= 0.6 && Math.abs(val - this.baseValue) >= 0.25) {
      const so = this.solid;
      this.cb.onRibbonDimsCommit?.(so, so.meta.width ?? 4, val);
    }
    return true;
  }

  dispose() {
    this.shaft.geometry?.dispose();
    this.cone.geometry?.dispose();
    this.shaft.material?.dispose();
    this.previewMesh.geometry?.dispose();
    this.previewMesh.material?.dispose();
    this.scene.remove(this.previewMesh);
    this.scene.remove(this.group);
  }
}
