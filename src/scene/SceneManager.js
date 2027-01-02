import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { plane2DTo3D } from '../geometry/manifold.js';
import { getSolidMaterial } from '../geometry/materials.js';
import { WorkplaneManager, computeLookAtPlaneCameraPose } from '../interaction/workplane.js';
import { PushPullGizmo } from '../interaction/pushPullGizmo.js';
import { MeasureTool } from '../interaction/measureTool.js';
import { LiveDimensionOverlay } from '../interaction/liveDimension.js';
import { SketchSnapManager } from '../interaction/sketchSnap.js';
import { SketchReticle } from '../interaction/sketchReticle.js';
import { ReferenceImageManager } from './referenceImage.js';
import { ViewCubeController, getViewCubePose, computeZoomToFitPose, getNearestViewCubeFace } from '../ui/ViewCube.js';
import { getSketchWorldPoints } from '../sketch/chain.js';

/**
 * Helper that listens for `webglcontextcreationerror` on `canvas` while invoking `tryCreateFn`.
 * Captures real browser statusMessage diagnostics even when the WebGL library throws a generic error.
 */
export function captureWebGLCreationError(canvas, tryCreateFn) {
  let statusMessage = '';
  const onCreationError = (ev) => {
    if (ev && typeof ev.statusMessage === 'string' && ev.statusMessage.trim()) {
      statusMessage = ev.statusMessage.trim();
    }
  };
  canvas?.addEventListener?.('webglcontextcreationerror', onCreationError, false);
  try {
    const result = tryCreateFn(canvas);
    return { ok: true, result, statusMessage };
  } catch (error) {
    return { ok: false, error, statusMessage: statusMessage || error?.message || '' };
  } finally {
    canvas?.removeEventListener?.('webglcontextcreationerror', onCreationError, false);
  }
}

function replaceWithFreshCanvas(canvas) {
  if (canvas && canvas.parentNode && typeof canvas.cloneNode === 'function') {
    const fresh = canvas.cloneNode(false);
    canvas.parentNode.replaceChild(fresh, canvas);
    return fresh;
  }
  return canvas;
}

/**
 * 3-tier resilient WebGL renderer factory with real `webglcontextcreationerror` diagnostics:
 * - Tier 1 (Standard): antialias: true
 * - Tier 2 (Lightweight, fresh <canvas>): antialias: false, failIfMajorPerformanceCaveat: false
 * - Tier 3 (Ultra-Lightweight after 250 ms delay, fresh <canvas>): alpha: false, stencil: false, pixelRatio: 1
 */
export async function createWebGLRendererWithDiagnostics(canvas, options = {}) {
  const retryDelayMs = options.retryDelayMs ?? 250;
  const creationErrors = [];
  const makeRenderer = options.makeRenderer || ((opts) => new THREE.WebGLRenderer(opts));

  // Tier 1: Standard
  const t1 = captureWebGLCreationError(canvas, (c) =>
    makeRenderer({
      canvas: c,
      antialias: true,
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    })
  );
  if (t1.ok) {
    return { renderer: t1.result, canvas, tier: 1, ultraLight: false, creationErrors };
  }
  if (t1.statusMessage) creationErrors.push(`Tier 1: ${t1.statusMessage}`);

  // Tier 2: Lightweight on fresh <canvas>
  const c2 = replaceWithFreshCanvas(canvas);
  const t2 = captureWebGLCreationError(c2, (c) =>
    makeRenderer({
      canvas: c,
      antialias: false,
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false,
      preserveDrawingBuffer: false,
    })
  );
  if (t2.ok) {
    return { renderer: t2.result, canvas: c2, tier: 2, ultraLight: false, creationErrors };
  }
  if (t2.statusMessage) creationErrors.push(`Tier 2: ${t2.statusMessage}`);

  // Tier 3: Ultra-Lightweight after short GPU recovery delay on fresh <canvas>
  if (retryDelayMs > 0) {
    await new Promise((r) => setTimeout(r, retryDelayMs));
  }
  const c3 = replaceWithFreshCanvas(c2);
  const t3 = captureWebGLCreationError(c3, (c) =>
    makeRenderer({
      canvas: c,
      antialias: false,
      alpha: false,
      stencil: false,
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false,
      preserveDrawingBuffer: false,
    })
  );
  if (t3.ok) {
    return { renderer: t3.result, canvas: c3, tier: 3, ultraLight: true, creationErrors };
  }
  if (t3.statusMessage) creationErrors.push(`Tier 3: ${t3.statusMessage}`);

  const err = new Error(
    'Your browser could not allocate a WebGL 3D context (often caused by too many open 3D tabs or a recent GPU reset). Close extra tabs and restart your browser — your drawing is safely saved.'
  );
  err.technicalDetail = creationErrors.join(' | ') || t3.error?.message || 'Unknown WebGL initialization error';
  err.creationErrors = creationErrors;
  throw err;
}

