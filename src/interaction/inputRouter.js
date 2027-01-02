import * as THREE from 'three';
import { intersectWorkplaneSafe, projectWorldPointOntoPlane, resolveDepthAlignmentForSnap } from './workplane.js';
import { buildRectPoints2D, buildCirclePoints2D, snapPoint2DToGrid } from '../sketch/shapes2d.js';
import { OneEuroFilter2D, DigitizerSpikeGuard } from '../sketch/stabilizer.js';
import { detectQuickShape, adjustQuickShapeLive, snapAngle2D, shouldTriggerLongPress } from '../sketch/quickShape.js';

/**
 * Mid-stroke magnetic snap policy:
 * - Freehand (`sketch`) & Slice suppress magnetic snap during `pointermove` so nearby edges/grid
 *   never yank the trajectory sideways mid-stroke (snap runs on `pointerdown` and `pointerup`).
 * - Rect, Circle, and Line keep magnetic/grid snap active throughout.
 */
export function shouldSnapDuringMove(strokeMode, snapAllowed) {
  if (!snapAllowed) return false;
  return strokeMode === 'rect' || strokeMode === 'circle' || strokeMode === 'line';
}

/**
 * Strict pointer isolation while a stroke is active:
 * - Rejects any event whose `pointerId` does not match `activeDrawPointerId`.
 * - Rejects stray `touch` (palm/finger) events while `activeDrawPointerType === 'pen'`.
 */
