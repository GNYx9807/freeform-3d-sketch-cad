import * as THREE from 'three';
import { intersectWorkplaneSafe } from './workplane.js';
import { buildRectPoints2D, buildCirclePoints2D, snapPoint2DToGrid } from '../sketch/shapes2d.js';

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
    this.strokeHostSolidId = null;
    this.strokeMode = 'sketch';
    this.shapeAnchor2D = null;
    this.linePolyPts = [];
    this.linePolyPlane = null;
    this.linePolyHostSolidId = null;
    this.lastTapTime = 0;
    this.lastTapPos = null;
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
    if (e.key === 'Enter' && this.linePolyPts.length >= 2) {
      e.preventDefault();
      this.finishLinePolygon(this.linePolyPts.length >= 3);
    } else if (e.key === 'Escape' && this.linePolyPts.length > 0) {
      this.clearLinePolygon();
    }
  }

  clearLinePolygon() {
    this.linePolyPts = [];
    this.linePolyPlane = null;
    this.linePolyHostSolidId = null;
    this.cb.onStrokeCancel?.();
  }

  finishLinePolygon(closed = false) {
    if (this.linePolyPts.length < 2 || !this.linePolyPlane) {
      this.clearLinePolygon();
      return;
    }
    const pts = this.linePolyPts.map((p) => ({ x: p.x, y: p.y }));
    const plane = this.linePolyPlane;
    const hostSolidId = this.linePolyHostSolidId;
    this.linePolyPts = [];
    this.linePolyPlane = null;
    this.linePolyHostSolidId = null;
    this.cb.onShapeComplete?.('polygon', { points: pts, closed }, plane, { hostSolidId });
  }

  onKeyUp(e) {
    if (e.code === 'Space') {
      this.spaceDown = false;
    }
  }

  shouldDraw(event) {
    if (this.spaceDown || event.button === 1 || event.button === 2) return false;
    const state = this.cb.getState();

    // Slice tool draws directly with left mouse, pen, or 1-finger touch
    if (state.tool === 'slice') {
      if (event.pointerType === 'touch') return this.activeTouches.size <= 1;
      return event.button === 0 || event.pointerType === 'pen';
    }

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

      // Knife Slice mode: draw straight or curved line on a camera-facing view plane
      if (state.tool === 'slice') {
        const camDir = new THREE.Vector3();
        this.camera.getWorldDirection(camDir);
        const normal = camDir.clone().negate().normalize();
        const upRef = Math.abs(normal.dot(this.camera.up)) > 0.95
          ? new THREE.Vector3(0, 0, -1)
          : this.camera.up.clone().normalize();
        const uAxis = new THREE.Vector3().crossVectors(upRef, normal).normalize();
        const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
        const origin = this.cb.getSliceTargetCenter?.() || this.controls.target.clone();
        this.strokePlane = { origin, uAxis, vAxis, normal, label: 'SliceView' };
        this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
        this.strokeMode = 'slice';
        const hitPt = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(this.strokeThreePlane, hitPt)) return;

        this.drawing = true;
        this.drawingPointerType = event.pointerType;
        this.activePointerId = event.pointerId;
        this.controls.enabled = false;
        this.cb.onStrokeDrawingStateChange?.(true);
        this.cb.onGrazingAngleChange?.(false);
        this.rawPoints2D = [this.workplane.projectPointTo2D(hitPt, this.strokePlane)];
        this.canvas.setPointerCapture?.(event.pointerId);
        this.cb.onStrokeStart?.(hitPt, this.strokePlane);
        return;
      }

      this.strokeMode = 'sketch';
      this.startSnapPoint = null;
      this.endSnapPoint = null;
      this.strokeHostSolidId = null;
      this.shapeAnchor2D = null;

      // Magnetic Surface + Edge/Curve/Endpoint anchor
      const anchor = state.snapEnabled
        ? this.cb.findMagneticAnchor?.(event.clientX, event.clientY, event.pointerType, this.raycaster)
        : null;

      let startWorldPt = null;
      if (anchor) {
        if (anchor.kind === 'surface' && anchor.faceNormal) {
          this.strokePlane = this.workplane.lockToSurface(anchor.point, anchor.faceNormal);
          this.strokeHostSolidId = anchor.solidId || null;
          this.cb.onSurfaceLockChange?.(true);
        } else {
          this.strokePlane = this.workplane.alignDepthToPoint(anchor.point);
          this.strokeHostSolidId = anchor.solidId || null;
          this.cb.onWorkplaneDepthAligned?.(this.workplane.depthOffset);
          this.cb.onSurfaceLockChange?.(false);
        }
        this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
        this.startSnapPoint = anchor.point.clone();
        startWorldPt = anchor.point.clone();
      } else {
        const solidMeshes = this.cb.getSolidMeshes();
        const hits = solidMeshes.length > 0 ? this.raycaster.intersectObjects(solidMeshes, false) : [];
        if (hits.length > 0 && hits[0].face) {
          const hit = hits[0];
          const worldNormal = hit.face.normal
            .clone()
            .transformDirection(hit.object.matrixWorld)
            .normalize();
          this.strokePlane = this.workplane.lockToSurface(hit.point, worldNormal);
          this.strokeHostSolidId = hit.object.userData?.id || null;
          this.cb.onSurfaceLockChange?.(true);
        } else {
          this.workplane.clearSurfaceLock();
          this.cb.onSurfaceLockChange?.(false);
          this.strokePlane = this.workplane.getActivePlane();
        }
        this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
        const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.strokePlane, { maxDistMm: 500 });
        this.cb.onGrazingAngleChange?.(safeHit.grazing);
        if (!safeHit.point) return;
        startWorldPt = safeHit.point;
      }

      const drawShape = state.drawShape || 'freehand';
      let start2D = this.workplane.projectPointTo2D(startWorldPt, this.strokePlane);
      if (state.snapEnabled && !anchor && drawShape !== 'freehand') {
        start2D = snapPoint2DToGrid(start2D, 5);
      }

      // Line / Polygon tap-to-tap tool
      if (drawShape === 'line') {
        if (this.linePolyPts.length === 0) {
          this.linePolyPlane = this.strokePlane;
          this.linePolyHostSolidId = this.strokeHostSolidId;
          this.linePolyPts.push(start2D);
          this.cb.onStrokeStart?.(startWorldPt, this.linePolyPlane);
          return;
        }
        const ptOnPolyPlane = intersectWorkplaneSafe(this.raycaster.ray, this.linePolyPlane, { maxDistMm: 500 });
        if (!ptOnPolyPlane.point) return;
        let next2D = this.workplane.projectPointTo2D(ptOnPolyPlane.point, this.linePolyPlane);
        if (state.snapEnabled && !anchor) next2D = snapPoint2DToGrid(next2D, 5);

        const first = this.linePolyPts[0];
        if (this.linePolyPts.length >= 3 && Math.hypot(next2D.x - first.x, next2D.y - first.y) <= 8) {
          this.finishLinePolygon(true);
          return;
        }
        const last = this.linePolyPts[this.linePolyPts.length - 1];
        if (Math.hypot(next2D.x - last.x, next2D.y - last.y) >= 1) {
          this.linePolyPts.push(next2D);
          this.cb.onStrokeUpdate?.(this.linePolyPts, this.linePolyPlane, event.clientX, event.clientY);
        }
        return;
      }

      // Rect / Circle drag tools or Freehand stroke
      this.strokeMode = drawShape === 'rect' || drawShape === 'circle' ? drawShape : 'sketch';
      this.shapeAnchor2D = start2D;
      this.drawing = true;
      this.drawingPointerType = event.pointerType;
      this.activePointerId = event.pointerId;
      this.controls.enabled = false;
      this.cb.onStrokeDrawingStateChange?.(true);
      this.cb.onGrazingAngleChange?.(false);
      this.rawPoints2D = [start2D];
      this.canvas.setPointerCapture?.(event.pointerId);
      this.cb.onStrokeStart?.(startWorldPt, this.strokePlane);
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

    if (!this.drawing) {
      // Live rubber-band preview while placing Line / Polygon vertices
      if (this.linePolyPts.length > 0 && this.linePolyPlane) {
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.linePolyPlane, { maxDistMm: 500 });
        if (safeHit.point) {
          let cur2D = this.workplane.projectPointTo2D(safeHit.point, this.linePolyPlane);
          if (state.snapEnabled) cur2D = snapPoint2DToGrid(cur2D, 5);
          const preview = [...this.linePolyPts, cur2D];
          const prev = this.linePolyPts[this.linePolyPts.length - 1];
          const segLen = Math.hypot(cur2D.x - prev.x, cur2D.y - prev.y);
          this.cb.onStrokeUpdate?.(preview, this.linePolyPlane, event.clientX, event.clientY, `L: ${segLen.toFixed(1)} mm`);
        }
        return;
      }

      if (snapAllowed) {
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const anchor = this.cb.findMagneticAnchor?.(event.clientX, event.clientY, event.pointerType, this.raycaster);
        if (anchor) {
          this.cb.onGrazingAngleChange?.(false);
          const normal = anchor.faceNormal || this.workplane.getActivePlane().normal;
          this.cb.onHoverPoint?.(anchor.point, normal, { showRing: true, anchorKind: anchor.kind });
          if (anchor.kind === 'edge' && anchor.edgeSegment) {
            this.cb.onHoverFeatureEdge?.(anchor.edgeSegment[0], anchor.edgeSegment[1]);
          } else {
            this.cb.onHoverFeatureEdge?.(null, null);
          }
        } else {
          this.cb.onHoverFeatureEdge?.(null, null);
          const plane = this.workplane.getActivePlane();
          const safeHit = intersectWorkplaneSafe(this.raycaster.ray, plane, { maxDistMm: 500 });
          this.cb.onGrazingAngleChange?.(safeHit.grazing);
          if (safeHit.point) {
            this.cb.onHoverPoint?.(safeHit.point, plane.normal, { showRing: true, anchorKind: 'plane' });
          } else {
            this.cb.onHoverLeave?.();
          }
        }
      } else {
        this.cb.clearSnapIndicator?.();
        this.cb.onHoverFeatureEdge?.(null, null);
        this.cb.onGrazingAngleChange?.(false);
        this.cb.onHoverLeave?.();
      }
      return;
    }

    if (event.pointerId !== this.activePointerId) return;

    const snapHit = snapAllowed
      ? this.cb.findSnapPoint?.(event.clientX, event.clientY, event.pointerType)
      : null;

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

    let p2 = this.workplane.projectPointTo2D(hitPt, this.strokePlane);
    if (this.strokeMode === 'rect' || this.strokeMode === 'circle') {
      if (state.snapEnabled && !snapHit) p2 = snapPoint2DToGrid(p2, 5);
      const shapeData = this.strokeMode === 'rect'
        ? buildRectPoints2D(this.shapeAnchor2D, p2)
        : buildCirclePoints2D(this.shapeAnchor2D, p2, 48);
      this.rawPoints2D = [...shapeData.points, shapeData.points[0]];
      this.cb.onStrokeUpdate?.(this.rawPoints2D, this.strokePlane, event.clientX, event.clientY, shapeData.label);
      return;
    }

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
        hostSolidId: this.strokeHostSolidId,
      };
      this.drawing = false;
      this.drawingPointerType = null;
      this.activePointerId = null;
      this.startSnapPoint = null;
      this.endSnapPoint = null;
      this.strokeHostSolidId = null;
      this.controls.enabled = true;
      this.cb.onStrokeDrawingStateChange?.(false);
      this.cb.clearSnapIndicator?.();
      this.canvas.releasePointerCapture?.(event.pointerId);
      if (pts.length >= 2) {
        if (this.strokeMode === 'slice') {
          this.cb.onSliceStrokeEnd?.(pts, plane);
        } else if (this.strokeMode === 'rect' || this.strokeMode === 'circle') {
          const cleanPts = pts.length > 3 ? pts.slice(0, -1) : pts;
          this.cb.onShapeComplete?.(this.strokeMode, { points: cleanPts, closed: true }, plane, snapInfo);
        } else {
          this.cb.onStrokeEnd?.(pts, plane, snapInfo);
        }
      } else {
        this.cb.onStrokeCancel?.();
      }
      this.strokeMode = 'sketch';
      this.shapeAnchor2D = null;
      this.rawPoints2D = [];
      return;
    }

    // Simple click selection (and double-tap on solid face -> flat Face Sketch)
    if (this.pointerDownPos && Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y) < 5) {
      this.setNDC(event);
      const now = performance.now();
      const isDoubleTap = this.lastTapPos &&
        now - this.lastTapTime < 350 &&
        Math.hypot(event.clientX - this.lastTapPos.x, event.clientY - this.lastTapPos.y) < 18;
      this.lastTapTime = now;
      this.lastTapPos = { x: event.clientX, y: event.clientY };

      if (isDoubleTap && this.cb.onDoubleTapSolidFace?.(this.ndc)) {
        this.pointerDownPos = null;
        return;
      }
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
      this.cb.onHoverFeatureEdge?.(null, null);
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