function createResilientWebGLRendererSync(canvas) {
  const creationErrors = [];
  const t1 = captureWebGLCreationError(canvas, (c) =>
    new THREE.WebGLRenderer({
      canvas: c,
      antialias: true,
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    })
  );
  if (t1.ok) return { renderer: t1.result, canvas, tier: 1, ultraLight: false, creationErrors };
  if (t1.statusMessage) creationErrors.push(`Tier 1: ${t1.statusMessage}`);

  const c2 = replaceWithFreshCanvas(canvas);
  const t2 = captureWebGLCreationError(c2, (c) =>
    new THREE.WebGLRenderer({
      canvas: c,
      antialias: false,
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false,
      preserveDrawingBuffer: false,
    })
  );
  if (t2.ok) return { renderer: t2.result, canvas: c2, tier: 2, ultraLight: false, creationErrors };
  if (t2.statusMessage) creationErrors.push(`Tier 2: ${t2.statusMessage}`);

  const err = new Error(
    'Your browser could not allocate a WebGL 3D context (often caused by too many open 3D tabs or a recent GPU reset). Close extra tabs and restart your browser — your drawing is safely saved.'
  );
  err.technicalDetail = creationErrors.join(' | ') || t2.error?.message || 'Unknown WebGL initialization error';
  throw err;
}