export function shouldIgnorePointerDuringDraw({ drawing, activeDrawPointerId, activeDrawPointerType }, event) {
  if (!drawing) return false;
  if (activeDrawPointerType === 'pen' && event.pointerType === 'touch') return true;
  if (activeDrawPointerId !== null && event.pointerId !== activeDrawPointerId) return true;
  return false;
}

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
    this.activeDrawPointerType = null;
    this.activeDrawPointerId = null;
    this.activeHandlePointerId = null;
    this.longPressPointerId = null;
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
    this.lineAngleLock = { deg: null, isPerp: false };
    this.lastTapTime = 0;
    this.lastTapPos = null;
    this.previewLine = null;
    this.activeTouches = new Set();
    this._hoverRafId = null;
    this._pendingHover = null;

    // 1-frame Digitizer Spike Guard + Live One-Euro Stabilizer + QuickShape + Long-Press state
    this.spikeGuard = new DigitizerSpikeGuard({ maxJumpPx: 45, maxDtMs: 30 });
    this.stabilizer = new OneEuroFilter2D({ minCutoff: 1.6, beta: 0.015, dCutoff: 1.0 });
    this.quickShape = null;
    this.holdTimer = null;
    this.holdAnchorClient = null;
    this.longPressTimer = null;
    this.pointerStartClient = null;
    this.lastClientPos = null;
    this.strokePathPx = 0;
    this.longPressTriggered = false;
    this.startSnappedToSolid = false;
    this.endSnappedToSolid = false;

    this.handlePointerDown = this.onPointerDown.bind(this);
    this.handlePointerMove = this.onPointerMove.bind(this);
    this.handlePointerUp = this.onPointerUp.bind(this);
    this.handlePointerCancel = this.onPointerCancel.bind(this);
    this.handlePointerLeave = this.onPointerLeave.bind(this);
    this.handleKeyDown = this.onKeyDown.bind(this);
    this.handleKeyUp = this.onKeyUp.bind(this);
    this.handleLostPointerCapture = this.onLostPointerCapture.bind(this);
    this.handleFocusLoss = this.onFocusLoss.bind(this);
    this.handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) this.onFocusLoss();
    };

    // Capture phase on canvas guarantees InputRouter coordinates cleanly with OrbitControls
    // (only handles event.target === canvas; never intercepts TransformControls or 2-finger pinch)
    canvas.addEventListener('pointerdown', this.handlePointerDown, { capture: true });
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('lostpointercapture', this.handleLostPointerCapture);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerCancel);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleFocusLoss);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  setNDC(event) {
    const rect = this.cb.getCanvasRect?.() || this.canvas.getBoundingClientRect();
    this.ndc.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.ndc.y = -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  cancelHandleDrag() {
    if (this.activeHandlePointerId === null) return false;
    const pid = this.activeHandlePointerId;
    this.activeHandlePointerId = null;
    try { this.canvas.releasePointerCapture?.(pid); } catch {}
    this.cb.onHandlePointerCancel?.();
    if (!this.cb.isTransformDragging?.()) {
      this.controls.enabled = true;
    }
    return true;
  }

  onLostPointerCapture(event) {
    if (this.activeHandlePointerId !== null && event.pointerId === this.activeHandlePointerId) {
      this.cancelHandleDrag();
      return;
    }
    if (this.drawing && event.pointerId === this.activeDrawPointerId) {
      this.cancelStroke();
    }
  }

  onFocusLoss() {
    this.activeTouches.clear();
    this.spaceDown = false;
    this.clearTimers();
    this.pointerDownPos = null;
    this.pointerStartClient = null;
    this.lastClientPos = null;
    this.longPressPointerId = null;
    if (this._hoverRafId) {
      cancelAnimationFrame(this._hoverRafId);
      this._hoverRafId = null;
      this._pendingHover = null;
    }
    this.cancelHandleDrag();
    if (this.drawing) {
      this.cancelStroke();
    } else if (!this.cb.isTransformDragging?.()) {
      this.controls.enabled = true;
    }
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
    this.lineAngleLock = { deg: null, isPerp: false };
    this.cb.onAxisGuideChange?.(null, null, null);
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
    this.lineAngleLock = { deg: null, isPerp: false };
    this.cb.onAxisGuideChange?.(null, null, null);
    this.cb.onShapeComplete?.('polygon', { points: pts, closed }, plane, { hostSolidId });
  }

  onKeyUp(e) {
    if (e.code === 'Space') {
      this.spaceDown = false;
    }
  }

  clearTimers() {
    clearTimeout(this.holdTimer);
    clearTimeout(this.longPressTimer);
    this.holdTimer = null;
    this.longPressTimer = null;
  }

  shouldDraw(event) {
    if (this.spaceDown || event.button === 1 || event.button === 2) return false;
    const state = this.cb.getState();

    // Slice tool draws directly with left mouse, pen, or 1-finger touch
    if (state.tool === 'slice') {
      if (event.pointerType === 'touch') return this.activeTouches.size <= 1;
      return event.button === 0 || event.pointerType === 'pen';
    }

    // Stylus (pen) and mouse ALWAYS respect the active toolbar tool:
    // Only draw when Draw (`sketch`) tool is active!
    if (state.tool !== 'sketch') {
      return false;
    }

    if (event.pointerType === 'pen') {
      return true;
    }

    if (event.pointerType === 'touch') {
      return state.fingerDraw && this.activeTouches.size <= 1;
    }

    return event.button === 0;
  }

  onPointerDown(event) {
    // Capture-phase safety: only act on events targeting the 3D canvas itself
    if (event.target && event.target !== this.canvas) {
      return;
    }

    // Never interfere when TransformControls (Move/Rotate/Scale gizmo) is actively hovered or dragging
    if (this.cb.isTransformDragging?.()) {
      return;
    }

    // Ignore stray pointers while PushPullGizmo is being dragged
    if (this.activeHandlePointerId !== null && event.pointerId !== this.activeHandlePointerId) {
      return;
    }

    // Strict palm & pointer isolation while an active stroke is in progress:
    // - If stylus ('pen') is drawing, ignore any touch (palm/finger) or other pointerId completely.
    // - If finger ('touch') is drawing and a 2nd finger touches down, hand off cleanly to 2-finger zoom/pan
    //   BEFORE OrbitControls runs on bubble phase!
    if (this.drawing) {
      if (this.activeDrawPointerType === 'touch' && event.pointerType === 'touch' && event.pointerId !== this.activeDrawPointerId) {
        this.activeTouches.add(event.pointerId);
        this.cancelStroke();
        this.controls.enabled = true;
        return;
      }
      if (shouldIgnorePointerDuringDraw(this, event)) {
        event.stopImmediatePropagation?.();
        return;
      }
    }

    if (event.pointerType === 'touch') {
      this.activeTouches.add(event.pointerId);
    }

    this.setNDC(event);
    this.clearTimers();
    this.longPressTriggered = false;
    this.quickShape = null;
    this.pointerStartClient = { x: event.clientX, y: event.clientY };
    this.lastClientPos = { x: event.clientX, y: event.clientY };
    this.longPressPointerId = event.pointerId;
    this.strokePathPx = 0;

    // Let active push/pull handle consume drag first (with strict pointerId & capture)
    if (this.cb.onHandlePointerDown && this.cb.onHandlePointerDown(this.ndc, event)) {
      this.activeHandlePointerId = event.pointerId;
      this.controls.enabled = false;
      try { this.canvas.setPointerCapture?.(event.pointerId); } catch {}
      event.stopImmediatePropagation?.();
      return;
    }

    // Arm Long-Press Quick Menu (~450 ms stationary < 6 px over an existing 3D solid in Select or Draw, except Line tool)
    const stateForLP = this.cb.getState();
    const isLineTool = stateForLP.tool === 'sketch' && (stateForLP.drawShape || 'freehand') === 'line';
    if (!isLineTool && (stateForLP.tool === 'select' || stateForLP.tool === 'sketch') && (event.button === 0 || event.pointerType === 'pen' || (event.pointerType === 'touch' && this.activeTouches.size === 1))) {
      const lpNdc = this.ndc.clone();
      const lpX = event.clientX;
      const lpY = event.clientY;
      this.longPressTimer = setTimeout(() => {
        if (!this.pointerStartClient || !this.lastClientPos) return;
        if (this.cb.isTransformDragging?.()) return;
        const movedPx = Math.hypot(this.lastClientPos.x - this.pointerStartClient.x, this.lastClientPos.y - this.pointerStartClient.y);
        if (!shouldTriggerLongPress({ movedPx, pathPx: this.strokePathPx })) return;
        const hit = this.cb.pickSurfaceHit?.(lpNdc);
        if (!hit) return;

        this.longPressTriggered = true;
        if (this.drawing) {
          this.cancelStroke();
        }
        this.pointerDownPos = null;
        this.cb.onLongPressSolid?.(hit, lpX, lpY);
      }, 450);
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
        this.activeDrawPointerType = event.pointerType;
        this.activeDrawPointerId = event.pointerId;
        this.controls.enabled = false;
        if (event.pointerType !== 'touch') {
          event.stopImmediatePropagation?.();
        }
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
      this.holdAnchorClient = null;
      this.startSnappedToSolid = false;
      this.endSnappedToSolid = false;

      // Magnetic Surface + Edge/Curve/Endpoint anchor
      const anchor = state.snapEnabled
        ? this.cb.findMagneticAnchor?.(event.clientX, event.clientY, event.pointerType, this.raycaster)
        : null;

      // Same-Plane Depth Lock: when user locked a flat ViewCube / manual plane (mode !== 'auto') or Sketch on Face,
      // keep the workplane's depth fixed and project snapped points perpendicularly onto that exact plane!
      const isPlaneDepthLocked = this.workplane.mode !== 'auto' || Boolean(this.workplane.surfaceLock);

      const drawShape = state.drawShape || 'freehand';

      // For Line / Polygon vertices 2+, stay strictly on `linePolyPlane` without shifting the workplane
      if (drawShape === 'line' && this.linePolyPts.length > 0 && this.linePolyPlane) {
        let next2D = null;
        if (anchor && anchor.point) {
          next2D = this.workplane.projectPointTo2D(anchor.point, this.linePolyPlane);
        } else {
          const ptOnPolyPlane = intersectWorkplaneSafe(this.raycaster.ray, this.linePolyPlane, { maxDistMm: 500 });
          if (!ptOnPolyPlane.point) return;
          next2D = this.workplane.projectPointTo2D(ptOnPolyPlane.point, this.linePolyPlane);
          if (state.snapEnabled) next2D = snapPoint2DToGrid(next2D, 5);
        }

        const first = this.linePolyPts[0];
        if (this.linePolyPts.length >= 3 && Math.hypot(next2D.x - first.x, next2D.y - first.y) <= 8) {
          this.finishLinePolygon(true);
          return;
        }
        const last = this.linePolyPts[this.linePolyPts.length - 1];
        if (state.snapEnabled && this.linePolyPts.length >= 1) {
          const prevDir = this.linePolyPts.length >= 2
            ? { x: last.x - this.linePolyPts[this.linePolyPts.length - 2].x, y: last.y - this.linePolyPts[this.linePolyPts.length - 2].y }
            : null;
          const angSnap = snapAngle2D(last, next2D, {
            stepDeg: 45,
            enterThresholdDeg: 6,
            exitThresholdDeg: 9,
            lockedAxisDeg: this.lineAngleLock.deg,
            lockedIsPerp: this.lineAngleLock.isPerp,
            prevDir,
          });
          if (angSnap.snapped) next2D = angSnap.point;
        }
        if (Math.hypot(next2D.x - last.x, next2D.y - last.y) >= 1) {
          this.linePolyPts.push(next2D);
          this.lineAngleLock = { deg: null, isPerp: false };
          this.cb.onStrokeUpdate?.(this.linePolyPts, this.linePolyPlane, event.clientX, event.clientY);
        }
        return;
      }

      let startWorldPt = null;
      if (anchor) {
        this.strokeHostSolidId = anchor.solidId || null;
        this.startSnappedToSolid = Boolean(anchor.solidId);

        if (isPlaneDepthLocked) {
          const currentPlane = this.workplane.getActivePlane(true);
          const align = resolveDepthAlignmentForSnap(anchor.point, currentPlane, 5.0);
          if (align.shifted && !this.workplane.surfaceLock) {
            this.strokePlane = this.workplane.alignDepthToPoint(anchor.point);
            this.cb.onWorkplaneDepthAligned?.(this.workplane.depthOffset, true);
          } else {
            this.strokePlane = currentPlane;
          }
          this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
          startWorldPt = align.pointOnPlane;
          this.startSnapPoint = startWorldPt.clone();
        } else if (anchor.kind === 'surface' && anchor.faceNormal) {
          this.strokePlane = this.workplane.lockToSurface(anchor.point, anchor.faceNormal);
          this.cb.onSurfaceLockChange?.(true);
          this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
          startWorldPt = anchor.point.clone();
          this.startSnapPoint = startWorldPt.clone();
        } else {
          this.strokePlane = this.workplane.alignDepthToPoint(anchor.point);
          this.cb.onWorkplaneDepthAligned?.(this.workplane.depthOffset);
          this.cb.onSurfaceLockChange?.(false);
          this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
          startWorldPt = anchor.point.clone();
          this.startSnapPoint = startWorldPt.clone();
        }
      } else {
        const solidMeshes = this.cb.getSolidMeshes();
        const hits = solidMeshes.length > 0 ? this.raycaster.intersectObjects(solidMeshes, false) : [];
        if (hits.length > 0 && hits[0].face) {
          const hit = hits[0];
          this.strokeHostSolidId = hit.object.userData?.id || null;
          this.startSnappedToSolid = Boolean(this.strokeHostSolidId);
          if (isPlaneDepthLocked) {
            this.strokePlane = this.workplane.getActivePlane(true);
          } else {
            const worldNormal = hit.face.normal
              .clone()
              .transformDirection(hit.object.matrixWorld)
              .normalize();
            this.strokePlane = this.workplane.lockToSurface(hit.point, worldNormal);
            this.cb.onSurfaceLockChange?.(true);
          }
        } else {
          if (!isPlaneDepthLocked) {
            this.workplane.clearSurfaceLock();
            this.cb.onSurfaceLockChange?.(false);
          }
          this.strokePlane = this.workplane.getActivePlane(true);
        }
        this.strokeThreePlane = this.workplane.getThreePlane(this.strokePlane);
        const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.strokePlane, { maxDistMm: 500 });
        this.cb.onGrazingAngleChange?.(safeHit.grazing);
        if (!safeHit.point) return;
        startWorldPt = safeHit.point;
      }

      let start2D = this.workplane.projectPointTo2D(startWorldPt, this.strokePlane);
      if (state.snapEnabled && !anchor && drawShape !== 'freehand') {
        start2D = snapPoint2DToGrid(start2D, 5);
      }

      // Line / Polygon tap-to-tap tool (first vertex)
      if (drawShape === 'line') {
        this.linePolyPlane = this.strokePlane;
        this.linePolyHostSolidId = this.strokeHostSolidId;
        this.linePolyPts.push(start2D);
        this.cb.onStrokeStart?.(startWorldPt, this.linePolyPlane);
        return;
      }

      // Rect / Circle drag tools or Freehand stroke
      this.strokeMode = drawShape === 'rect' || drawShape === 'circle' ? drawShape : 'sketch';
      this.shapeAnchor2D = start2D;
      const nowMs = event.timeStamp || performance.now();
      this.spikeGuard.reset(start2D, { x: event.clientX, y: event.clientY }, nowMs);
      this.stabilizer.reset(start2D, nowMs);
      this.drawing = true;
      this.activeDrawPointerType = event.pointerType;
      this.activeDrawPointerId = event.pointerId;
      this.controls.enabled = false;
      if (event.pointerType !== 'touch') {
        event.stopImmediatePropagation?.();
      }
      this.cb.onStrokeDrawingStateChange?.(true);
      this.cb.onGrazingAngleChange?.(false);
      this.rawPoints2D = [start2D];
      this.canvas.setPointerCapture?.(event.pointerId);
      this.cb.onStrokeStart?.(startWorldPt, this.strokePlane);
      return;
    }

    // Non-drawing click: handle 3D object selection on left click / pen / single touch
    if (event.button === 0 || event.pointerType === 'touch' || event.pointerType === 'pen') {
      this.pointerDownPos = { x: event.clientX, y: event.clientY };
    }
  }

  processHoverMove(hoverEv) {
    if (this.drawing || this.activeHandlePointerId !== null) return;
    const state = this.cb.getState();
    const snapAllowed = state.snapEnabled && state.tool === 'sketch';
    if (!snapAllowed) {
      this.cb.clearSnapIndicator?.();
      this.cb.onHoverFeatureEdge?.(null, null);
      this.cb.onGrazingAngleChange?.(false);
      this.cb.onHoverLeave?.();
      return;
    }

    this.setNDC(hoverEv);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const anchor = this.cb.findMagneticAnchor?.(hoverEv.clientX, hoverEv.clientY, hoverEv.pointerType, this.raycaster);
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
  }

  onPointerMove(event) {
    // Strict pointer isolation BEFORE mutating NDC, lastClientPos, or strokePathPx
    if (shouldIgnorePointerDuringDraw(this, event)) {
      return;
    }

    // Strict pointerId isolation during PushPullGizmo drag
    if (this.activeHandlePointerId !== null) {
      if (event.pointerId !== this.activeHandlePointerId) return;
      this.setNDC(event);
      this.cb.onHandlePointerMove?.(this.ndc, event);
      return;
    }

    this.setNDC(event);

    const state = this.cb.getState();
    // Respect active toolbar tool even for stylus hover (do not run snap pipeline in Select/Measure/Slice)
    const snapAllowed = state.snapEnabled && state.tool === 'sketch';

    if (this.lastClientPos && (this.drawing || event.pointerId === this.longPressPointerId)) {
      this.strokePathPx += Math.hypot(event.clientX - this.lastClientPos.x, event.clientY - this.lastClientPos.y);
      this.lastClientPos = { x: event.clientX, y: event.clientY };
      if (this.pointerStartClient && Math.hypot(event.clientX - this.pointerStartClient.x, event.clientY - this.pointerStartClient.y) >= 6) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
    }

    if (!this.drawing) {
      // Live rubber-band preview while placing Line / Polygon vertices (with 0°/45°/90° ±6°/±9° hysteresis)
      if (this.linePolyPts.length > 0 && this.linePolyPlane) {
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const safeHit = intersectWorkplaneSafe(this.raycaster.ray, this.linePolyPlane, { maxDistMm: 500 });
        if (safeHit.point) {
          let cur2D = this.workplane.projectPointTo2D(safeHit.point, this.linePolyPlane);
          if (state.snapEnabled) cur2D = snapPoint2DToGrid(cur2D, 5);
          const prev = this.linePolyPts[this.linePolyPts.length - 1];
          const prevDir = this.linePolyPts.length >= 2
            ? { x: prev.x - this.linePolyPts[this.linePolyPts.length - 2].x, y: prev.y - this.linePolyPts[this.linePolyPts.length - 2].y }
            : null;
          let label;
          if (state.snapEnabled) {
            const ang = snapAngle2D(prev, cur2D, {
              stepDeg: 45,
              enterThresholdDeg: 6,
              exitThresholdDeg: 9,
              lockedAxisDeg: this.lineAngleLock.deg,
              lockedIsPerp: this.lineAngleLock.isPerp,
              prevDir,
            });
            this.lineAngleLock = { deg: ang.lockedAxisDeg, isPerp: ang.isPerp };
            if (ang.snapped) {
              cur2D = ang.point;
              const segLen = Math.hypot(cur2D.x - prev.x, cur2D.y - prev.y);
              label = ang.isPerp ? `L: ${segLen.toFixed(1)} mm · ⊥ 90°` : `L: ${segLen.toFixed(1)} mm · ${ang.angleDeg}°`;
              this.cb.onAxisGuideChange?.(prev, cur2D, this.linePolyPlane);
            } else {
              const segLen = Math.hypot(cur2D.x - prev.x, cur2D.y - prev.y);
              label = `L: ${segLen.toFixed(1)} mm`;
              this.cb.onAxisGuideChange?.(null, null, null);
            }
          } else {
            this.lineAngleLock = { deg: null, isPerp: false };
            const segLen = Math.hypot(cur2D.x - prev.x, cur2D.y - prev.y);
            label = `L: ${segLen.toFixed(1)} mm`;
            this.cb.onAxisGuideChange?.(null, null, null);
          }
          const preview = [...this.linePolyPts, cur2D];
          this.cb.onStrokeUpdate?.(preview, this.linePolyPlane, event.clientX, event.clientY, label);
        }
        return;
      }

      if (snapAllowed) {
        // Coalesce high-rate (120 Hz) hover snapping to once per display frame
        this._pendingHover = {
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType: event.pointerType,
        };
        if (!this._hoverRafId && typeof requestAnimationFrame === 'function') {
          this._hoverRafId = requestAnimationFrame(() => {
            this._hoverRafId = null;
            const ev = this._pendingHover;
            this._pendingHover = null;
            if (ev) this.processHoverMove(ev);
          });
        } else if (typeof requestAnimationFrame !== 'function') {
          const ev = this._pendingHover;
          this._pendingHover = null;
          if (ev) this.processHoverMove(ev);
        }
      } else {
        this.cb.clearSnapIndicator?.();
        this.cb.onHoverFeatureEdge?.(null, null);
        this.cb.onGrazingAngleChange?.(false);
        this.cb.onHoverLeave?.();
      }
      return;
    }

    // Mid-stroke snap suppression: only Rect/Circle pull magnetically during pointermove;
    // Freehand stays completely smooth and snaps cleanly on pointerdown and pointerup.
    const allowMoveSnap = shouldSnapDuringMove(this.strokeMode, snapAllowed);
    const snapHit = allowMoveSnap
      ? this.cb.findMagneticAnchor?.(event.clientX, event.clientY, event.pointerType, this.raycaster)
      : null;

    let hitPt = new THREE.Vector3();
    if (snapHit) {
      hitPt.copy(projectWorldPointOntoPlane(snapHit.point, this.strokePlane));
      this.endSnapPoint = hitPt.clone();
      this.endSnappedToSolid = Boolean(snapHit.solidId);
      this.cb.onGrazingAngleChange?.(false);
    } else {
      this.endSnapPoint = null;
      this.endSnappedToSolid = false;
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

    // If Hold-to-Snap already triggered, live-adjust the snapped shape while dragging!
    if (this.quickShape) {
      this.quickShape = adjustQuickShapeLive(this.quickShape, p2);
      const dispPts = this.quickShape.closed
        ? [...this.quickShape.points, this.quickShape.points[0]]
        : this.quickShape.points;
      this.cb.onStrokeUpdate?.(dispPts, this.strokePlane, event.clientX, event.clientY, this.quickShape.label, true);
      return;
    }

    // 1-frame Digitizer Spike Guard + low-latency One-Euro Stabilizer on Freehand strokes
    const nowMs = event.timeStamp || performance.now();
    if (this.strokeMode === 'sketch') {
      const accepted = this.spikeGuard.process(p2, { x: event.clientX, y: event.clientY }, nowMs);
      if (accepted.length === 0) return; // held pending next sample to reject 1-frame glitch
      let pushed = false;
      for (const sample of accepted) {
        const filteredPt = this.stabilizer.filter(sample, sample.timestampMs);
        const last = this.rawPoints2D[this.rawPoints2D.length - 1];
        if (!last || Math.hypot(filteredPt.x - last.x, filteredPt.y - last.y) >= 0.6) {
          this.rawPoints2D.push(filteredPt);
          pushed = true;
        }
      }
      if (pushed) {
        this.cb.onStrokeUpdate?.(this.rawPoints2D, this.strokePlane, event.clientX, event.clientY);
      }
    } else {
      const last = this.rawPoints2D[this.rawPoints2D.length - 1];
      if (!last || Math.hypot(p2.x - last.x, p2.y - last.y) >= 0.6) {
        this.rawPoints2D.push(p2);
        this.cb.onStrokeUpdate?.(this.rawPoints2D, this.strokePlane, event.clientX, event.clientY);
      }
    }

    // Arm Forgiving Hold-to-Snap (~380 ms): only reset timer when pointer moves > 10 px (pen/touch) or > 6 px (mouse)
    // from holdAnchorClient so natural tablet stylus micro-tremor never cancels Hold-to-Snap!
    if (this.strokeMode === 'sketch' && this.strokePathPx >= 12) {
      const holdRadiusPx = event.pointerType === 'pen' || event.pointerType === 'touch' ? 10 : 6;
      const movedFromHoldAnchor = !this.holdAnchorClient ||
        Math.hypot(event.clientX - this.holdAnchorClient.x, event.clientY - this.holdAnchorClient.y) > holdRadiusPx;

      if (movedFromHoldAnchor) {
        this.holdAnchorClient = { x: event.clientX, y: event.clientY };
        clearTimeout(this.holdTimer);
        const holdX = event.clientX;
        const holdY = event.clientY;
        this.holdTimer = setTimeout(() => {
          if (!this.drawing || this.quickShape || this.strokeMode !== 'sketch') return;
          if (this.lastClientPos && Math.hypot(this.lastClientPos.x - holdX, this.lastClientPos.y - holdY) > holdRadiusPx) return;
          const snapped = detectQuickShape(this.rawPoints2D);
          if (snapped.snapped) {
            this.quickShape = snapped;
            const dispPts = snapped.closed ? [...snapped.points, snapped.points[0]] : snapped.points;
            this.cb.onStrokeUpdate?.(dispPts, this.strokePlane, holdX, holdY, snapped.label, true);
            this.cb.onQuickShapeSnap?.(snapped);
          }
        }, 380);
      }
    }
  }

  onPointerUp(event) {
    if (event.pointerType === 'touch') {
      this.activeTouches.delete(event.pointerId);
    }

    // Strict pointerId isolation during PushPullGizmo drag
    if (this.activeHandlePointerId !== null) {
      if (event.pointerId !== this.activeHandlePointerId) return;
      const pid = this.activeHandlePointerId;
      this.activeHandlePointerId = null;
      try { this.canvas.releasePointerCapture?.(pid); } catch {}
      this.clearTimers();
      this.cb.onHandlePointerUp?.(event);
      if (!this.cb.isTransformDragging?.()) {
        this.controls.enabled = true;
      }
      return;
    }

    // Strict pointer isolation: lifting a stray palm/finger while stylus is drawing must NOT affect active stroke or timers!
    if (shouldIgnorePointerDuringDraw(this, event)) {
      return;
    }

    this.clearTimers();
    this.pointerStartClient = null;
    this.lastClientPos = null;
    this.longPressPointerId = null;

    if (this.longPressTriggered) {
      this.longPressTriggered = false;
      this.pointerDownPos = null;
      return;
    }

    if (this.cb.onHandlePointerUp && this.cb.onHandlePointerUp(event)) {
      if (!this.cb.isTransformDragging?.()) {
        this.controls.enabled = true;
      }
      return;
    }

    if (this.drawing && event.pointerId === this.activeDrawPointerId) {
      const pts = this.rawPoints2D;
      const plane = this.strokePlane;
      const qs = this.quickShape;
      const state = this.cb.getState();

      // End-of-stroke clean snap for Freehand (`sketch`) so closing/joining stays exact without mid-stroke pull
      this.spikeGuard.flush();
      if (this.strokeMode === 'sketch' && !qs?.snapped && state.snapEnabled && pts.length >= 2) {
        this.setNDC(event);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const endAnchor = this.cb.findMagneticAnchor?.(event.clientX, event.clientY, event.pointerType, this.raycaster);
        if (endAnchor) {
          const snappedWorld = projectWorldPointOntoPlane(endAnchor.point, plane);
          this.endSnapPoint = snappedWorld.clone();
          this.endSnappedToSolid = Boolean(endAnchor.solidId);
          const end2D = this.workplane.projectPointTo2D(snappedWorld, plane);
          const last = pts[pts.length - 1];
          if (Math.hypot(end2D.x - last.x, end2D.y - last.y) >= 0.25) {
            pts.push(end2D);
          } else {
            pts[pts.length - 1] = end2D;
          }
        }
      }

      const snapInfo = {
        startSnapPoint: this.startSnapPoint,
        endSnapPoint: this.endSnapPoint,
        hostSolidId: this.strokeHostSolidId,
        startSnappedToSolid: this.startSnappedToSolid,
        endSnappedToSolid: this.endSnappedToSolid,
      };
      this.drawing = false;
      this.activeDrawPointerType = null;
      this.activeDrawPointerId = null;
      this.startSnapPoint = null;
      this.endSnapPoint = null;
      this.strokeHostSolidId = null;
      this.quickShape = null;
      this.controls.enabled = true;
      this.cb.onStrokeDrawingStateChange?.(false);
      this.cb.onAxisGuideChange?.(null, null, null);
      this.cb.clearSnapIndicator?.();
      this.canvas.releasePointerCapture?.(event.pointerId);
      if (qs && qs.snapped) {
        this.cb.onShapeComplete?.(qs.kind, { points: qs.points, closed: qs.closed }, plane, snapInfo);
      } else if (pts.length >= 2) {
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
    if (this.activeHandlePointerId !== null && event.pointerId === this.activeHandlePointerId) {
      this.cancelHandleDrag();
      return;
    }
    if (this.drawing && event.pointerId === this.activeDrawPointerId) {
      this.cancelStroke();
      return;
    }
    if (!this.drawing && (this.longPressPointerId === null || event.pointerId === this.longPressPointerId)) {
      this.clearTimers();
      this.pointerStartClient = null;
      this.lastClientPos = null;
      this.pointerDownPos = null;
      this.longPressPointerId = null;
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
    this.clearTimers();
    this.spikeGuard.flush();
    const prevId = this.activeDrawPointerId;
    this.drawing = false;
    this.activeDrawPointerType = null;
    this.activeDrawPointerId = null;
    this.startSnapPoint = null;
    this.endSnapPoint = null;
    this.quickShape = null;
    this.strokeMode = 'sketch';
    this.shapeAnchor2D = null;
    this.pointerStartClient = null;
    this.lastClientPos = null;
    this.longPressPointerId = null;
    this.rawPoints2D = [];
    if (prevId !== null) {
      try { this.canvas.releasePointerCapture?.(prevId); } catch {}
    }
    if (!this.cb.isTransformDragging?.()) {
      this.controls.enabled = true;
    }
    this.cb.onStrokeDrawingStateChange?.(false);
    this.cb.onGrazingAngleChange?.(false);
    this.cb.onAxisGuideChange?.(null, null, null);
    this.cb.clearSnapIndicator?.();
    this.cb.onStrokeCancel?.();
  }

  dispose() {
    if (this._hoverRafId) {
      cancelAnimationFrame(this._hoverRafId);
      this._hoverRafId = null;
    }
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown, { capture: true });
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('lostpointercapture', this.handleLostPointerCapture);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerCancel);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleFocusLoss);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}
