import * as THREE from 'three';
import { intersectWorkplaneSafe } from './workplane.js';

/**
 * Tablet-first input router separating stylus/drawing from touch/camera orbiting.
 * - pointerType === 'pen': draws directly without switching mode.
 * - pointerType === 'touch': orbits/zooms camera unless fingerDraw is enabled.
 * - mouse: in Sketch mode left-drag draws; right-drag or Space+drag orbits.
 */
export class InputRouter {
  constructor(canvas, camera, controls, workplane, callbacks) {
    this.canvas = canvas;
    this.camera = camera;
    this.controls = controls;
    this.workplane = workplane;
    this.cb = callbacks;

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.spaceDown = false;
    this.drawing = false;
    this.drawingPointerType = null;
    this.activePointerId = null;
    this.strokePlane = null;
    this.strokeThreePlane = null;
    this.rawPoints2D = [];
    this.startSnapPoint = null;
    this.endSnapPoint = null;
    this.previewLine = null;
    this.activeTouches = new Set();

    this.handlePointerDown = this.onPointerDown.bind(this);
    this.handlePointerMove = this.onPointerMove.bind(this);
    this.handlePointerUp = this.onPointerUp.bind(this);
    this.handlePointerCancel = this.onPointerCancel.bind(this);
    this.handlePointerLeave = this.onPointerLeave.bind(this);
    this.handleKeyDown = this.onKeyDown.bind(this);
    this.handleKeyUp = this.onKeyUp.bind(this);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerCancel);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
  }

  setNDC(event) {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  onKeyDown(e) {
    if (e.code === 'Space' && !e.target.matches('input, select, textarea')) {
      this.spaceDown = true;
    }
  }

  onKeyUp(e) {
    if (e.code === 'Space') {
      this.spaceDown = false;
    }
  }

  shouldDraw(event) {
    if (this.spaceDown || event.button === 1 || event.button === 2) return false;
    const state = this.cb.getState();

    // Stylus / Apple Pencil always draws immediately without mode switch
    if (event.pointerType === 'pen') {
      return true;
    }

    // Touch controls camera unless Finger Draw toggle is active and only 1 finger is down
    if (event.pointerType === 'touch') {
      return state.fingerDraw && this.activeTouches.size <= 1;
    }

    // Desktop mouse: draw when in Sketch tool with left button
    return state.tool === 'sketch' && event.button === 0;
  }

  onPointerDown(event) {
    // Palm rejection: while drawing with a stylus, ignore stray touch events
    if (this.drawing && this.drawingPointerType === 'pen' && event.pointerType === 'touch') {
      return;
    }

    if (event.pointerType === 'touch') {
      this.activeTouches.add(event.pointerId);
      if (this.activeTouches.size > 1 && this.drawing) {
        this.cancelStroke();
        this.controls.enabled = true;
        return;
      }
    }

    this.setNDC(event);

    // Let active push/pull handle consume drag first
    if (this.cb.onHandlePointerDown && this.cb.onHandlePointerDown(this.ndc, event)) {
      this.controls.enabled = false;
      return;
    }

    if (this.shouldDraw(event)) {
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const state = this.cb.getState();

      // Check 3D Endpoint/Vertex/Midpoint snap BEFORE raycasting the plane/surface
      const snapHit = state.snapEnabled
        ? this.cb.findSnapPoint?.(event.clientX, event.clientY, event.pointerType)
        : null;

      this.startSnapPoint = null;
      this.endSnapPoint = null;

      if (snapHit) {
        // Align active workplane depth offset so it passes precisely through the snapped 3D point
        this.strokePlane = this.workplane.alignDepthToPoint(snapHit.point);
        this.cb.onWorkplaneDepthAligned?.(this.workplane.depthOffset);
        this.cb.onSurfaceLockChange?.(false);
        this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
        this.startSnapPoint = snapHit.point.clone();

        this.drawing = true;
        this.drawingPointerType = event.pointerType;
        this.activePointerId = event.pointerId;
        this.controls.enabled = false;
        this.cb.onStrokeDrawingStateChange?.(true);
        this.cb.onGrazingAngleChange?.(false);
        this.rawPoints2D = [this.workplane.projectPointTo2D(snapHit.point, this.strokePlane)];
        this.canvas.setPointerCapture?.(event.pointerId);
        this.cb.onStrokeStart?.(snapHit.point, this.strokePlane);
        return;
      }

      // Draw-on-Surface: if starting on an existing solid mesh, lock to its surface plane
      const solidMeshes = this.cb.getSolidMeshes();
      const hits = solidMeshes.length > 0 ? this.raycaster.intersectObjects(solidMeshes, false) : [];
      if (hits.length > 0 && hits[0].face) {
        const hit = hits[0];
        const worldNormal = hit.face.normal
          .clone()
          .transformDirection(hit.object.matrixWorld)
          .normalize();
        this.strokePlane = this.workplane.lockToSurface(hit.point, worldNormal);
        this.cb.onSurfaceLockChange?.(true);
      } else {
        this.workplane.clearSurfaceLock();
        this.cb.onSurfaceLockChange?.(false);
        this.strokePlane = this.workplane.getActivePlane();
      }

      this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
      const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.strokePlane, { maxDistMm: 500 });
      this.cb.onGrazingAngleChange?.(safeHit.grazing);
      if (!safeHit.point) {
        return;
      }
      const hitPt = safeHit.point;

      this.drawing = true;
      this.drawingPointerType = event.pointerType;
      this.activePointerId = event.pointerId;
      this.controls.enabled = false;
      this.cb.onStrokeDrawingStateChange?.(true);
      this.rawPoints2D = [this.workplane.projectPointTo2D(hitPt, this.strokePlane)];
      this.canvas.setPointerCapture?.(event.pointerId);
      this.cb.onStrokeStart?.(hitPt, this.strokePlane);
      return;
    }

    // Non-drawing click: handle 3D object selection on left click / single touch
    if (event.button === 0 || event.pointerType === 'touch') {
      this.pointerDownPos = { x: event.clientX, y: event.clientY };
    }
  }

  onPointerMove(event) {
    this.setNDC(event);

    if (this.cb.onHandlePointerMove && this.cb.onHandlePointerMove(this.ndc, event)) {
      return;
    }

    const state = this.cb.getState();
    const snapAllowed = state.snapEnabled && (state.tool === 'sketch' || event.pointerType === 'pen' || (event.pointerType === 'touch' && state.fingerDraw));
    const snapHit = snapAllowed
      ? this.cb.findSnapPoint?.(event.clientX, event.clientY, event.pointerType)
      : null;
    if (!snapAllowed) {
      this.cb.clearSnapIndicator?.();
    }

    if (!this.drawing) {
      if (snapAllowed) {
        this.raycaster.setFromCamera(this.ndc, this.camera);
        if (snapHit) {
          this.cb.onGrazingAngleChange?.(false);
          this.cb.onHoverPoint?.(snapHit.point, this.workplane.getActivePlane().normal, false);
        } else {
          const plane = this.workplane.getActivePlane();
          const safeHit = intersectWorkplaneSafe(this.raycaster.ray, plane, { maxDistMm: 500 });
          this.cb.onGrazingAngleChange?.(safeHit.grazing);
          if (safeHit.point) {
            this.cb.onHoverPoint?.(safeHit.point, plane.normal, true);
          } else {
            this.cb.onHoverLeave?.();
          }
        }
      } else {
        this.cb.onGrazingAngleChange?.(false);
        this.cb.onHoverLeave?.();
      }
      return;
    }

    if (event.pointerId !== this.activePointerId) return;

    let hitPt = new THREE.Vector3();
    if (snapHit) {
      hitPt.copy(snapHit.point);
      this.endSnapPoint = snapHit.point.clone();
      this.cb.onGrazingAngleChange?.(false);
    } else {
      this.endSnapPoint = null;
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.strokePlane, { maxDistMm: 500 });
      this.cb.onGrazingAngleChange?.(safeHit.grazing);
      if (!safeHit.point) return;
      hitPt.copy(safeHit.point);
    }

    const p2 = this.workplane.projectPointTo2D(hitPt, this.strokePlane);
    const last = this.rawPoints2D[this.rawPoints2D.length - 1];
    if (!last || Math.hypot(p2.x - last.x, p2.y - last.y) >= 0.6) {
      this.rawPoints2D.push(p2);
      this.cb.onStrokeUpdate?.(this.rawPoints2D, this.strokePlane, event.clientX, event.clientY);
    }
  }

  onPointerUp(event) {
    if (event.pointerType === 'touch') {
      this.activeTouches.delete(event.pointerId);
    }

    if (this.cb.onHandlePointerUp && this.cb.onHandlePointerUp(event)) {
      this.controls.enabled = true;
      return;
    }

    if (this.drawing && event.pointerId === this.activePointerId) {
      const pts = this.rawPoints2D;
      const plane = this.strokePlane;
      const snapInfo = {
        startSnapPoint: this.startSnapPoint,
        endSnapPoint: this.endSnapPoint,
      };
      this.drawing = false;
      this.drawingPointerType = null;
      this.activePointerId = null;
      this.startSnapPoint = null;
      this.endSnapPoint = null;
      this.controls.enabled = true;
      this.cb.onStrokeDrawingStateChange?.(false);
      this.cb.clearSnapIndicator?.();
      this.canvas.releasePointerCapture?.(event.pointerId);
      if (pts.length >= 2) {
        this.cb.onStrokeEnd?.(pts, plane, snapInfo);
      } else {
        this.cb.onStrokeCancel?.();
      }
      this.rawPoints2D = [];
      return;
    }

    // Simple click selection when pointer moved < 5px
    if (this.pointerDownPos && Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y) < 5) {
      this.setNDC(event);
      this.cb.onClickSelect?.(this.ndc, event);
    }
    this.pointerDownPos = null;
  }

  onPointerCancel(event) {
    if (event.pointerType === 'touch') {
      this.activeTouches.delete(event.pointerId);
    }
    if (this.drawing && event.pointerId === this.activePointerId) {
      this.canvas.releasePointerCapture?.(event.pointerId);
      this.cancelStroke();
      this.controls.enabled = true;
    }
  }

  onPointerLeave() {
    if (!this.drawing) {
      this.cb.onHoverLeave?.();
      this.cb.clearSnapIndicator?.();
    }
  }

  cancelStroke() {
    this.drawing = false;
    this.drawingPointerType = null;
    this.activePointerId = null;
    this.startSnapPoint = null;
    this.endSnapPoint = null;
    this.rawPoints2D = [];
    this.cb.onStrokeDrawingStateChange?.(false);
    this.cb.clearSnapIndicator?.();
    this.cb.onStrokeCancel?.();
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerCancel);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
  }
}