export class SceneManager {
  constructor(canvas, callbacks, prebuiltWebGL = null) {
    this.canvas = canvas;
    this.cb = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0e14);

    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 5000);
    this.camera.position.set(115, 95, 130);

    const webgl = prebuiltWebGL || createResilientWebGLRendererSync(canvas);
    this.renderer = webgl.renderer;
    this.canvas = webgl.canvas;
    this.webglTier = webgl.tier || 1;
    canvas = this.canvas;
    if (webgl.ultraLight) {
      this.renderer.shadowMap.enabled = false;
      this.renderer.setPixelRatio(1);
    } else {
      const isCoarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
      const maxPixelRatio = isCoarse ? 1.5 : 2;
      this.renderer.setPixelRatio(Math.max(1, Math.min(window.devicePixelRatio || 1, maxPixelRatio)));
    }
    this.renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);

    // Cleanly dispose GPU resources only on non-bfcache page destruction (never on bfcache/beforeunload)
    this.handleUnload = (e) => {
      if (e && e.persisted) return;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      try {
        this.renderer.dispose();
      } catch {}
    };
    window.addEventListener('pagehide', this.handleUnload);
    this.contextLost = false;
    this.needsRender = true;
    this.isDrawingStroke = false;
    this.rafId = null;
    this._inAnimate = false;
    this._animateCount = 0;
    this.canvasRect = null;
    this.animate = this.animate.bind(this);

    this.handleContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.cb.onContextLost?.();
    };
    this.handleContextRestored = () => {
      this.contextLost = false;
      this.resize();
      this.cb.onContextRestored?.();
      this.requestRender();
    };
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    // Studio Lighting
    const hemi = new THREE.HemisphereLight(0xe2eeff, 0x1e2536, 0.85);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(140, 220, 120);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.45);
    rim.position.set(-140, 60, -160);
    this.scene.add(rim);

    // Subtle world origin axes
    const axes = new THREE.AxesHelper(24);
    axes.position.set(0, 0.05, 0);
    this.axes = axes;
    this.scene.add(axes);

    // OrbitControls: right-drag / 1-finger touch orbits, 2-finger zooms/pans
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    this.controls.target.set(0, 12, 0);
    this.cameraAnim = null;
    this.controls.addEventListener('start', () => {
      if (this.cameraAnim) {
        this.cameraAnim = null;
        this.camera.up.set(0, 1, 0);
      }
      this.requestRender();
    });
    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    // TransformControls (Three.js r179+: add .getHelper() to scene, NOT transformControls directly)
    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setSize(0.75);
    this.transformHelper = this.transformControls.getHelper();
    this.scene.add(this.transformHelper);

    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !e.value;
      if (!e.value) {
        this.cb.onTransformCommit?.();
      }
    });
    this.transformControls.addEventListener('objectChange', () => {
      this.cb.onTransformChange?.();
      this.requestRender();
    });

    // Guard TransformControls against tablet pointercancel (Three.js does not listen for pointercancel)
    this.handleTransformPointerCancel = () => {
      if (this.transformControls?.dragging) {
        try {
          this.transformControls.pointerUp(null);
        } catch {}
        this.controls.enabled = true;
        this.requestRender();
      }
    };
    canvas.addEventListener('pointercancel', this.handleTransformPointerCancel);

    this.workplane = new WorkplaneManager(this.scene);
    this.pushPull = new PushPullGizmo(this.scene, this.camera, canvas, {
      onCommit: (sketch, height) => this.cb.onPushPullCommit?.(sketch, height),
      onSolidPushPullCommit: (solid, height) => this.cb.onSolidPushPullCommit?.(solid, height),
      onSolidThicknessCommit: (solid, height) => this.cb.onSolidThicknessCommit?.(solid, height),
      onRibbonDimsCommit: (solid, w, t) => this.cb.onRibbonDimsCommit?.(solid, w, t),
      onLiveSessionDepthCommit: (val) => this.cb.onLiveSessionDepthCommit?.(val),
      onPreviewChange: () => this.requestRender(),
    });
    this.measureTool = new MeasureTool(this.scene, this.camera, document.getElementById('measure-label'));
    this.liveDim = new LiveDimensionOverlay(this.camera, canvas, {
      onCommitDimension: (id, v1, field, v2) => this.cb.onCommitSketchDimension?.(id, v1, field, v2),
    });
    this.snapMgr = new SketchSnapManager(document.getElementById('snap-indicator'));
    this.reticle = new SketchReticle(this.scene, this.camera, canvas, document.getElementById('reticle-height-label'));
    this.refImage = new ReferenceImageManager(this.scene);
    this.viewCube = new ViewCubeController(document.getElementById('viewcube-widget'), {
      onSelectFace: (face) => this.cb.onViewCubeFace?.(face),
      onFitView: () => this.cb.onViewCubeFit?.(),
      getCurrentFace: () => this.viewCube?.activeFace || getNearestViewCubeFace(this.camera.position, this.controls.target),
      onDragOrbit: (dx, dy) => this.orbitCameraByDelta(dx, dy),
    });
    this.slicePreviewGroup = new THREE.Group();
    this.slicePreviewGroup.name = 'SlicePreviewGroup';
    this.scene.add(this.slicePreviewGroup);

    // Mirror plane indicators
    this.mirrorPlanes = {
      x: this.createMirrorPlaneMesh(0xef4444, new THREE.Euler(0, Math.PI / 2, 0)),
      y: this.createMirrorPlaneMesh(0x10b981, new THREE.Euler(Math.PI / 2, 0, 0)),
      z: this.createMirrorPlaneMesh(0x3b82f6, new THREE.Euler(0, 0, 0)),
    };
    Object.values(this.mirrorPlanes).forEach((m) => this.scene.add(m));

    // Containers
    this.sketchesGroup = new THREE.Group();
    this.sketchesGroup.name = 'SketchesGroup';
    this.solidsGroup = new THREE.Group();
    this.solidsGroup.name = 'SolidsGroup';
    this.scene.add(this.sketchesGroup, this.solidsGroup);

    this.sketchObjects = new Map();
    this.solidMeshes = new Map();
    this.raycaster = new THREE.Raycaster();

    // Reusable pre-allocated live stroke preview buffer (zero per-frame geometry allocation)
    this.previewMaxPoints = 2048;
    const previewGeo = new THREE.BufferGeometry();
    previewGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.previewMaxPoints * 3), 3));
    previewGeo.setDrawRange(0, 0);
    const previewMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 });
    this.previewLine = new THREE.Line(previewGeo, previewMat);
    this.previewLine.visible = false;
    this.previewLine.frustumCulled = false;
    this.scene.add(this.previewLine);

    // Pre-allocated live Mirror X preview line (zero per-frame allocation)
    const mirrorGeo = new THREE.BufferGeometry();
    mirrorGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.previewMaxPoints * 3), 3));
    mirrorGeo.setDrawRange(0, 0);
    const mirrorMat = new THREE.LineBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.85 });
    this.previewMirrorLine = new THREE.Line(mirrorGeo, mirrorMat);
    this.previewMirrorLine.visible = false;
    this.previewMirrorLine.frustumCulled = false;
    this.scene.add(this.previewMirrorLine);

    // Pre-allocated 2-vertex cyan highlight line for snapped true outer feature edges
    const hovEdgeGeo = new THREE.BufferGeometry();
    hovEdgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const hovEdgeMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true, opacity: 0.95 });
    this.hoveredEdgeLine = new THREE.Line(hovEdgeGeo, hovEdgeMat);
    this.hoveredEdgeLine.visible = false;
    this.hoveredEdgeLine.renderOrder = 992;
    this.scene.add(this.hoveredEdgeLine);

    // Pre-allocated 2-vertex axis alignment guide line for 0°/45°/90° & perpendicular lock
    const axisGuideGeo = new THREE.BufferGeometry();
    axisGuideGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const axisGuideMat = new THREE.LineBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.65, depthTest: false });
    this.axisGuideLine = new THREE.Line(axisGuideGeo, axisGuideMat);
    this.axisGuideLine.visible = false;
    this.axisGuideLine.renderOrder = 991;
    this.scene.add(this.axisGuideLine);

    // Shared crisp feature-edge material for solid outlines (15° threshold)
    this.solidEdgeMat = new THREE.LineBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.55 });
    this.solidEdgeSelMat = new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.85 });

    // Resize handling
    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) {
      this.resizeObserver.observe(canvas.parentElement);
    }
    this.resize();
    this.requestRender();
  }

  createMirrorPlaneMesh(color, euler) {
    const geo = new THREE.PlaneGeometry(180, 180);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.copy(euler);
    mesh.visible = false;
    return mesh;
  }

  updateMirrorVisuals(mirror) {
    this.mirrorPlanes.x.visible = Boolean(mirror.x);
    this.mirrorPlanes.y.visible = Boolean(mirror.y);
    this.mirrorPlanes.z.visible = Boolean(mirror.z);
  }

  getCanvasRect() {
    if (!this.canvasRect && this.canvas) {
      this.canvasRect = this.canvas.getBoundingClientRect();
    }
    return this.canvasRect;
  }

  isTransformDragging() {
    return Boolean(this.transformControls?.dragging || this.transformControls?.axis);
  }

  safeDetachTransformControls() {
    if (this.transformControls?.dragging) {
      try {
        this.transformControls.pointerUp(null);
      } catch {}
      this.controls.enabled = true;
    }
    this.transformControls.detach();
  }

  resize() {
    const parent = this.canvas.parentElement;
    const width = parent ? parent.clientWidth : window.innerWidth;
    const height = parent ? parent.clientHeight : window.innerHeight;
    if (width < 2 || height < 2) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.canvasRect = this.canvas.getBoundingClientRect();
    this.requestRender();
  }

  requestRender() {
    if (this.contextLost) return;
    this.needsRender = true;
    if (!this._inAnimate && !this.rafId) {
      this.rafId = requestAnimationFrame(this.animate);
    }
  }

  /**
   * Smoothly orbits the 3D camera around controls.target when dragging directly on the ViewCube.
   */
  orbitCameraByDelta(dxPx, dyPx) {
    if (this.cameraAnim) this.cameraAnim = null;
    if (this.viewCube) this.viewCube.activeFace = null;
    this.camera.up.set(0, 1, 0);
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta -= dxPx * 0.012;
    spherical.phi = Math.max(0.08, Math.min(Math.PI - 0.08, spherical.phi - dyPx * 0.012));
    offset.setFromSpherical(spherical);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.viewCube?.syncFromCamera(this.camera);
    this.requestRender();
  }

  /**
   * Smoothly animates the camera to a ViewCube face (FRONT/BACK/RIGHT/LEFT/TOP/BOTTOM)
   * or 3D Isometric Home ('ISO').
   */
  alignCameraToViewCubeFace(face, durationMs = 250) {
    const curDist = this.camera.position.distanceTo(this.controls.target);
    const targetDist = Math.max(85, Math.min(320, curDist || 160));
    const pose = getViewCubePose(face, this.controls.target, targetDist);
    if (this.viewCube) {
      this.viewCube.activeFace = face === 'ISO' ? null : String(face).toUpperCase();
    }

    if (durationMs <= 0) {
      this.cameraAnim = null;
      this.camera.position.copy(pose.position);
      this.controls.target.copy(pose.target);
      this.camera.up.copy(pose.up);
      this.camera.lookAt(pose.target);
      this.controls.update();
      this.viewCube?.syncFromCamera(this.camera);
      this.requestRender();
      return pose;
    }

    this.cameraAnim = {
      startTime: performance.now(),
      durationMs,
      fromPos: this.camera.position.clone(),
      toPos: pose.position,
      fromTarget: this.controls.target.clone(),
      toTarget: pose.target,
      fromUp: this.camera.up.clone(),
      toUp: pose.up,
    };
    this.requestRender();
    return pose;
  }

  /**
   * Smoothly frames selected objects (or all visible scene geometry if none selected).
   */
  zoomToFit(selectedIds = [], durationMs = 250) {
    const box = new THREE.Box3();
    const idSet = new Set(selectedIds || []);

    const expandFromObjects = (filterSelected) => {
      for (const [id, mesh] of this.solidMeshes.entries()) {
        if (!mesh.visible) continue;
        if (filterSelected && !idSet.has(id)) continue;
        mesh.updateWorldMatrix(true, false);
        box.expandByObject(mesh);
      }
      for (const [id, line] of this.sketchObjects.entries()) {
        if (!line.visible) continue;
        if (filterSelected && !idSet.has(id)) continue;
        line.updateWorldMatrix(true, false);
        box.expandByObject(line);
      }
    };

    if (idSet.size > 0) expandFromObjects(true);
    if (box.isEmpty()) expandFromObjects(false);

    const pose = computeZoomToFitPose(box, this.camera.position, this.controls.target, this.camera.fov || 42, 1.45);
    if (durationMs <= 0) {
      this.cameraAnim = null;
      this.camera.position.copy(pose.position);
      this.controls.target.copy(pose.target);
      this.controls.update();
      this.viewCube?.syncFromCamera(this.camera);
      this.requestRender();
      return pose;
    }

    this.cameraAnim = {
      startTime: performance.now(),
      durationMs,
      fromPos: this.camera.position.clone(),
      toPos: pose.position,
      fromTarget: this.controls.target.clone(),
      toTarget: pose.target,
      fromUp: this.camera.up.clone(),
      toUp: this.camera.up.clone(),
    };
    this.requestRender();
    return pose;
  }

  /**
   * Smoothly aligns the camera 90° perpendicular to the active workplane (~250 ms).
   */
  alignCameraToWorkplane(durationMs = 250) {
    const plane = this.workplane.getActivePlane(true);
    const curDist = this.camera.position.distanceTo(this.controls.target);
    const targetDist = Math.max(80, Math.min(320, curDist || 160));
    const pose = computeLookAtPlaneCameraPose(plane, targetDist);

    if (durationMs <= 0) {
      this.cameraAnim = null;
      this.camera.position.copy(pose.position);
      this.controls.target.copy(pose.target);
      this.camera.up.copy(pose.up);
      this.camera.lookAt(pose.target);
      this.controls.update();
      this.requestRender();
      return pose;
    }

    this.cameraAnim = {
      startTime: performance.now(),
      durationMs,
      fromPos: this.camera.position.clone(),
      toPos: pose.position,
      fromTarget: this.controls.target.clone(),
      toTarget: pose.target,
      fromUp: this.camera.up.clone(),
      toUp: pose.up,
    };
    this.requestRender();
    return pose;
  }

  animate() {
    this.rafId = null;
    if (this.contextLost) return;
    this._inAnimate = true;
    this._animateCount++;

    let keepGoing = false;
    try {
      if (this.cameraAnim) {
        const a = this.cameraAnim;
        const t = Math.min(1, (performance.now() - a.startTime) / a.durationMs);
        const ease = 1 - Math.pow(1 - t, 3);
        this.camera.position.lerpVectors(a.fromPos, a.toPos, ease);
        this.controls.target.lerpVectors(a.fromTarget, a.toTarget, ease);
        this.camera.up.lerpVectors(a.fromUp, a.toUp, ease).normalize();
        if (t >= 1) this.cameraAnim = null;
        else keepGoing = true;
        this.needsRender = true;
      }

      // Check damping motion (re-entrant 'change' -> requestRender is coalesced via _inAnimate)
      const prevCamPos = this._prevCamPos || (this._prevCamPos = this.camera.position.clone());
      const prevTarget = this._prevTarget || (this._prevTarget = this.controls.target.clone());
      this.controls.update();
      if (prevCamPos.distanceToSquared(this.camera.position) > 1e-6 || prevTarget.distanceToSquared(this.controls.target) > 1e-6) {
        prevCamPos.copy(this.camera.position);
        prevTarget.copy(this.controls.target);
        this.needsRender = true;
        keepGoing = true;
      }

      // Auto-Plane updates only when NOT actively drawing a stroke
      if (!this.isDrawingStroke && this.workplane.updateFromCamera(this.camera)) {
        this.cb.onWorkplaneChange?.(this.workplane.getActivePlane().label);
        this.needsRender = true;
      }

      if (this.needsRender) {
        this.needsRender = false;
        this.camera.updateMatrixWorld();
        const camEls = this.camera.matrixWorld.elements;
        const lastEls = this._lastSyncedCamEls;
        let camChanged = !lastEls;
        if (!camChanged) {
          for (let i = 0; i < 16; i++) {
            if (Math.abs(camEls[i] - lastEls[i]) > 1e-6) {
              camChanged = true;
              break;
            }
          }
        }
        const vpW = this.canvas.clientWidth || this.canvas.width;
        const vpH = this.canvas.clientHeight || this.canvas.height;
        const vpChanged = this._lastVpW !== vpW || this._lastVpH !== vpH;

        if (camChanged) {
          if (!this._lastSyncedCamEls) this._lastSyncedCamEls = new Float32Array(16);
          this._lastSyncedCamEls.set(camEls);
          this.viewCube?.syncFromCamera(this.camera);
        }
        if (camChanged || vpChanged) {
          this._lastVpW = vpW;
          this._lastVpH = vpH;
          this.measureTool.updateLabelPosition(this.canvas);
          this.liveDim.updatePosition();
          this.reticle.updateLabelPosition();
          this.pushPull.updateBadgePosition?.();
        } else {
          // Still update active dynamic badges when objects move while camera is static
          this.liveDim.updatePosition();
          this.pushPull.updateBadgePosition?.();
        }
        this.renderer.render(this.scene, this.camera);
      }
    } finally {
      this._inAnimate = false;
    }

    if ((keepGoing || this.needsRender) && !this.rafId) {
      this.rafId = requestAnimationFrame(this.animate);
    }
  }

  setAxisGuide(a2D, b2D, plane) {
    if (!this.axisGuideLine) return;
    if (!a2D || !b2D || !plane) {
      if (this.axisGuideLine.visible) {
        this.axisGuideLine.visible = false;
        this.requestRender();
      }
      return;
    }
    const dx = b2D.x - a2D.x;
    const dy = b2D.y - a2D.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) {
      this.axisGuideLine.visible = false;
      return;
    }
    const ux = dx / len;
    const uy = dy / len;
    const p0 = plane2DTo3D({ x: a2D.x - ux * 120, y: a2D.y - uy * 120 }, plane);
    const p1 = plane2DTo3D({ x: a2D.x + ux * 120, y: a2D.y + uy * 120 }, plane);
    const attr = this.axisGuideLine.geometry.getAttribute('position');
    attr.setXYZ(0, p0.x, p0.y, p0.z);
    attr.setXYZ(1, p1.x, p1.y, p1.z);
    attr.needsUpdate = true;
    this.axisGuideLine.visible = true;
    this.requestRender();
  }

  updateLiveStroke(points2D, plane, mirrorX = false, snappedHighlight = false) {
    if (!points2D || points2D.length < 2) {
      this.clearLiveStroke();
      return;
    }
    this.previewLine.material.color.setHex(snappedHighlight ? 0x34d399 : 0xfbbf24);
    const count = Math.min(points2D.length, this.previewMaxPoints);
    const posAttr = this.previewLine.geometry.getAttribute('position');
    const mirrorAttr = this.previewMirrorLine.geometry.getAttribute('position');
    const o = plane.origin;
    const u = plane.uAxis;
    const v = plane.vAxis;
    for (let i = 0; i < count; i++) {
      const pt = points2D[i];
      const px = o.x + u.x * pt.x + v.x * pt.y;
      const py = o.y + u.y * pt.x + v.y * pt.y;
      const pz = o.z + u.z * pt.x + v.z * pt.y;
      posAttr.setXYZ(i, px, py, pz);
      if (mirrorX) {
        mirrorAttr.setXYZ(i, -px, py, pz);
      }
    }
    posAttr.needsUpdate = true;
    this.previewLine.geometry.setDrawRange(0, count);
    this.previewLine.visible = true;
    if (mirrorX) {
      mirrorAttr.needsUpdate = true;
      this.previewMirrorLine.geometry.setDrawRange(0, count);
      this.previewMirrorLine.visible = true;
    } else {
      this.previewMirrorLine.visible = false;
      this.previewMirrorLine.geometry.setDrawRange(0, 0);
    }
    this.requestRender();
  }

  clearLiveStroke() {
    if (this.previewLine) {
      this.previewLine.visible = false;
      this.previewLine.geometry.setDrawRange(0, 0);
    }
    if (this.previewMirrorLine) {
      this.previewMirrorLine.visible = false;
      this.previewMirrorLine.geometry.setDrawRange(0, 0);
    }
    this.requestRender();
  }

  syncSketches(sketchesMap, selectedIds, ghostMode = false) {
    const alive = new Set();
    for (const [id, sk] of sketchesMap.entries()) {
      alive.add(id);
      let line = this.sketchObjects.get(id);
      const isSelected = selectedIds.includes(id);
      const baseColor = isSelected ? 0x38bdf8 : sk.is3DPolyline ? 0xf472b6 : sk.type === 'circle' ? 0x34d399 : sk.type === 'rectangle' ? 0xa78bfa : 0xfbbf24;
      const color = ghostMode && !isSelected ? 0x64748b : baseColor;

      const srcPts = sk.is3DPolyline ? sk.points3D : (sk.mode === 'raw' ? sk.rawPoints : sk.points);
      const p0 = srcPts?.[0];
      const pLast = srcPts?.[srcPts.length - 1];
      const pl = sk.plane;
      const geomKey =
        `${sk.is3DPolyline ? 1 : 0}|${sk.mode}|${sk.closed ? 1 : 0}|${srcPts?.length || 0}|` +
        `${p0 ? `${p0.x},${p0.y},${p0.z ?? 0}` : ''}|${pLast ? `${pLast.x},${pLast.y},${pLast.z ?? 0}` : ''}|` +
        `${pl?.origin ? `${pl.origin.x},${pl.origin.y},${pl.origin.z}` : ''}`;

      if (!line) {
        const pts3 = getSketchWorldPoints(sk);
        if (sk.closed && pts3.length >= 3) {
          pts3.push(pts3[0].clone());
        }
        const geo = new THREE.BufferGeometry().setFromPoints(pts3);
        const mat = new THREE.LineBasicMaterial({
          color,
          transparent: ghostMode && !isSelected,
          opacity: ghostMode && !isSelected ? 0.3 : 1.0,
        });
        line = new THREE.Line(geo, mat);
        line.userData = { id, kind: 'sketch', srcPtsRef: srcPts, geomKey };
        this.sketchObjects.set(id, line);
        this.sketchesGroup.add(line);
      } else {
        if (line.userData.srcPtsRef !== srcPts || line.userData.geomKey !== geomKey) {
          const pts3 = getSketchWorldPoints(sk);
          if (sk.closed && pts3.length >= 3) {
            pts3.push(pts3[0].clone());
          }
          line.geometry.dispose();
          line.geometry = new THREE.BufferGeometry().setFromPoints(pts3);
          line.userData.srcPtsRef = srcPts;
          line.userData.geomKey = geomKey;
        }
        const wantTransparent = ghostMode && !isSelected;
        const wantOpacity = wantTransparent ? 0.3 : 1.0;
        if (line.material.color.getHex() !== color) {
          line.material.color.setHex(color);
        }
        if (line.material.transparent !== wantTransparent || line.material.opacity !== wantOpacity) {
          line.material.transparent = wantTransparent;
          line.material.opacity = wantOpacity;
          line.material.needsUpdate = true;
        }
      }
      line.visible = sk.visible;
    }

    for (const [id, obj] of this.sketchObjects.entries()) {
      if (!alive.has(id)) {
        this.sketchesGroup.remove(obj);
        obj.geometry.dispose();
        obj.material.dispose();
        this.sketchObjects.delete(id);
      }
    }
    this.requestRender();
  }

  setHoveredFeatureEdge(aWorld, bWorld) {
    if (!this.hoveredEdgeLine) return;
    if (!aWorld || !bWorld) {
      if (this.hoveredEdgeLine.visible) {
        this.hoveredEdgeLine.visible = false;
        this.requestRender();
      }
      return;
    }
    const attr = this.hoveredEdgeLine.geometry.getAttribute('position');
    attr.setXYZ(0, aWorld.x, aWorld.y, aWorld.z);
    attr.setXYZ(1, bWorld.x, bWorld.y, bWorld.z);
    attr.needsUpdate = true;
    this.hoveredEdgeLine.visible = true;
    this.requestRender();
  }

  attachFeatureEdgeOutline(mesh, geometry, isSelected) {
    if (mesh.userData.edgeOutline) {
      mesh.remove(mesh.userData.edgeOutline);
      mesh.userData.edgeOutline.geometry?.dispose();
      mesh.userData.edgeOutline = null;
    }
    try {
      const edgeGeo = new THREE.EdgesGeometry(geometry, 15);
      const outline = new THREE.LineSegments(edgeGeo, isSelected ? this.solidEdgeSelMat : this.solidEdgeMat);
      outline.raycast = () => {}; // Never interfere with raycasting
      mesh.add(outline);
      mesh.userData.edgeOutline = outline;
      mesh.userData.edgeOutlinePosVersion = geometry?.getAttribute?.('position')?.version ?? 0;
    } catch {}
  }

  syncSolids(solidsMap, selectedIds, materialMode, transformMode, tool) {
    const alive = new Set();
    for (const [id, solid] of solidsMap.entries()) {
      alive.add(id);
      let mesh = this.solidMeshes.get(id);
      const isSelected = selectedIds.includes(id);

      if (!mesh) {
        mesh = new THREE.Mesh(solid.geometry, getSolidMaterial(materialMode, isSelected, solid.colorIndex));
        mesh.userData = { id, kind: 'solid', name: solid.name };
        this.attachFeatureEdgeOutline(mesh, solid.geometry, isSelected);
        this.solidMeshes.set(id, mesh);
        this.solidsGroup.add(mesh);
      } else {
        mesh.userData.name = solid.name;
        const posVer = solid.geometry?.getAttribute?.('position')?.version ?? 0;
        if (mesh.geometry !== solid.geometry) {
          mesh.geometry.dispose?.();
          mesh.geometry = solid.geometry;
          this.attachFeatureEdgeOutline(mesh, solid.geometry, isSelected);
        } else if (mesh.userData.edgeOutlinePosVersion !== posVer) {
          this.attachFeatureEdgeOutline(mesh, solid.geometry, isSelected);
        } else if (mesh.userData.edgeOutline) {
          mesh.userData.edgeOutline.material = isSelected ? this.solidEdgeSelMat : this.solidEdgeMat;
        }
        mesh.material = getSolidMaterial(materialMode, isSelected, solid.colorIndex);
      }

      if (mesh.userData.edgeOutline) {
        mesh.userData.edgeOutline.visible = materialMode !== 'wireframe';
      }
      mesh.position.copy(solid.position);
      mesh.rotation.copy(solid.rotation);
      mesh.scale.copy(solid.scale);
      mesh.visible = solid.visible;
    }

    for (const [id, mesh] of this.solidMeshes.entries()) {
      if (!alive.has(id)) {
        if (this.transformControls.object === mesh) {
          this.transformControls.detach();
        }
        if (mesh.userData.edgeOutline) {
          mesh.remove(mesh.userData.edgeOutline);
          mesh.userData.edgeOutline.geometry?.dispose();
          mesh.userData.edgeOutline = null;
        }
        this.solidsGroup.remove(mesh);
        mesh.geometry?.dispose?.();
        this.solidMeshes.delete(id);
      }
    }

    // Attach TransformControls only when a single solid is selected and in Select/PushPull mode
    const primarySolidId = selectedIds.length === 1 && solidsMap.has(selectedIds[0]) ? selectedIds[0] : null;
    if (primarySolidId && (tool === 'select' || tool === 'pushpull')) {
      const target = this.solidMeshes.get(primarySolidId);
      if (target && target.visible) {
        this.transformControls.setMode(transformMode);
        this.transformControls.attach(target);
      } else {
        this.safeDetachTransformControls();
      }
    } else {
      this.safeDetachTransformControls();
    }
    this.requestRender();
  }

  syncPushPullHandle(sketchesMap, solidsMap, selectedIds, liveBoolSession = null) {
    if (liveBoolSession) {
      this.liveDim.attachToSketch(null);
      this.pushPull.attachToLiveSession(liveBoolSession);
      return;
    }
    if (selectedIds.length === 1 && sketchesMap.has(selectedIds[0])) {
      const sk = sketchesMap.get(selectedIds[0]);
      this.pushPull.attachToSketch(sk.is3DPolyline ? null : sk);
      this.liveDim.attachToSketch(sk.is3DPolyline ? null : sk);
    } else if (selectedIds.length === 1 && solidsMap?.has(selectedIds[0])) {
      const so = solidsMap.get(selectedIds[0]);
      this.liveDim.attachToSketch(null);
      this.pushPull.attachToSolid(so);
    } else {
      this.pushPull.attachToSketch(null);
      this.liveDim.attachToSketch(null);
    }
  }

  getVisibleSolidMeshes() {
    const out = [];
    for (const mesh of this.solidMeshes.values()) {
      if (mesh.visible) out.push(mesh);
    }
    return out;
  }

  pickSurfaceHit(ndc) {
    this.raycaster.setFromCamera(ndc, this.camera);
    const solidHits = this.raycaster.intersectObjects(this.getVisibleSolidMeshes(), false);
    if (solidHits.length === 0 || !solidHits[0].face) return null;
    const hit = solidHits[0];
    const faceNormalWorld = hit.face.normal
      .clone()
      .transformDirection(hit.object.matrixWorld)
      .normalize();
    return {
      id: hit.object.userData.id,
      point: hit.point.clone(),
      faceNormalWorld,
      hit,
    };
  }

  pickMeasurePoint(ndc) {
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.measureTool.pickPoint(this.raycaster, this.getVisibleSolidMeshes(), this.workplane);
  }

  pickObject(ndc) {
    this.raycaster.setFromCamera(ndc, this.camera);
    const solidHits = this.raycaster.intersectObjects(this.getVisibleSolidMeshes(), false);
    if (solidHits.length > 0) {
      return { id: solidHits[0].object.userData.id, kind: 'solid' };
    }
    const sketchLines = Array.from(this.sketchObjects.values()).filter((l) => l.visible);
    this.raycaster.params.Line.threshold = 4;
    const skHits = this.raycaster.intersectObjects(sketchLines, false);
    if (skHits.length > 0) {
      return { id: skHits[0].object.userData.id, kind: 'sketch' };
    }
    return null;
  }

  /**
   * Renders Front (+Z), Right (+X), Top (+Y), and Isometric views into a 2x2 labeled PNG data URL
   * without disturbing the active user camera or canvas size.
   */
  capture4ViewSnapshot(size = 768) {
    if (this.contextLost) return null;
    const half = Math.floor(size / 2);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = size;
    outCanvas.height = size;
    const ctx = outCanvas.getContext('2d');
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, 0, size, size);

    // Compute scene bounding box across visible solids & sketches
    const bb = new THREE.Box3();
    for (const m of this.getVisibleSolidMeshes()) {
      m.updateWorldMatrix(true, false);
      bb.expandByObject(m);
    }
    for (const l of this.sketchObjects.values()) {
      if (l.visible) bb.expandByObject(l);
    }
    if (bb.isEmpty()) {
      bb.set(new THREE.Vector3(-40, 0, -40), new THREE.Vector3(40, 40, 40));
    }

    const center = new THREE.Vector3();
    const span = new THREE.Vector3();
    bb.getCenter(center);
    bb.getSize(span);
    const maxDim = Math.max(span.x, span.y, span.z, 30);
    const dist = maxDim * 2.1;

    const views = [
      { label: 'FRONT (+Z)', x: 0, y: 0, pos: [center.x, center.y, center.z + dist], up: [0, 1, 0] },
      { label: 'RIGHT (+X)', x: half, y: 0, pos: [center.x + dist, center.y, center.z], up: [0, 1, 0] },
      { label: 'TOP (+Y)', x: 0, y: half, pos: [center.x, center.y + dist, center.z + 0.01], up: [0, 0, -1] },
      { label: 'ISOMETRIC', x: half, y: half, pos: [center.x + dist * 0.72, center.y + dist * 0.62, center.z + dist * 0.72], up: [0, 1, 0] },
    ];

    const savedHelperVis = this.transformHelper.visible;
    const savedPushVis = this.pushPull.group.visible;
    this.transformHelper.visible = false;
    this.pushPull.group.visible = false;

    const tempCam = new THREE.PerspectiveCamera(38, 1, 0.5, 5000);
    const prevSize = new THREE.Vector2();
    this.renderer.getSize(prevSize);
    const prevPixelRatio = this.renderer.getPixelRatio();

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(half, half, false);

    try {
      for (const v of views) {
        tempCam.position.set(...v.pos);
        tempCam.up.set(...v.up);
        tempCam.lookAt(center);
        this.renderer.render(this.scene, tempCam);
        ctx.drawImage(this.renderer.domElement, v.x, v.y, half, half);

        ctx.strokeStyle = '#283348';
        ctx.lineWidth = 2;
        ctx.strokeRect(v.x, v.y, half, half);
        ctx.fillStyle = 'rgba(11, 14, 20, 0.75)';
        ctx.fillRect(v.x + 8, v.y + 8, 96, 22);
        ctx.fillStyle = '#e8eef7';
        ctx.font = 'bold 11px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(v.label, v.x + 14, v.y + 23);
      }
      return outCanvas.toDataURL('image/png');
    } finally {
      // Restore renderer and helpers even if drawImage or render throws
      this.renderer.setPixelRatio(prevPixelRatio);
      this.renderer.setSize(prevSize.x, prevSize.y, false);
      this.transformHelper.visible = savedHelperVis;
      this.pushPull.group.visible = savedPushVis;
      if (!this.contextLost) {
        this.renderer.render(this.scene, this.camera);
      }
    }
  }

  showSlicePreview(partA, partB, smaller = 'A') {
    this.clearSlicePreview();
    const matA = new THREE.MeshStandardMaterial({
      color: smaller === 'A' ? 0xf87171 : 0x38bdf8,
      transparent: true,
      opacity: smaller === 'A' ? 0.5 : 0.85,
      roughness: 0.4,
    });
    const matB = new THREE.MeshStandardMaterial({
      color: smaller === 'B' ? 0xf87171 : 0x38bdf8,
      transparent: true,
      opacity: smaller === 'B' ? 0.5 : 0.85,
      roughness: 0.4,
    });
    const meshA = new THREE.Mesh(partA.clone(), matA);
    const meshB = new THREE.Mesh(partB.clone(), matB);
    this.slicePreviewGroup.add(meshA, meshB);
    this.requestRender();
  }

  clearSlicePreview() {
    while (this.slicePreviewGroup.children.length > 0) {
      const child = this.slicePreviewGroup.children.pop();
      child.geometry?.dispose();
      child.material?.dispose();
    }
    this.requestRender();
  }

  dispose() {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('pagehide', this.handleUnload);
    this.canvas.removeEventListener('pointercancel', this.handleTransformPointerCancel);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.previewLine?.geometry?.dispose();
    this.previewLine?.material?.dispose();
    this.previewMirrorLine?.geometry?.dispose();
    this.previewMirrorLine?.material?.dispose();
    this.hoveredEdgeLine?.geometry?.dispose();
    this.hoveredEdgeLine?.material?.dispose();
    this.axisGuideLine?.geometry?.dispose();
    this.axisGuideLine?.material?.dispose();
    this.solidEdgeMat?.dispose();
    this.solidEdgeSelMat?.dispose();
    this.axes?.geometry?.dispose();
    this.axes?.material?.dispose();
    for (const mesh of this.solidMeshes.values()) {
      if (mesh.userData.edgeOutline) {
        mesh.remove(mesh.userData.edgeOutline);
        mesh.userData.edgeOutline.geometry?.dispose();
        mesh.userData.edgeOutline = null;
      }
      this.solidsGroup.remove(mesh);
      mesh.geometry?.dispose?.();
    }
    this.solidMeshes.clear();
    for (const line of this.sketchObjects.values()) {
      this.sketchesGroup.remove(line);
      line.geometry?.dispose();
      line.material?.dispose();
    }
    this.sketchObjects.clear();
    this.measureTool?.dispose?.();
    this.viewCube?.dispose?.();
    this.liveDim?.dispose?.();
    this.pushPull?.dispose?.();
    this.reticle?.dispose?.();
    this.refImage?.clear?.();
    this.clearSlicePreview();
    this.workplane?.dispose?.();
    Object.values(this.mirrorPlanes).forEach((m) => {
      m.geometry?.dispose();
      m.material?.dispose();
    });
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.transformControls.dispose();
    this.renderer.dispose();
  }
}
