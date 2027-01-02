import './styles.css';
import * as THREE from 'three';
import { AppState, nextId, syncIdCounter, sanitizeSnapshot, serializePlane, deserializePlane, applySelectionClick } from './core/state.js';
import { autoCleanSketch, smoothOrganicStroke, generatePointsFromParams, ensureCCW, boundingBox2D, hasSelfIntersection2D } from './sketch/autoClean.js';
import { createExtrudeGeometry } from './geometry/extrude.js';
import { createTubeGeometry, createRibbonGeometry } from './geometry/tube.js';
import { createLoftGeometry } from './geometry/loft.js';
import { performBoolean, evaluateLiveBooleanMode, boxesOverlapWorld, unionMultipleGeometries } from './geometry/boolean.js';
import { bendGeometry } from './geometry/bend.js';
import { createMirroredGeometry, getActiveMirrorCombos, findLinkedMirrorPartner, mirrorTransformAcrossX, syncMirrorGeometryAcrossX } from './geometry/mirror.js';
import { analyzeManifold, plane2DTo3D } from './geometry/manifold.js';
import { computeSceneSolidMetrics } from './geometry/metricsCache.js';
import { createShellGeometry } from './geometry/shell.js';
import { applyLayFlatToSolid, dropSolidToBed, alignSolids } from './geometry/layFlat.js';
import { resizeSketchToDimension, resizeSolidAnchored, scaleSolidToMeasuredDistance } from './geometry/dimensions.js';
import { createLinearArray, createCircularArray } from './geometry/array.js';
import { createFastenerCutterGeometry, orientGeometryToSurface, getFastenerDimensions } from './geometry/fasteners.js';
import { getSketchWorldPoints, tryAutoChainSketch } from './sketch/chain.js';
import { AutosaveManager, requestPersistentStorage } from './storage/autosave.js';
import { FloatingNumpad } from './ui/floatingNumpad.js';
import { LongPressMenu } from './ui/LongPressMenu.js';
import { SceneManager, createWebGLRendererWithDiagnostics, getBlockedRecoveryGuidance, markWebGLCrashRecovery } from './scene/SceneManager.js';
import { InputRouter } from './interaction/inputRouter.js';
import { loadTemplateData } from './scene/templates.js';
import { UIController } from './ui/UIController.js';
import { IOController } from './app/ioController.js';
import { AIController } from './app/aiController.js';
import { ReferenceAndSliceController } from './app/referenceController.js';

const BOOT_FLAG_KEY = 'sketch3d_booting';

function showFatalRecoveryOverlay(title, detail, techDetail = '') {
  const overlay = document.getElementById('fatal-recovery-overlay');
  const titleEl = document.getElementById('fatal-title');
  const descEl = document.getElementById('fatal-desc');
  const detailEl = document.getElementById('fatal-detail');
  const techEl = document.getElementById('fatal-tech-detail');

  const blockedGuidance = getBlockedRecoveryGuidance(techDetail || detail);
  if (blockedGuidance) {
    markWebGLCrashRecovery();
  }

  if (titleEl && title) titleEl.textContent = title;
  if (descEl) {
    descEl.textContent = blockedGuidance
      ? blockedGuidance
      : 'An unexpected error or WebGL context loss interrupted rendering. Your latest drawing is saved locally.';
  }
  if (detailEl) detailEl.textContent = String(blockedGuidance || detail || 'Unknown error');
  if (techEl) {
    const clean = String(techDetail || '').trim();
    techEl.textContent = clean ? `Details: ${clean}` : '';
    techEl.hidden = !clean;
  }
  if (overlay) overlay.hidden = false;
}

function hideFatalRecoveryOverlay() {
  const overlay = document.getElementById('fatal-recovery-overlay');
  if (overlay) overlay.hidden = true;
}

async function clearAllPersistence() {
  try {
    sessionStorage.removeItem(BOOT_FLAG_KEY);
  } catch {}
  try {
    if (typeof indexedDB !== 'undefined' && indexedDB) {
      await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('freeform-3d-cad');
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    }
  } catch {}
  try {
    if (typeof caches !== 'undefined' && caches.keys) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {}
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch {}
}

class SketchCADApp {
  constructor(prebuiltWebGL = null) {
    this.state = new AppState();
    this.nextColorIndex = 0;
    this.liveBoolSession = null;
    const canvas = document.getElementById('viewport');

    this.ui = new UIController(this);
    this.sceneMgr = new SceneManager(canvas, {
      onWorkplaneChange: (label) => {
        if (!this.sceneMgr) return;
        this.ui.syncHeader(this.state, label, Boolean(this.sceneMgr.workplane.surfaceLock));
      },
      onPushPullCommit: (sketch, height) => this.extrudeSketch(sketch, height, 0, this.state.pushPullOp),
      onSolidPushPullCommit: (solid, height) => this.updateAutoSolidHeight(solid, height),
      onSolidThicknessCommit: (solid, height) => this.updateAutoSolidHeight(solid, height),
      onRibbonDimsCommit: (solid, w, t) => this.updateRibbonDimensions(solid, w, t),
      onLiveSessionDepthCommit: (val) => this.updateLiveBooleanDepth(val),
      onViewCubeFace: (face) => this.selectViewCubeFace(face),
      onViewCubeFit: () => this.zoomToFit(),
      onTransformChange: () => this.syncFromTransformGizmo(),
      onTransformCommit: () => {
        this.state.pushHistory();
        this.refreshUI();
      },
      onCommitSketchDimension: (id, v1, field, v2) => this.resizeSelectedSketchDimension(id, v1, field, v2),
      onContextLostPending: () => {
        this.inputRouter?.cancelStroke?.();
        this.autosave?.flush?.();
        this.ui.showToast('GPU reset detected — waiting for automatic recovery...', 3000);
      },
      onContextLostFatal: () => {
        showFatalRecoveryOverlay(
          'WebGL Context Lost',
          'Safe GPU Mode will activate automatically on reload. Your latest drawing is saved locally.'
        );
      },
      onContextRestored: (profile) => {
        hideFatalRecoveryOverlay();
        this.ui.syncSafeGpuUI(profile || this.sceneMgr.gpuProfile);
        this.refreshUI();
        this.sceneMgr.requestRender();
        this.ui.showToast('3D view restored in Safe GPU Mode', 3500);
      },
    }, prebuiltWebGL);

    this.ui.syncSafeGpuUI(this.sceneMgr.gpuProfile);

    const liveCanvas = this.sceneMgr.canvas;
    this.inputRouter = new InputRouter(liveCanvas, this.sceneMgr.camera, this.sceneMgr.controls, this.sceneMgr.workplane, {
      getState: () => this.state,
      getSolidMeshes: () => this.sceneMgr.getVisibleSolidMeshes(),
      getCanvasRect: () => this.sceneMgr.getCanvasRect(),
      isTransformDragging: () => this.sceneMgr.isTransformDragging(),
      onHandlePointerDown: (ndc) => {
        // In Cut pen mode (when not adjusting an active Cut session), let strokes draw freely over solid centers
        if (this.state.tool === 'sketch' && this.state.penMode === 'cut' && !this.liveBoolSession) {
          return false;
        }
        return this.sceneMgr.pushPull.onPointerDown(ndc);
      },
      onHandlePointerMove: (ndc) => this.sceneMgr.pushPull.onPointerMove(ndc),
      onHandlePointerUp: () => this.sceneMgr.pushPull.onPointerUp(),
      onHandlePointerCancel: () => this.sceneMgr.pushPull.cancelDrag(),
      onSurfaceLockChange: (locked) => {
        this.ui.syncHeader(this.state, this.sceneMgr.workplane.getActivePlane().label, locked);
      },
      findSnapPoint: (clientX, clientY, pointerType) =>
        this.sceneMgr.snapMgr.findSnap(
          clientX,
          clientY,
          pointerType,
          this.sceneMgr.camera,
          liveCanvas,
          this.state.sketches
        ),
      findMagneticAnchor: (clientX, clientY, pointerType, raycaster) =>
        this.sceneMgr.snapMgr.findMagneticAnchor(
          clientX,
          clientY,
          pointerType,
          this.sceneMgr.camera,
          liveCanvas,
          this.state.sketches,
          this.sceneMgr.getVisibleSolidMeshes(),
          raycaster,
          this.sceneMgr.getCanvasRect()
        ),
      clearSnapIndicator: () => this.sceneMgr.snapMgr.clear(),
      onHoverPoint: (worldPt, planeNormal, opts) => {
        this.sceneMgr.reticle.update(worldPt, planeNormal, typeof opts === 'boolean' ? { showRing: opts } : opts);
        this.sceneMgr.requestRender();
      },
      onHoverFeatureEdge: (aWorld, bWorld) => {
        this.sceneMgr.setHoveredFeatureEdge(aWorld, bWorld);
      },
      onHoverLeave: () => {
        this.sceneMgr.reticle.hide();
        this.sceneMgr.setHoveredFeatureEdge(null, null);
        this.sceneMgr.requestRender();
      },
      onStrokeDrawingStateChange: (isDrawing) => {
        this.sceneMgr.isDrawingStroke = isDrawing;
      },
      onGrazingAngleChange: (isGrazing) => {
        const banner = document.getElementById('grazing-banner');
        if (banner) banner.hidden = !isGrazing;
      },
      onWorkplaneDepthAligned: (offsetMm, notify = false) => {
        this.state.depthOffset = offsetMm;
        this.ui.syncHeader(this.state, this.sceneMgr.workplane.getActivePlane().label, false);
        if (notify) {
          this.ui.showToast(`Depth aligned to edge (${offsetMm.toFixed(1)} mm)`, 2200);
        }
      },
      onStrokeStart: (hitPt, plane) => {
        if (this.liveBoolSession) this.commitLiveBooleanSession();
        this.sceneMgr.setHoveredFeatureEdge(null, null);
        this.sceneMgr.updateLiveStroke([this.sceneMgr.workplane.projectPointTo2D(hitPt, plane)], plane, this.state.mirror.x);
      },
      onStrokeUpdate: (pts2D, plane, clientX, clientY, customLabel = null, snappedHighlight = false) => {
        this.sceneMgr.updateLiveStroke(pts2D, plane, this.state.mirror.x, snappedHighlight);
        if (typeof clientX === 'number') {
          this.sceneMgr.liveDim.updateCursor(pts2D, clientX, clientY, customLabel, this.sceneMgr.getCanvasRect());
        }
      },
      onQuickShapeSnap: (snapped) => {
        if (snapped?.label) this.ui.showToast(snapped.label, 2200);
      },
      onAxisGuideChange: (a2D, b2D, plane) => {
        this.sceneMgr.setAxisGuide(a2D, b2D, plane);
      },
      pickSurfaceHit: (ndc) => this.sceneMgr.pickSurfaceHit(ndc),
      onLongPressSolid: (hit, clientX, clientY) => this.openLongPressMenuForSolid(hit, clientX, clientY),
      onShapeComplete: (shapeKind, shapeData, plane, snapInfo) => {
        this.sceneMgr.clearLiveStroke();
        this.sceneMgr.liveDim.hideCursor();
        this.createFromShape2D(shapeKind, shapeData, plane, snapInfo);
      },
      onDoubleTapSolidFace: (ndc) => this.sketchOnFaceAtClick(ndc),
      onStrokeEnd: (rawPts2D, plane, snapInfo) => {
        this.sceneMgr.clearLiveStroke();
        this.sceneMgr.liveDim.hideCursor();
        this.createSketchFromStroke(rawPts2D, plane, snapInfo);
      },
      getSliceTargetCenter: () => this.getSliceTargetCenter(),
      onSliceStrokeEnd: (rawPts2D, viewPlane) => {
        this.sceneMgr.clearLiveStroke();
        this.sceneMgr.liveDim.hideCursor();
        this.performKnifeSlice(rawPts2D, viewPlane);
      },
      onStrokeCancel: () => {
        this.sceneMgr.clearLiveStroke();
        this.sceneMgr.liveDim.hideCursor();
      },
      onClickSelect: (ndc, event) => {
        if (this.state.tool === 'calibrateImage') {
          this.pickCalibrationPoint(ndc);
          return;
        }
        if (this.state.tool === 'facesketch') {
          this.sketchOnFaceAtClick(ndc);
          return;
        }
        if (this.state.tool === 'layflat') {
          this.layFlatAtClick(ndc);
          return;
        }
        if (this.state.tool === 'measure') {
          this.measureAtClick(ndc);
          return;
        }
        if (this.state.tool === 'fastener') {
          const hit = this.sceneMgr.pickSurfaceHit(ndc);
          if (hit) {
            this.addFastenerCutter(this.ui.getFastenerConfig(), hit);
            return;
          }
        }
        const hit = this.sceneMgr.pickObject(ndc);
        if (hit) {
          if (this.liveBoolSession && hit.id !== this.liveBoolSession.hostId && hit.id !== this.liveBoolSession.childId) {
            this.commitLiveBooleanSession();
          }
          this.selectSingle(hit.id, event.shiftKey || event.metaKey || event.ctrlKey);
        } else if (!event.shiftKey) {
          if (this.liveBoolSession) this.commitLiveBooleanSession();
          this.state.selectedIds = [];
          this.refreshUI();
        }
      },
    });

    this.bindKeyboardShortcuts();
    this.registerServiceWorker();

    // Tablet floating numpad & Long-Press Quick Action Menu
    this.numpad = new FloatingNumpad();
    this.longPressMenu = new LongPressMenu(document.getElementById('long-press-menu'), {
      onAction: (action, hit) => this.handleLongPressAction(action, hit),
    });

    // Modular domain controllers (lazy-loading heavy Export/Import/AI/Slice chunks on demand)
    this.io = new IOController(this);
    this.ai = new AIController(this);
    this.refSlice = new ReferenceAndSliceController(this);

    // IndexedDB binary autosave with dirty-flag tracking & tab-hide / pagehide immediate flush
    requestPersistentStorage();
    this.autosave = new AutosaveManager({
      delayMs: 800,
      onSaved: (ts, savedVersion) => {
        this.state.markAutosaved(savedVersion);
        this.ui.updateAutosaveStatus(ts);
        if (this.state.needsAutosave()) {
          this.scheduleAutosave();
        }
      },
    });

    // Optional localhost-only MCP WebSocket bridge (never loaded on GitHub Pages)
    this.mcpClient = null;
    this.ai.initMcpIfLocalhost();

    // Live #recipe= hash navigation support
    window.addEventListener('hashchange', () => {
      if (window.location.hash && window.location.hash.includes('recipe=')) {
        this.ai.loadRecipeFromUrlHash(window.location.hash);
      }
    });

    // Boot session: prioritize #recipe= URL hash, else restore from IndexedDB, else load default template
    this.bootSession();
  }

  async bootSession() {
    if (window.location.hash && window.location.hash.includes('recipe=')) {
      const loaded = await this.ai.loadRecipeFromUrlHash(window.location.hash);
      if (loaded?.ok) {
        try {
          sessionStorage.removeItem(BOOT_FLAG_KEY);
        } catch {}
        return;
      }
    }

    let previousBootCrashed = false;
    try {
      previousBootCrashed = sessionStorage.getItem(BOOT_FLAG_KEY) === '1';
      sessionStorage.setItem(BOOT_FLAG_KEY, '1');
    } catch {}

    if (previousBootCrashed) {
      await this.autosave.clear().catch(() => {});
      this.loadTemplate('bracket', false);
      this.state.selectedIds = [];
      this.refreshUI();
      try {
        sessionStorage.removeItem(BOOT_FLAG_KEY);
      } catch {}
      this.ui.showToast('Previous session was corrupted and has been reset', 5000);
      return;
    }

    try {
      const saved = await this.autosave.load();
      const hasRawContent = saved && ((Array.isArray(saved.sketches) && saved.sketches.length > 0) || (Array.isArray(saved.solids) && saved.solids.length > 0));
      if (hasRawContent) {
        const clean = this.loadSnapshot(saved);
        if (clean && clean.valid) {
          if (clean.workplane) {
            this.state.planeMode = clean.workplane.mode;
            this.state.depthOffset = clean.workplane.depthOffset;
            this.sceneMgr.workplane.setMode(this.state.planeMode);
            this.sceneMgr.workplane.setDepthOffset(this.state.depthOffset);
          }
          if (clean.camera) {
            this.sceneMgr.camera.position.set(...clean.camera.position);
            this.sceneMgr.controls.target.set(...clean.camera.target);
            this.sceneMgr.controls.update();
          }
          this.state.selectedIds = [];
          this.state.history = [];
          this.state.historyIndex = -1;
          this.state.pushHistory();
          this.refreshUI();
          this.ui.updateAutosaveStatus(clean.updatedAt);
          if (clean.skippedCount > 0) {
            this.ui.showToast(`Previous session restored (${clean.skippedCount} corrupted items skipped).`, 5000);
          } else {
            this.ui.showRecoveryBanner(5000);
          }
          try {
            sessionStorage.removeItem(BOOT_FLAG_KEY);
          } catch {}
          return;
        }
        // Corrupted payload with zero recoverable items -> clear and start clean
        await this.autosave.clear().catch(() => {});
        this.loadTemplate('bracket', false);
        this.state.selectedIds = [];
        this.refreshUI();
        try {
          sessionStorage.removeItem(BOOT_FLAG_KEY);
        } catch {}
        this.ui.showToast('Previous session was corrupted and has been reset', 5000);
        return;
      }
    } catch {
      await this.autosave.clear().catch(() => {});
      this.loadTemplate('bracket', false);
      this.state.selectedIds = [];
      this.refreshUI();
      try {
        sessionStorage.removeItem(BOOT_FLAG_KEY);
      } catch {}
      this.ui.showToast('Previous session was corrupted and has been reset', 5000);
      return;
    }

    this.loadTemplate('bracket', false);
    this.state.selectedIds = [];
    this.refreshUI();
    try {
      sessionStorage.removeItem(BOOT_FLAG_KEY);
    } catch {}
  }

  getAutosavePayload() {
    const snap = this.state.exportBinarySnapshot();
    return {
      ...snap,
      camera: {
        position: [this.sceneMgr.camera.position.x, this.sceneMgr.camera.position.y, this.sceneMgr.camera.position.z],
        target: [this.sceneMgr.controls.target.x, this.sceneMgr.controls.target.y, this.sceneMgr.controls.target.z],
      },
    };
  }

  scheduleAutosave() {
    if (!this.autosave || !this.state.needsAutosave()) return;
    this.autosave.schedule(
      () => this.getAutosavePayload(),
      () => this.state.dirtyVersion
    );
  }

  cancelTransientSessions(restoreSliceTargetVisibility = false) {
    if (this.liveBoolSession) {
      this.liveBoolSession.hostBaseGeo?.dispose();
      this.liveBoolSession.hostPartnerBaseGeo?.dispose();
      this.liveBoolSession = null;
      this.syncBooleanModeBar();
    }
    this.refSlice?.cancelPendingSliceSilent?.(restoreSliceTargetVisibility);
  }

  async resetNewScene() {
    this.inputRouter?.cancelStroke?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    this.cancelTransientSessions(false);
    for (const s of this.state.solids.values()) s.geometry.dispose();
    this.state.sketches.clear();
    this.state.solids.clear();
    this.state.selectedIds = [];
    this.state.ghostSketches = false;
    this.state.depthOffset = 0;
    this.state.planeMode = 'auto';
    this.sceneMgr.workplane.setMode('auto');
    this.sceneMgr.workplane.setDepthOffset(0);
    this.state.history = [];
    this.state.historyIndex = -1;
    this.state.pushHistory();
    this.ui.hideRecoveryBanner();
    await this.autosave.clear();
    this.ui.updateAutosaveStatus(null);
    this.refreshUI();
    this.ui.showToast('Started a clean new scene.');
  }

  registerServiceWorker() {
    if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  bindKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea')) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (key === 'delete' || key === 'backspace') {
        if (this.state.selectedIds.length > 0) this.deleteSelected();
        return;
      }
      if (key === 'v') this.lookAtActivePlane();
      else if (key === 'q') this.setTool('select');
      else if (e.shiftKey && key === 's') {
        e.preventDefault();
        this.toggleSnapEnabled();
      }
      else if (key === 's') this.setTool('sketch');
      else if (key === 'e') this.setTool('pushpull');
      else if (key === 't') this.setTool('tube');
      else if (key === 'l') this.setTool('loft');
      else if (key === 'u') this.setTool('union');
      else if (key === 'b') this.setTool('subtract');
      else if (key === 'f') this.setTool('layflat');
      else if (key === 'm') this.setTool('measure');
      else if (key === 'k') this.setTool('slice');
      else if (key === 'escape') {
        this.sceneMgr.measureTool.clear();
        this.resolvePendingSlice('cancel');
        this.cancelReferenceCalibration();
        this.setTool('select');
      }
    });
  }

  createSketchFromStroke(rawPts2D, plane, snapInfo = null) {
    const penMode = this.state.penMode || 'solid';
    const useOrganic = this.state.organicSmooth !== false;
    const result = useOrganic
      ? smoothOrganicStroke(rawPts2D, { autoClose: penMode !== 'ribbon' })
      : autoCleanSketch(rawPts2D, { snapStrength: 1.0 });

    // Instant 3D Mode 0: Cut (Instant Hole / Recess on an existing solid)
    if (penMode === 'cut') {
      const pts = result.cleanPoints || result.points;
      const bb = pts.length >= 2 ? boundingBox2D(pts) : { width: 0, height: 0 };
      if (!result.closed || pts.length < 3 || bb.width <= 1.5 || bb.height <= 1.5) {
        this.ui.showToast('Draw a closed outline on a solid to cut a hole or recess.', 3200);
        return;
      }
      if (hasSelfIntersection2D(pts, true)) {
        this.ui.showToast('Outline crosses itself — draw a simple closed loop or switch to Ribbon mode.', 4500);
        return;
      }
      const host = this.findHostSolidForStroke(snapInfo?.hostSolidId, pts, plane);
      if (!host) {
        this.ui.showToast('Draw on an existing solid to cut a hole or recess.', 3500);
        return;
      }
      this.startLiveBooleanSession(host, pts, plane, 'cut');
      return;
    }

    // Instant 3D Mode 1: Solid (Auto-Solid)
    if (penMode === 'solid') {
      const pts = result.cleanPoints || result.points;
      const bb = pts.length >= 2 ? boundingBox2D(pts) : { width: 0, height: 0 };
      if (result.closed && pts.length >= 3 && bb.width > 1.5 && bb.height > 1.5) {
        // Check self-intersection ONLY on the cleaned/trimmed contour so natural pen overshoot
        // and corner micro-jitter never trigger false positives.
        if (hasSelfIntersection2D(pts, true)) {
          this.ui.showToast('Outline crosses itself — draw a simple closed loop or switch to Ribbon mode.', 4500);
          return;
        }
        // If drawn on an existing solid surface/edge, start a Live Add | Cut | Separate session!
        const host = snapInfo?.hostSolidId ? this.state.solids.get(snapInfo.hostSolidId) : null;
        if (host && host.visible && !this.state.mirror.x && !this.state.mirror.y && !this.state.mirror.z) {
          this.startLiveBooleanSession(host, pts, plane, 'separate');
          return;
        }
        try {
          const height = this.state.defaultSolidHeight || 6;
          const geo = createExtrudeGeometry(pts, plane, { height, bevel: 0 });
          const meta = {
            sourceType: 'autoSolid',
            height,
            bevel: 0,
            points2D: pts.map((p) => ({ x: p.x, y: p.y })),
            plane: serializePlane(plane),
            hostSolidId: snapInfo?.hostSolidId || null,
          };
          const solid = this.addSolidWithMirror(`Solid ${this.state.solids.size + 1}`, 'extrude', geo, meta);
          this.state.selectedIds = [solid.id];
          this.state.pushHistory();
          this.refreshUI();
          this.ui.showToast(`Created instant 3D Solid (${height} mm).`);
          return;
        } catch (err) {
          this.ui.showToast(err.message);
          return;
        }
      }
      // Open/thin stroke in Solid mode gracefully becomes a watertight Ribbon
      this.createRibbonFromPoints(pts, plane, result.closed, snapInfo);
      return;
    }

    // Instant 3D Mode 2: Ribbon (Frame / Strip)
    if (penMode === 'ribbon') {
      const pts = result.cleanPoints || result.points;
      this.createRibbonFromPoints(pts, plane, result.closed, snapInfo);
      return;
    }

    // Classic Wire Mode (Tel): preserve exact snapped 3D endpoint coordinates when clean-recognized
    if (!useOrganic && result.type === 'line' && snapInfo) {
      if (snapInfo.startSnapPoint) {
        const s2 = this.sceneMgr.workplane.projectPointTo2D(snapInfo.startSnapPoint, plane);
        result.params.start = { x: s2.x, y: s2.y };
        result.cleanPoints[0] = { x: s2.x, y: s2.y };
        result.points[0] = { x: s2.x, y: s2.y };
      }
      if (snapInfo.endSnapPoint) {
        const e2 = this.sceneMgr.workplane.projectPointTo2D(snapInfo.endSnapPoint, plane);
        result.params.end = { x: e2.x, y: e2.y };
        result.cleanPoints[result.cleanPoints.length - 1] = { x: e2.x, y: e2.y };
        result.points[result.points.length - 1] = { x: e2.x, y: e2.y };
      }
      const s = result.params.start;
      const e = result.params.end;
      result.params.length = Math.round(Math.hypot(e.x - s.x, e.y - s.y) * 100) / 100;
      result.params.angleDeg = Math.round(((Math.atan2(e.y - s.y, e.x - s.x) * 180) / Math.PI) * 100) / 100;
    }

    const labelMap = { line: 'Line', circle: 'Circle', rectangle: 'Rect', freeform: 'Curve' };
    let sketch = {
      id: nextId('sk'),
      name: `${labelMap[result.type] || 'Sketch'} ${this.state.sketches.size + 1}`,
      visible: true,
      type: result.type,
      closed: result.closed,
      is3DPolyline: false,
      mode: 'clean',
      snapStrength: 1.0,
      confidence: result.confidence,
      params: result.params,
      plane: {
        origin: plane.origin.clone(),
        uAxis: plane.uAxis.clone(),
        vAxis: plane.vAxis.clone(),
        normal: plane.normal.clone(),
        label: plane.label,
      },
      rawPoints: result.rawPoints,
      cleanPoints: result.cleanPoints,
      points: result.points,
      tubeDiameter: 10,
      tubeProfile: 'circular',
    };

    let chainedMsg = null;
    if (this.state.autoChain && !sketch.closed) {
      const chainRes = tryAutoChainSketch(sketch, this.state.sketches, { toleranceMm: 0.5 });
      if (chainRes.chained) {
        for (const cid of chainRes.consumedIds) {
          this.state.sketches.delete(cid);
        }
        sketch = chainRes.mergedSketch;
        chainedMsg = chainRes.isClosed
          ? 'Auto-chained into closed loop!'
          : chainRes.is3D
            ? `Auto-chained 3D polyline (${sketch.points3D.length} pts)`
            : `Auto-chained (${sketch.points.length} pts)`;
      }
    }

    this.state.sketches.set(sketch.id, sketch);
    this.state.selectedIds = [sketch.id];

    // If auto-cleaned (not chained), push a Raw snapshot first so 1st Undo reverts Clean -> Raw, 2nd Undo deletes.
    const wasAutoCleaned = !chainedMsg && result.type !== 'freeform' && sketch.rawPoints?.length >= 2;
    if (wasAutoCleaned) {
      sketch.mode = 'raw';
      this.state.pushHistory();
      sketch.mode = 'clean';
    }
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(chainedMsg || `Recognized ${result.type}${result.closed ? ' (closed)' : ' (open)'}`);
  }

  createRibbonFromPoints(pts2D, plane, closed = false, snapInfo = null) {
    if (!pts2D || pts2D.length < 2) return null;
    try {
      const width = this.state.defaultRibbonWidth || 4;
      const thickness = this.state.defaultRibbonThickness || 4;
      const profile = this.state.defaultRibbonProfile || 'pill';
      const pts3 = pts2D.map((p) => plane2DTo3D(p, plane));
      const embedStart = !closed && snapInfo?.startSnappedToSolid ? 1.5 : 0;
      const embedEnd = !closed && snapInfo?.endSnappedToSolid ? 1.5 : 0;
      const geo = createRibbonGeometry(pts3, {
        width,
        thickness,
        profile,
        closed,
        planeNormal: plane.normal,
        startScale: 1.0,
        midScale: 1.0,
        endScale: 1.0,
        embedStart,
        embedEnd,
      });
      const serializedPts3 = pts3.map((p) => [p.x, p.y, p.z]);
      const meta = {
        sourceType: 'ribbon',
        width,
        thickness,
        profile,
        closed,
        points3D: serializedPts3,
        plane: serializePlane(plane),
        hostSolidId: snapInfo?.hostSolidId || null,
        ribbonParams: {
          points3D: serializedPts3,
          planeNormal: [plane.normal.x, plane.normal.y, plane.normal.z],
          profile,
          width,
          thickness,
          startScale: 1.0,
          midScale: 1.0,
          endScale: 1.0,
          closed,
          embedStart,
          embedEnd,
        },
      };
      const solid = this.addSolidWithMirror(`Ribbon ${this.state.solids.size + 1}`, 'ribbon', geo, meta);
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Created instant 3D Ribbon (${width}×${thickness} mm).`);
      return solid;
    } catch (err) {
      this.ui.showToast(`Ribbon failed: ${err.message}`);
      return null;
    }
  }

  selectViewCubeFace(face) {
    const pose = this.sceneMgr.alignCameraToViewCubeFace(face, 250);
    if (pose.planeMode) {
      this.state.planeMode = pose.planeMode;
      this.state.depthOffset = 0;
      this.sceneMgr.workplane.setDepthOffset(0);
      this.sceneMgr.workplane.setMode(pose.planeMode);
      document.querySelectorAll('[data-plane]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.plane === pose.planeMode));
      });
      this.ui.syncHeader(this.state, this.sceneMgr.workplane.getActivePlane().label, false);
    }
    this.ui.showToast(face === 'ISO' ? '3D Isometric view' : `Flat ${face} view (${pose.planeMode} plane)`);
    return pose;
  }

  sketchOnFaceAtClick(ndc) {
    const hit = this.sceneMgr.pickSurfaceHit(ndc);
    if (!hit) return false;
    this.sceneMgr.workplane.lockToSurface(hit.point, hit.faceNormalWorld);
    this.sceneMgr.alignCameraToWorkplane(250);
    this.state.tool = 'sketch';
    this.refreshUI();
    this.ui.showToast('Locked to face — flat 90° sketch view ready.');
    return true;
  }

  setDrawShape(shape) {
    this.inputRouter?.cancelStroke?.();
    this.inputRouter?.clearLinePolygon?.();
    this.state.drawShape = ['freehand', 'rect', 'circle', 'line'].includes(shape) ? shape : 'freehand';
    this.state.tool = 'sketch';
    this.refreshUI();
  }

  createFromShape2D(shapeKind, shapeData, plane, snapInfo = null) {
    const pts = shapeData?.points || [];
    if (pts.length < 2) return;
    const penMode = this.state.penMode || 'solid';
    const isClosed = Boolean(shapeData.closed) && pts.length >= 3;

    if (penMode === 'cut') {
      if (!isClosed) {
        this.ui.showToast('Close the outline on a solid to cut a hole or recess.');
        return;
      }
      const host = this.findHostSolidForStroke(snapInfo?.hostSolidId, pts, plane);
      if (!host) {
        this.ui.showToast('Draw on an existing solid to cut a hole or recess.', 3500);
        return;
      }
      this.startLiveBooleanSession(host, pts, plane, 'cut');
      return;
    }

    if (penMode === 'ribbon' || !isClosed) {
      this.createRibbonFromPoints(pts, plane, isClosed, snapInfo);
      return;
    }

    if (penMode === 'solid') {
      if (hasSelfIntersection2D(pts, true)) {
        this.ui.showToast('Outline crosses itself — draw a simple closed loop or switch to Ribbon mode.', 4500);
        return;
      }
      const host = snapInfo?.hostSolidId ? this.state.solids.get(snapInfo.hostSolidId) : null;
      if (host && host.visible && !this.state.mirror.x && !this.state.mirror.y && !this.state.mirror.z) {
        this.startLiveBooleanSession(host, pts, plane, 'separate');
        return;
      }
      try {
        const height = this.state.defaultSolidHeight || 6;
        const geo = createExtrudeGeometry(pts, plane, { height, bevel: 0 });
        const namePrefix = shapeKind === 'rect' ? 'Box' : shapeKind === 'circle' ? 'Cylinder' : 'Polygon';
        const meta = {
          sourceType: 'autoSolid',
          shapeKind,
          height,
          bevel: 0,
          points2D: pts.map((p) => ({ x: p.x, y: p.y })),
          plane: serializePlane(plane),
          hostSolidId: snapInfo?.hostSolidId || null,
        };
        const solid = this.addSolidWithMirror(`${namePrefix} ${this.state.solids.size + 1}`, 'extrude', geo, meta);
        this.state.selectedIds = [solid.id];
        this.state.pushHistory();
        this.refreshUI();
        this.ui.showToast(`Created ${namePrefix} (${height} mm).`);
      } catch (err) {
        this.ui.showToast(err.message);
      }
      return;
    }

    // Wire mode fallback
    this.createSketchFromStroke(pts, plane, snapInfo);
  }

  setPenMode(mode) {
    this.inputRouter?.cancelStroke?.();
    this.state.penMode = ['solid', 'ribbon', 'cut', 'wire'].includes(mode) ? mode : 'solid';
    this.state.tool = 'sketch';
    this.refreshUI();
  }

  findHostSolidForStroke(preferredId, pts2D, plane) {
    if (preferredId && this.state.solids.has(preferredId)) {
      const s = this.state.solids.get(preferredId);
      if (s && s.visible) return s;
    }
    // Check if stroke center projected along -plane.normal intersects any visible solid
    let cx = 0;
    let cy = 0;
    for (const p of pts2D) {
      cx += p.x;
      cy += p.y;
    }
    cx /= Math.max(1, pts2D.length);
    cy /= Math.max(1, pts2D.length);
    const center3D = plane2DTo3D({ x: cx, y: cy }, plane);
    const normal = plane.normal.clone().normalize();
    const ray = new THREE.Raycaster(center3D.clone().addScaledVector(normal, 200), normal.clone().negate());
    const meshes = this.sceneMgr.getVisibleSolidMeshes();
    const hits = ray.intersectObjects(meshes, false);
    if (hits.length > 0 && hits[0].object?.userData?.id) {
      return this.state.solids.get(hits[0].object.userData.id) || null;
    }
    return null;
  }

  syncBooleanModeBar() {
    const bar = document.getElementById('boolean-mode-bar');
    if (!bar) return;
    if (!this.liveBoolSession) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.querySelectorAll('[data-bool-mode]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.boolMode === this.liveBoolSession.mode));
    });
  }

  startLiveBooleanSession(host, pts2D, plane, initialMode = 'separate') {
    if (this.liveBoolSession) this.commitLiveBooleanSession();

    host.geometry.computeBoundingBox();
    const hostSize = host.geometry.boundingBox.getSize(new THREE.Vector3());
    const maxDim = Math.max(hostSize.x * host.scale.x, hostSize.y * host.scale.y, hostSize.z * host.scale.z, 10);
    const matHost = new THREE.Matrix4().compose(
      host.position,
      new THREE.Quaternion().setFromEuler(host.rotation),
      host.scale
    );
    const bakedBase = host.geometry.clone();
    bakedBase.applyMatrix4(matHost);

    // Capture linked Mirror X partner base geometry for atomic mirrored Live Boolean operations
    const hostPartner = this.getActiveMirrorPartner(host);
    let hostPartnerBaseGeo = null;
    if (hostPartner && hostPartner.visible) {
      const matHP = new THREE.Matrix4().compose(
        hostPartner.position,
        new THREE.Quaternion().setFromEuler(hostPartner.rotation),
        hostPartner.scale
      );
      hostPartnerBaseGeo = hostPartner.geometry.clone();
      hostPartnerBaseGeo.applyMatrix4(matHP);
    }

    this.liveBoolSession = {
      hostId: host.id,
      hostBaseGeo: bakedBase,
      hostPartnerId: hostPartner?.visible ? hostPartner.id : null,
      hostPartnerBaseGeo,
      childId: null,
      childPartnerId: null,
      points2D: pts2D.map((p) => ({ x: p.x, y: p.y })),
      plane: {
        origin: plane.origin.clone(),
        uAxis: plane.uAxis.clone(),
        vAxis: plane.vAxis.clone(),
        normal: plane.normal.clone(),
        label: plane.label || 'Surface',
      },
      height: this.state.defaultSolidHeight || 6,
      cutDepth: Math.round((maxDim + 4) * 10) / 10,
      mode: initialMode,
    };

    const applied = this.applyLiveBooleanSession(initialMode);
    if (!applied) {
      this.liveBoolSession.hostBaseGeo.dispose();
      this.liveBoolSession.hostPartnerBaseGeo?.dispose();
      this.liveBoolSession = null;
      this.syncBooleanModeBar();
      return false;
    }
    this.syncBooleanModeBar();
    return true;
  }

  applyLiveBooleanSession(targetMode) {
    const sess = this.liveBoolSession;
    if (!sess) return false;
    const host = this.state.solids.get(sess.hostId);
    if (!host) {
      this.commitLiveBooleanSession();
      return false;
    }

    const res = evaluateLiveBooleanMode({
      hostBaseGeo: sess.hostBaseGeo,
      hostMatrix: null,
      points2D: sess.points2D,
      plane: sess.plane,
      height: sess.height,
      cutDepth: sess.cutDepth,
      mode: targetMode,
    });

    if (!res.ok) {
      this.ui.showToast(res.reason || 'Operation reverted to keep your model printable.', 4500);
      return false;
    }

    // Atomic Mirror X partner evaluation when Mirror X is active & host has a linked partner
    const hostPartner = this.state.mirror?.x && sess.hostPartnerId
      ? this.state.solids.get(sess.hostPartnerId)
      : null;
    let partnerMergedGeo = null;
    let partnerChildGeo = null;
    if (hostPartner && sess.hostPartnerBaseGeo) {
      if (targetMode === 'separate') {
        partnerChildGeo = createMirroredGeometry(res.childGeo, { x: true, y: false, z: false });
      } else {
        const normal = sess.plane.normal.clone().normalize();
        const isCut = targetMode === 'cut';
        const offset = 0.15;
        const modPlane = {
          origin: sess.plane.origin.clone().addScaledVector(normal, isCut ? offset : -offset),
          uAxis: sess.plane.uAxis.clone().normalize(),
          vAxis: sess.plane.vAxis.clone().normalize(),
          normal,
        };
        const rawToolGeo = createExtrudeGeometry(sess.points2D, modPlane, {
          height: isCut ? -(Math.max(0.5, Math.abs(sess.cutDepth)) + offset) : Math.max(0.5, Math.abs(sess.height)) + offset,
          bevel: 0,
        });
        const mirroredToolGeo = createMirroredGeometry(rawToolGeo, { x: true, y: false, z: false });
        rawToolGeo.dispose();
        try {
          partnerMergedGeo = performBoolean(sess.hostPartnerBaseGeo, null, mirroredToolGeo, null, isCut ? 'subtract' : 'union');
          const pCheck = analyzeManifold(partnerMergedGeo);
          if (!pCheck.isWatertight) {
            partnerMergedGeo.dispose();
            res.mergedGeo?.dispose();
            this.ui.showToast('Operation created open edges on the mirrored partner and was reverted to keep your model printable.', 4500);
            return false;
          }
        } catch (err) {
          partnerMergedGeo?.dispose();
          res.mergedGeo?.dispose();
          this.ui.showToast(`Mirrored operation failed and was reverted: ${err.message}`, 4500);
          return false;
        } finally {
          mirroredToolGeo.dispose();
        }
      }
    }

    sess.mode = targetMode;

    if (targetMode === 'separate') {
      // Restore host to clean base geometry and create/update independent child solid
      host.geometry.dispose();
      host.geometry = res.hostGeo;
      host.position.set(0, 0, 0);
      host.rotation.set(0, 0, 0);
      host.scale.set(1, 1, 1);

      if (hostPartner && sess.hostPartnerBaseGeo) {
        hostPartner.geometry.dispose();
        hostPartner.geometry = sess.hostPartnerBaseGeo.clone();
        hostPartner.position.set(0, 0, 0);
        hostPartner.rotation.set(0, 0, 0);
        hostPartner.scale.set(1, 1, 1);
      }

      const pairId = partnerChildGeo ? (sess.childPairId || (sess.childPairId = nextId('mpair'))) : null;
      const meta = {
        sourceType: 'autoSolid',
        height: sess.height,
        bevel: 0,
        points2D: sess.points2D,
        plane: serializePlane(sess.plane),
        hostSolidId: host.id,
        ...(pairId ? { mirrorPairId: pairId } : {}),
      };
      let child = sess.childId ? this.state.solids.get(sess.childId) : null;
      if (child) {
        child.geometry.dispose();
        child.geometry = res.childGeo;
        child.meta = meta;
      } else {
        child = this.createSolidRecord(`Solid ${this.state.solids.size + 1}`, 'extrude', res.childGeo, meta);
        this.state.solids.set(child.id, child);
        sess.childId = child.id;
      }

      if (partnerChildGeo) {
        let pChild = sess.childPartnerId ? this.state.solids.get(sess.childPartnerId) : null;
        const pMeta = { ...structuredClone(meta), hostSolidId: hostPartner.id };
        if (pChild) {
          pChild.geometry.dispose();
          pChild.geometry = partnerChildGeo;
          pChild.meta = pMeta;
        } else {
          pChild = this.createSolidRecord(`${child.name} [M:X]`, 'extrude', partnerChildGeo, pMeta);
          this.state.solids.set(pChild.id, pChild);
          sess.childPartnerId = pChild.id;
        }
      }

      this.state.selectedIds = [child.id];
      this.refreshUI();
      this.syncBooleanModeBar();
      this.ui.showToast(`Separate solid (${sess.height} mm) — switch Add / Cut / Separate anytime.`);
      return true;
    }

    // 'add' or 'cut': remove temporary child (+ mirrored child) if any, apply mergedGeo atomically to host (+ partner)
    if (sess.childId && this.state.solids.has(sess.childId)) {
      this.state.solids.get(sess.childId).geometry.dispose();
      this.state.solids.delete(sess.childId);
      sess.childId = null;
    }
    if (sess.childPartnerId && this.state.solids.has(sess.childPartnerId)) {
      this.state.solids.get(sess.childPartnerId).geometry.dispose();
      this.state.solids.delete(sess.childPartnerId);
      sess.childPartnerId = null;
    }
    host.geometry.dispose();
    host.geometry = res.mergedGeo;
    host.position.set(0, 0, 0);
    host.rotation.set(0, 0, 0);
    host.scale.set(1, 1, 1);

    if (hostPartner && partnerMergedGeo) {
      hostPartner.geometry.dispose();
      hostPartner.geometry = partnerMergedGeo;
      hostPartner.position.set(0, 0, 0);
      hostPartner.rotation.set(0, 0, 0);
      hostPartner.scale.set(1, 1, 1);
    }

    this.state.selectedIds = [host.id];
    this.refreshUI();
    this.syncBooleanModeBar();
    this.ui.showToast(targetMode === 'cut' ? `Cut applied (${sess.cutDepth} mm deep).` : `Merged into solid (+${sess.height} mm).`);
    return true;
  }

  switchLiveBooleanMode(nextMode) {
    if (!this.liveBoolSession) return false;
    return this.applyLiveBooleanSession(nextMode);
  }

  updateLiveBooleanDepth(val) {
    if (!this.liveBoolSession || !Number.isFinite(val) || val < 0.5) return false;
    if (this.liveBoolSession.mode === 'cut') {
      this.liveBoolSession.cutDepth = Math.round(val * 10) / 10;
    } else {
      this.liveBoolSession.height = Math.round(val * 10) / 10;
    }
    return this.applyLiveBooleanSession(this.liveBoolSession.mode);
  }

  commitLiveBooleanSession() {
    if (!this.liveBoolSession) return;
    this.liveBoolSession.hostBaseGeo?.dispose();
    this.liveBoolSession.hostPartnerBaseGeo?.dispose();
    this.liveBoolSession = null;
    this.syncBooleanModeBar();
    this.state.pushHistory();
    this.refreshUI();
  }

  applySnapShapeToSketch(id) {
    const sk = this.state.sketches.get(id);
    if (!sk || sk.is3DPolyline) return;
    const cleaned = autoCleanSketch(sk.rawPoints, { snapStrength: 1.0, forceClosed: sk.closed });
    sk.type = cleaned.type;
    sk.params = cleaned.params;
    sk.confidence = cleaned.confidence;
    sk.cleanPoints = cleaned.cleanPoints;
    sk.points = cleaned.points;
    sk.mode = 'clean';
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Snapped shape: ${cleaned.type}`);
  }

  updateAutoSolidHeight(solid, newHeight) {
    if (!solid || solid.meta?.sourceType !== 'autoSolid') return;
    const h = Math.round(newHeight * 100) / 100;
    if (Math.abs(h) < 0.5) return;

    const plane = deserializePlane(solid.meta.plane);
    const hostId = solid.meta.hostSolidId;
    const host = hostId ? this.state.solids.get(hostId) : null;

    // Push negative into host solid -> CSG Subtract cutout (atomic with linked Mirror X partner)
    if (h < 0 && host && host.id !== solid.id && host.visible) {
      let cutterGeo = null;
      let resultGeo = null;
      let partnerRes = null;
      try {
        cutterGeo = createExtrudeGeometry(solid.meta.points2D, plane, { height: h, bevel: 0 });
        const matHost = new THREE.Matrix4().compose(
          host.position,
          new THREE.Quaternion().setFromEuler(host.rotation),
          host.scale
        );
        resultGeo = performBoolean(host.geometry, matHost, cutterGeo, null, 'subtract');
        const check = analyzeManifold(resultGeo);
        if (!check.isWatertight) {
          resultGeo.dispose();
          this.ui.showToast('Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.', 4500);
          return;
        }

        const hostPartner = this.getActiveMirrorPartner(host);
        if (hostPartner && hostPartner.visible) {
          const mirrorCutter = createMirroredGeometry(cutterGeo, { x: true, y: false, z: false });
          try {
            const matHP = new THREE.Matrix4().compose(
              hostPartner.position,
              new THREE.Quaternion().setFromEuler(hostPartner.rotation),
              hostPartner.scale
            );
            partnerRes = performBoolean(hostPartner.geometry, matHP, mirrorCutter, null, 'subtract');
            const pCheck = analyzeManifold(partnerRes);
            if (!pCheck.isWatertight) {
              partnerRes.dispose();
              resultGeo.dispose();
              this.ui.showToast('Operation created open edges on the mirrored partner and was reverted to keep your model printable.', 4500);
              return;
            }
          } finally {
            mirrorCutter.dispose();
          }
        }

        // Both primary and optional partner succeeded -> commit atomically
        host.geometry.dispose();
        host.geometry = resultGeo;
        host.position.set(0, 0, 0);
        host.rotation.set(0, 0, 0);
        host.scale.set(1, 1, 1);
        resultGeo = null;

        if (hostPartner && partnerRes) {
          hostPartner.geometry.dispose();
          hostPartner.geometry = partnerRes;
          hostPartner.position.set(0, 0, 0);
          hostPartner.rotation.set(0, 0, 0);
          hostPartner.scale.set(1, 1, 1);
          partnerRes = null;
        }

        const solidPartner = this.getActiveMirrorPartner(solid);
        if (solidPartner) {
          solidPartner.geometry.dispose();
          this.state.solids.delete(solidPartner.id);
        }

        solid.geometry.dispose();
        this.state.solids.delete(solid.id);
        this.state.selectedIds = [host.id];
        this.state.pushHistory();
        this.refreshUI();
        this.ui.showToast(`Cut applied (${h} mm).`);
      } catch (err) {
        resultGeo?.dispose();
        partnerRes?.dispose();
        this.ui.showToast(`Cut failed: ${err.message}`);
      } finally {
        cutterGeo?.dispose();
      }
      return;
    }

    try {
      const geo = createExtrudeGeometry(solid.meta.points2D, plane, { height: h, bevel: solid.meta.bevel || 0 });
      solid.geometry.dispose();
      solid.geometry = geo;
      solid.meta.height = h;
      const partner = this.getActiveMirrorPartner(solid);
      if (partner) {
        syncMirrorGeometryAcrossX(solid, partner);
        partner.meta = { ...partner.meta, height: h };
      }
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Thickness updated: ${h} mm`);
    } catch (err) {
      this.ui.showToast(`Thickness failed: ${err.message}`);
    }
  }

  updateRibbonDimensions(solid, newWidth, newThickness, newProfile = null, taper = null) {
    if (!solid || solid.meta?.sourceType !== 'ribbon') return;
    const rp = solid.meta.ribbonParams || {};
    const w = Math.max(0.6, Math.round(newWidth * 100) / 100);
    const t = Math.max(0.6, Math.round(newThickness * 100) / 100);
    const profile = newProfile || rp.profile || solid.meta.profile || 'pill';
    const clampScale = (v, fallback) => {
      const n = Number(v ?? fallback);
      return Number.isFinite(n) ? Math.round(Math.max(0.3, Math.min(2.0, n)) * 100) / 100 : fallback;
    };
    const startScale = clampScale(taper?.startScale, rp.startScale ?? 1.0);
    const midScale = clampScale(taper?.midScale, rp.midScale ?? 1.0);
    const endScale = clampScale(taper?.endScale, rp.endScale ?? 1.0);
    const embedStart = Number(rp.embedStart || 0);
    const embedEnd = Number(rp.embedEnd || 0);
    try {
      const plane = deserializePlane(solid.meta.plane);
      const planeNormal = Array.isArray(rp.planeNormal) && rp.planeNormal.length === 3
        ? new THREE.Vector3(...rp.planeNormal)
        : plane.normal;
      const srcPts = rp.points3D || solid.meta.points3D || [];
      const pts3 = srcPts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
      const geo = createRibbonGeometry(pts3, {
        width: w,
        thickness: t,
        profile,
        closed: Boolean(rp.closed ?? solid.meta.closed),
        planeNormal,
        startScale,
        midScale,
        endScale,
        embedStart,
        embedEnd,
      });
      const check = analyzeManifold(geo);
      if (!check.isWatertight) {
        geo.dispose();
        this.ui.showToast('Ribbon update produced open edges and was reverted.');
        return;
      }
      solid.geometry.dispose();
      solid.geometry = geo;
      solid.meta.width = w;
      solid.meta.thickness = t;
      solid.meta.profile = profile;
      solid.meta.ribbonParams = {
        ...rp,
        points3D: srcPts,
        planeNormal: [planeNormal.x, planeNormal.y, planeNormal.z],
        profile,
        width: w,
        thickness: t,
        startScale,
        midScale,
        endScale,
        closed: Boolean(rp.closed ?? solid.meta.closed),
        embedStart,
        embedEnd,
      };
      const partner = this.getActiveMirrorPartner(solid);
      if (partner) {
        syncMirrorGeometryAcrossX(solid, partner);
        partner.meta = {
          ...partner.meta,
          width: w,
          thickness: t,
          profile,
          ribbonParams: {
            ...solid.meta.ribbonParams,
            points3D: srcPts.map((p) => [-p[0], p[1], p[2]]),
            planeNormal: [-planeNormal.x, planeNormal.y, planeNormal.z],
          },
        };
      }
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Ribbon updated: ${w} × ${t} mm (${profile})`);
    } catch (err) {
      this.ui.showToast(`Ribbon update failed: ${err.message}`);
    }
  }

  bendSolid(solid, { axis = 'y', angleDeg = 0 } = {}) {
    if (!solid) return false;
    const deg = Number(angleDeg);
    if (!Number.isFinite(deg) || Math.abs(deg) < 0.05) {
      this.ui.showToast('Enter a non-zero bend angle.');
      return false;
    }
    let baked = null;
    let bent = null;
    try {
      const mat = new THREE.Matrix4().compose(
        solid.position,
        new THREE.Quaternion().setFromEuler(solid.rotation),
        solid.scale
      );
      baked = solid.geometry.clone();
      baked.applyMatrix4(mat);
      bent = bendGeometry(baked, { axis, angleDeg: deg });

      solid.geometry.dispose();
      solid.geometry = bent;
      bent = null;
      solid.position.set(0, 0, 0);
      solid.rotation.set(0, 0, 0);
      solid.scale.set(1, 1, 1);
      solid.meta = { ...solid.meta, bendAxis: axis, bendAngleDeg: deg };

      const partner = this.getActiveMirrorPartner(solid);
      if (partner) {
        syncMirrorGeometryAcrossX(solid, partner);
        partner.meta = { ...partner.meta, bendAxis: axis, bendAngleDeg: axis === 'y' ? -deg : deg };
      }

      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Applied Curve / Bend (${deg > 0 ? '+' : ''}${deg.toFixed(0)}° around ${axis.toUpperCase()}).`);
      return true;
    } catch (err) {
      this.ui.showToast(`Bend failed: ${err.message}`);
      return false;
    } finally {
      baked?.dispose();
      bent?.dispose();
    }
  }

  lookAtActivePlane(durationMs = 250) {
    const pose = this.sceneMgr.alignCameraToWorkplane(durationMs);
    this.ui.showToast(`Aligned camera 90° to ${this.sceneMgr.workplane.getActivePlane().label}`);
    return pose;
  }

  toggleSnapEnabled() {
    this.state.snapEnabled = !this.state.snapEnabled;
    if (!this.state.snapEnabled) this.sceneMgr.snapMgr.clear();
    this.refreshUI();
    this.ui.showToast(this.state.snapEnabled ? '3D Snap ON' : '3D Snap OFF');
  }

  toggleAutoChain() {
    this.state.autoChain = !this.state.autoChain;
    this.refreshUI();
    this.ui.showToast(this.state.autoChain ? 'Auto-Chain ON' : 'Auto-Chain OFF');
  }

  setSketchMode(id, mode) {
    const sk = this.state.sketches.get(id);
    if (!sk) return;
    sk.mode = mode;
    this.state.pushHistory();
    this.refreshUI();
  }

  updateSketchSnapStrength(id, strength) {
    const sk = this.state.sketches.get(id);
    if (!sk) return;
    sk.snapStrength = strength;
    const cleaned = autoCleanSketch(sk.rawPoints, { snapStrength: strength, forceClosed: sk.closed });
    sk.points = cleaned.points;
    this.refreshSceneAndMetrics();
  }

  updateSketchParam(id, key, val) {
    const sk = this.state.sketches.get(id);
    if (!sk) return;
    if (sk.type === 'line' && key === 'length') {
      const s = sk.params.start;
      const e = sk.params.end;
      const ang = Math.atan2(e.y - s.y, e.x - s.x);
      const cx = (s.x + e.x) * 0.5;
      const cy = (s.y + e.y) * 0.5;
      const half = val * 0.5;
      sk.params.start = { x: cx - Math.cos(ang) * half, y: cy - Math.sin(ang) * half };
      sk.params.end = { x: cx + Math.cos(ang) * half, y: cy + Math.sin(ang) * half };
      sk.params.length = val;
    } else {
      sk.params[key] = val;
    }
    const pts = generatePointsFromParams(sk.type, sk.params, 64);
    sk.cleanPoints = sk.closed ? ensureCCW(pts) : pts;
    sk.points = sk.cleanPoints.map((p) => ({ x: p.x, y: p.y }));
    sk.mode = 'clean';
    this.state.pushHistory();
    this.refreshUI();
  }

  getActiveMirrorPartner(solid) {
    if (!this.state.mirror?.x || !solid) return null;
    return findLinkedMirrorPartner(this.state.solids, solid);
  }

  addSolidWithMirror(name, kind, geometry, meta = {}) {
    const combos = getActiveMirrorCombos(this.state.mirror);

    if (combos.length > 0 && this.state.mirror.merge) {
      let merged = geometry;
      try {
        for (const c of combos) {
          const mirrorGeo = createMirroredGeometry(geometry, c);
          try {
            const next = performBoolean(merged, null, mirrorGeo, null, 'union');
            if (merged !== geometry) merged.dispose();
            merged = next;
          } finally {
            mirrorGeo.dispose();
          }
        }
      } catch (err) {
        if (merged !== geometry) merged.dispose();
        throw err;
      }
      if (merged !== geometry) {
        const check = analyzeManifold(merged);
        if (!check.isWatertight) {
          merged.dispose();
          throw new Error('Mirror merge produced a non-watertight mesh.');
        }
        geometry.dispose();
      }
      const solid = this.createSolidRecord(name, kind, merged, meta);
      this.state.solids.set(solid.id, solid);
      return solid;
    }

    const linkXPair = Boolean(this.state.mirror.x && !this.state.mirror.merge && combos.some((c) => c.x && !c.y && !c.z));
    const pairId = linkXPair ? nextId('mpair') : null;
    const primaryMeta = pairId ? { ...meta, mirrorPairId: pairId } : meta;

    const primary = this.createSolidRecord(name, kind, geometry, primaryMeta);
    this.state.solids.set(primary.id, primary);

    for (const c of combos) {
      const mirrorGeo = createMirroredGeometry(geometry, c);
      const axisLabel = [c.x ? 'X' : '', c.y ? 'Y' : '', c.z ? 'Z' : ''].join('');
      const copyMeta = pairId && c.x && !c.y && !c.z ? { ...meta, mirrorPairId: pairId } : { ...meta };
      const copy = this.createSolidRecord(`${name} [M:${axisLabel}]`, kind, mirrorGeo, copyMeta);
      this.state.solids.set(copy.id, copy);
    }
    return primary;
  }

  createSolidRecord(name, kind, geometry, meta = {}) {
    return {
      id: nextId('solid'),
      name,
      visible: true,
      kind,
      geometry,
      meta,
      colorIndex: this.nextColorIndex++,
      position: new THREE.Vector3(0, 0, 0),
      rotation: new THREE.Euler(0, 0, 0),
      scale: new THREE.Vector3(1, 1, 1),
    };
  }

  extrudeSketch(sketch, height, bevel = 0, requestedOp = 'new') {
    if (!sketch || !sketch.closed) {
      this.ui.showToast('Extrude requires a closed sketch.');
      return;
    }
    try {
      const pts = sketch.mode === 'raw' ? sketch.rawPoints : sketch.points;
      const geo = createExtrudeGeometry(pts, sketch.plane, { height, bevel });

      // Auto-subtract if pushing negatively into an existing solid
      let op = requestedOp;
      if (op === 'new' && height < 0 && this.state.solids.size > 0) {
        op = 'subtract';
      }

      if ((op === 'union' || op === 'subtract') && this.state.solids.size > 0) {
        const target = Array.from(this.state.solids.values()).find((s) => s.visible);
        if (target) {
          let resultGeo = null;
          let partnerRes = null;
          try {
            const matA = new THREE.Matrix4().compose(
              target.position,
              new THREE.Quaternion().setFromEuler(target.rotation),
              target.scale
            );
            resultGeo = performBoolean(target.geometry, matA, geo, null, op);
            const check = analyzeManifold(resultGeo);
            if (!check.isWatertight) {
              resultGeo.dispose();
              this.ui.showToast('Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.', 4500);
              return;
            }

            const targetPartner = this.getActiveMirrorPartner(target);
            if (targetPartner && targetPartner.visible) {
              const mirroredGeo = createMirroredGeometry(geo, { x: true, y: false, z: false });
              try {
                const matTP = new THREE.Matrix4().compose(
                  targetPartner.position,
                  new THREE.Quaternion().setFromEuler(targetPartner.rotation),
                  targetPartner.scale
                );
                partnerRes = performBoolean(targetPartner.geometry, matTP, mirroredGeo, null, op);
                const pCheck = analyzeManifold(partnerRes);
                if (!pCheck.isWatertight) {
                  partnerRes.dispose();
                  resultGeo.dispose();
                  this.ui.showToast('Operation created open edges on the mirrored partner and was reverted to keep your model printable.', 4500);
                  return;
                }
              } finally {
                mirroredGeo.dispose();
              }
            }

            target.geometry.dispose();
            target.geometry = resultGeo;
            target.position.set(0, 0, 0);
            target.rotation.set(0, 0, 0);
            target.scale.set(1, 1, 1);
            resultGeo = null;

            if (targetPartner && partnerRes) {
              targetPartner.geometry.dispose();
              targetPartner.geometry = partnerRes;
              targetPartner.position.set(0, 0, 0);
              targetPartner.rotation.set(0, 0, 0);
              targetPartner.scale.set(1, 1, 1);
              partnerRes = null;
            }
          } catch (err) {
            resultGeo?.dispose();
            partnerRes?.dispose();
            throw err;
          } finally {
            geo.dispose();
          }
          this.state.selectedIds = [target.id];
          this.state.pushHistory();
          this.refreshUI();
          this.ui.showToast(`Applied Push/Pull ${op === 'subtract' ? 'Cut' : 'Union'} (${height} mm).`);
          return;
        }
      }

      const solid = this.addSolidWithMirror(`Extrude ${this.state.solids.size + 1}`, 'extrude', geo, { height, bevel });
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Created watertight extrusion (${height} mm).`);
    } catch (err) {
      this.ui.showToast(`Extrude failed: ${err.message}`);
    }
  }

  tubeSketch(sketch, diameter = 10, profile = 'circular') {
    if (!sketch) {
      this.ui.showToast('Select a sketch first to create a Tube.');
      return;
    }
    try {
      const pts3 = getSketchWorldPoints(sketch);
      const geo = createTubeGeometry(pts3, { diameter, profile, closed: sketch.closed, radialSegments: 24 });
      const solid = this.addSolidWithMirror(`Tube ${this.state.solids.size + 1}`, 'tube', geo, { diameter, profile });
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Created watertight ${profile} tube (Ø${diameter} mm).`);
    } catch (err) {
      this.ui.showToast(`Tube failed: ${err.message}`);
    }
  }

  runLoft() {
    const sketches = this.state.selectedIds
      .map((id) => this.state.sketches.get(id))
      .filter((sk) => sk && sk.closed);
    if (sketches.length < 2) {
      this.ui.showToast('Select 2 or more closed sketches to Loft.');
      return;
    }
    try {
      const profiles = sketches.map((sk) => ({
        points2D: sk.mode === 'raw' ? sk.rawPoints : sk.points,
        plane: sk.plane,
      }));
      const geo = createLoftGeometry(profiles, { samples: 48 });
      const check = analyzeManifold(geo);
      if (!check.isWatertight) {
        geo.dispose();
        this.ui.showToast('Loft produced a non-watertight mesh.');
        return;
      }
      const solid = this.addSolidWithMirror(`Loft ${this.state.solids.size + 1}`, 'loft', geo, { profiles: sketches.length });
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Lofted ${sketches.length} profiles into watertight solid.`);
    } catch (err) {
      this.ui.showToast(`Loft failed: ${err.message}`);
    }
  }

  runBoolean(operation) {
    const solids = this.state.selectedIds
      .map((id) => this.state.solids.get(id))
      .filter(Boolean);
    if (operation === 'union' && solids.length > 2) {
      // Multi-select Union (3+ solids) via smart overlap-first union
      const worldGeos = solids.map((s) => {
        const m = new THREE.Matrix4().compose(s.position, new THREE.Quaternion().setFromEuler(s.rotation), s.scale);
        const g = s.geometry.clone();
        g.applyMatrix4(m);
        return g;
      });
      try {
        const { geometry: mergedGeo, hadDisjointShells } = unionMultipleGeometries(worldGeos);
        if (!analyzeManifold(mergedGeo).isWatertight) {
          mergedGeo.dispose();
          this.ui.showToast('Operation created open edges and was reverted to keep your model printable.', 4500);
          return;
        }
        for (const s of solids) {
          s.geometry.dispose();
          this.state.solids.delete(s.id);
        }
        const out = this.createSolidRecord(`Union ${this.state.solids.size + 1}`, 'boolean', mergedGeo, { operation: 'union', mergedCount: solids.length });
        this.state.solids.set(out.id, out);
        this.state.selectedIds = [out.id];
        this.state.pushHistory();
        this.refreshUI();
        this.ui.showToast(hadDisjointShells ? 'Merged into 1 body (disjoint shells)' : `Merged ${solids.length} solids into 1 watertight body.`);
      } catch (err) {
        this.ui.showToast(`Boolean failed: ${err.message}`);
      } finally {
        for (const g of worldGeos) g.dispose();
      }
      return;
    }
    if (solids.length !== 2) {
      this.ui.showToast(operation === 'union' ? 'Select 2 or more solids to Union.' : 'Select exactly 2 solids for Boolean operation.');
      return;
    }
    let resultGeo = null;
    let partnerRes = null;
    try {
      const [a, b] = solids;
      const matA = new THREE.Matrix4().compose(a.position, new THREE.Quaternion().setFromEuler(a.rotation), a.scale);
      const matB = new THREE.Matrix4().compose(b.position, new THREE.Quaternion().setFromEuler(b.rotation), b.scale);
      const wereDisjoint = operation === 'union' && !boxesOverlapWorld(a.geometry, matA, b.geometry, matB);
      resultGeo = performBoolean(a.geometry, matA, b.geometry, matB, operation);
      const check = analyzeManifold(resultGeo);
      if (!check.isWatertight) {
        resultGeo.dispose();
        this.ui.showToast('Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.', 4500);
        return;
      }

      // Compute mirrored partner CSG BEFORE disposing `a` or `b` (atomic rollback if partner fails)
      const aPartner = this.getActiveMirrorPartner(a);
      const bPartner = this.getActiveMirrorPartner(b);
      let preservePairId = null;
      if ((operation === 'subtract' || operation === 'union') && aPartner && aPartner.id !== b.id && aPartner.visible) {
        const bWorld = b.geometry.clone();
        bWorld.applyMatrix4(matB);
        const mirrorCutter = createMirroredGeometry(bWorld, { x: true, y: false, z: false });
        bWorld.dispose();
        try {
          const matAP = new THREE.Matrix4().compose(aPartner.position, new THREE.Quaternion().setFromEuler(aPartner.rotation), aPartner.scale);
          partnerRes = performBoolean(aPartner.geometry, matAP, mirrorCutter, null, operation);
          const pCheck = analyzeManifold(partnerRes);
          if (!pCheck.isWatertight) {
            partnerRes.dispose();
            resultGeo.dispose();
            this.ui.showToast('Operation created open edges on the mirrored partner and was reverted to keep your model printable.', 4500);
            return;
          }
          preservePairId = a.meta?.mirrorPairId || null;
        } finally {
          mirrorCutter.dispose();
        }
      }

      // Commit primary and partner atomically
      a.geometry.dispose();
      b.geometry.dispose();
      this.state.solids.delete(a.id);
      this.state.solids.delete(b.id);
      if (bPartner && bPartner.id !== a.id && bPartner.id !== aPartner?.id) {
        bPartner.geometry.dispose();
        this.state.solids.delete(bPartner.id);
      }

      if (aPartner && partnerRes) {
        aPartner.geometry.dispose();
        aPartner.geometry = partnerRes;
        aPartner.position.set(0, 0, 0);
        aPartner.rotation.set(0, 0, 0);
        aPartner.scale.set(1, 1, 1);
        partnerRes = null;
      }

      const outMeta = preservePairId ? { operation, mirrorPairId: preservePairId } : { operation };
      const out = this.createSolidRecord(
        `${operation === 'union' ? 'Union' : 'Cut'} ${this.state.solids.size + 1}`,
        'boolean',
        resultGeo,
        outMeta
      );
      resultGeo = null;
      this.state.solids.set(out.id, out);
      this.state.selectedIds = [out.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(wereDisjoint ? 'Merged into 1 body (disjoint shells)' : `Boolean ${operation} completed.`);
    } catch (err) {
      resultGeo?.dispose();
      partnerRes?.dispose();
      this.ui.showToast(`Boolean failed: ${err.message}`);
    }
  }

  openLongPressMenuForSolid(hit, clientX, clientY) {
    if (!hit?.id || !this.state.solids.has(hit.id)) return;
    if (this.liveBoolSession && hit.id !== this.liveBoolSession.hostId && hit.id !== this.liveBoolSession.childId) {
      this.commitLiveBooleanSession();
    }
    this.state.selectedIds = [hit.id];
    this.refreshUI();
    this.longPressMenu?.open(hit, clientX, clientY);
  }

  handleLongPressAction(action, hit) {
    const solid = hit?.id ? this.state.solids.get(hit.id) : null;
    if (!solid) return;

    if (action === 'resize') {
      this.state.selectedIds = [solid.id];
      this.state.tool = 'select';
      this.refreshUI();
      const badge = document.getElementById('pushpull-dim-badge');
      if (badge && !badge.hidden) {
        badge.click();
        const inp = document.getElementById('pushpull-thickness-input') || document.getElementById('ribbon-width-input');
        if (inp) this.numpad?.openFor(inp);
      } else {
        const wInput = document.querySelector('#inspector-content input[type="number"][data-numpad="true"]');
        if (wInput) this.numpad?.openFor(wInput);
      }
      return;
    }

    if (action === 'sketch') {
      if (hit.point && hit.faceNormalWorld) {
        this.sceneMgr.workplane.lockToSurface(hit.point, hit.faceNormalWorld);
        this.sceneMgr.alignCameraToWorkplane(250);
        this.state.tool = 'sketch';
        this.refreshUI();
        this.ui.showToast('Locked to face — flat 90° sketch view ready.');
      }
      return;
    }

    if (action === 'hollow') {
      this.shellSolid(solid, 2.0, 'top');
      return;
    }

    if (action === 'copy') {
      this.duplicateSolid(solid, 10);
      return;
    }

    if (action === 'delete') {
      this.state.selectedIds = [solid.id];
      this.deleteSelected();
    }
  }

  duplicateSolid(solid, offsetX = 10) {
    if (!solid) return null;
    const partner = this.getActiveMirrorPartner(solid);
    if (partner) {
      const pairId = nextId('mpair');
      const copy = this.createSolidRecord(`${solid.name} Copy`, solid.kind, solid.geometry.clone(), {
        ...structuredClone(solid.meta || {}),
        mirrorPairId: pairId,
      });
      copy.position.copy(solid.position).add(new THREE.Vector3(offsetX, 0, 0));
      copy.rotation.copy(solid.rotation);
      copy.scale.copy(solid.scale);

      const pCopy = this.createSolidRecord(`${partner.name} Copy`, partner.kind, partner.geometry.clone(), {
        ...structuredClone(partner.meta || {}),
        mirrorPairId: pairId,
      });
      mirrorTransformAcrossX(copy, pCopy);

      this.state.solids.set(copy.id, copy);
      this.state.solids.set(pCopy.id, pCopy);
      this.state.selectedIds = [copy.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Copied mirror pair (+${offsetX} mm / -${offsetX} mm X).`);
      return copy;
    }

    const cleanMeta = structuredClone(solid.meta || {});
    delete cleanMeta.mirrorPairId;
    const copy = this.createSolidRecord(`${solid.name} Copy`, solid.kind, solid.geometry.clone(), cleanMeta);
    copy.position.copy(solid.position).add(new THREE.Vector3(offsetX, 0, 0));
    copy.rotation.copy(solid.rotation);
    copy.scale.copy(solid.scale);
    this.state.solids.set(copy.id, copy);
    this.state.selectedIds = [copy.id];
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Copied "${solid.name}" (+${offsetX} mm X).`);
    return copy;
  }

  setTool(tool) {
    this.inputRouter?.cancelStroke?.();
    this.inputRouter?.clearLinePolygon?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    this.longPressMenu?.close?.();
    this.sceneMgr?.setAxisGuide?.(null, null, null);
    if (tool === 'tube') {
      const sk = this.state.selectedIds.map((id) => this.state.sketches.get(id)).find(Boolean);
      if (sk) {
        this.tubeSketch(sk, sk.tubeDiameter ?? 10, sk.tubeProfile ?? 'circular');
        return;
      }
    }
    if (tool === 'loft') {
      const closed = this.state.selectedIds.filter((id) => this.state.sketches.get(id)?.closed);
      if (closed.length >= 2) {
        this.runLoft();
        return;
      }
      this.ui.showToast('Check 2+ closed sketches in Outliner, then press Loft.');
    }
    if (tool === 'union' || tool === 'subtract') {
      const solids = this.state.selectedIds.filter((id) => this.state.solids.has(id));
      if (solids.length === 2) {
        this.runBoolean(tool);
        return;
      }
      this.ui.showToast(`Select 2 solids in Outliner, then press ${tool === 'union' ? 'Union' : 'Cut'}.`);
    }
    if (tool === 'pushpull') {
      const sk = this.state.selectedIds.map((id) => this.state.sketches.get(id)).find((s) => s?.closed);
      if (sk) {
        this.state.tool = 'select';
        this.refreshUI();
        this.ui.showToast('Drag the blue 3D arrow or use Inspector Push/Pull.');
        return;
      }
    }

    if (tool === 'facesketch') {
      this.state.tool = 'facesketch';
      this.refreshUI();
      this.ui.showToast('Sketch on Face: click any flat face of a solid.');
      return;
    }
    if (tool === 'layflat') {
      this.state.tool = 'layflat';
      this.refreshUI();
      this.ui.showToast('Lay Flat active: click any solid face to sit it flat on Y=0.');
      return;
    }
    if (tool === 'measure') {
      this.state.tool = 'measure';
      this.refreshUI();
      this.ui.showToast('Measure active: click two points/vertices to measure in mm.');
      return;
    }
    if (tool === 'slice') {
      this.state.tool = 'slice';
      this.refreshUI();
      this.ui.showToast('Slice active: draw a straight or curved line across a solid.');
      return;
    }
    if (tool === 'fastener') {
      this.state.tool = 'fastener';
      this.ui.toggleFastenerPanel(true);
      this.refreshUI();
      this.ui.showToast('Fasteners active: click a solid face to place cutter, or use Add Cutter.');
      return;
    }

    if (tool !== 'measure') {
      this.sceneMgr.measureTool.clear();
    }

    this.state.tool = tool;
    this.refreshUI();
  }

  setRibbonThicknessMode(val) {
    this.state.defaultRibbonThickness = val;
  }

  getSliceTargetSolid() { return this.refSlice.getSliceTargetSolid(); }
  getSliceTargetCenter() { return this.refSlice.getSliceTargetCenter(); }
  performKnifeSlice(pts2D, viewPlane) { return this.refSlice.performKnifeSlice(pts2D, viewPlane); }
  resolvePendingSlice(choice) { return this.refSlice.resolvePendingSlice(choice); }
  loadReferenceImageFile(file) { return this.refSlice.loadReferenceImageFile(file); }
  loadReferenceImageElement(img) { return this.refSlice.loadReferenceImageElement(img); }
  setReferenceImageOpacity(opacity) { return this.refSlice.setReferenceImageOpacity(opacity); }
  toggleReferenceImageVisible() { return this.refSlice.toggleReferenceImageVisible(); }
  removeReferenceImage() { return this.refSlice.removeReferenceImage(); }
  startReferenceCalibration() { return this.refSlice.startReferenceCalibration(); }
  pickCalibrationPoint(ndc) { return this.refSlice.pickCalibrationPoint(ndc); }
  applyReferenceCalibration(targetMm) { return this.refSlice.applyReferenceCalibration(targetMm); }
  cancelReferenceCalibration() { return this.refSlice.cancelReferenceCalibration(); }

  shellSolid(solid, wallThicknessMm = 2.0, openFace = 'top') {
    if (!solid) return;
    if (this.liveBoolSession) this.commitLiveBooleanSession();
    try {
      const geo = createShellGeometry(solid.geometry, { wallThicknessMm, openFace });
      const check = analyzeManifold(geo);
      if (!check.isWatertight) {
        geo.dispose();
        this.ui.showToast('Operation created open edges and was reverted to keep your model printable. Try a thinner wall.', 4500);
        return;
      }
      solid.geometry.dispose();
      solid.geometry = geo;
      solid.kind = 'shell';
      solid.meta = { ...solid.meta, wallThicknessMm, openFace };
      const partner = this.getActiveMirrorPartner(solid);
      if (partner) {
        syncMirrorGeometryAcrossX(solid, partner);
        partner.kind = 'shell';
        partner.meta = { ...partner.meta, wallThicknessMm, openFace };
      }
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Hollowed solid (${wallThicknessMm} mm wall, open: ${openFace}).`);
    } catch (err) {
      this.ui.showToast(`Hollow failed: ${err.message}`);
    }
  }

  layFlatAtClick(ndc) {
    const hit = this.sceneMgr.pickSurfaceHit(ndc);
    if (!hit) {
      this.ui.showToast('Click directly on a solid face to lay it flat.');
      return;
    }
    const solid = this.state.solids.get(hit.id);
    if (!solid) return;
    const { angleDeg } = applyLayFlatToSolid(solid, hit.faceNormalWorld);
    this.state.selectedIds = [solid.id];
    this.state.tool = 'select';
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Laid "${solid.name}" flat on bed (rotated ${angleDeg.toFixed(1)}°).`);
  }

  measureAtClick(ndc) {
    const pt = this.sceneMgr.pickMeasurePoint(ndc);
    if (!pt) return;
    const res = this.sceneMgr.measureTool.addPoint(pt);
    this.sceneMgr.requestRender();
    if (res?.stage === 'first') {
      this.ui.showToast('Point A set. Click a second point/vertex.');
    } else if (res?.stage === 'complete') {
      this.ui.showToast(`Distance: ${res.distance.toFixed(2)} mm`);
    }
  }

  dropSelectedToBed() {
    const solids = this.state.selectedIds.map((id) => this.state.solids.get(id)).filter(Boolean);
    if (solids.length === 0) return;
    for (const s of solids) dropSolidToBed(s);
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Dropped ${solids.length} solid(s) to Y=0 bed.`);
  }

  alignSelected(axis) {
    const solids = this.state.selectedIds.map((id) => this.state.solids.get(id)).filter(Boolean);
    if (solids.length < 2) {
      this.ui.showToast('Select 2+ solids to align.');
      return;
    }
    alignSolids(solids, axis);
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Aligned ${solids.length} solids on ${axis.toUpperCase()} axis.`);
  }

  applyArrayToSolid(solid, config = {}) {
    if (!solid) return null;
    try {
      const mat = new THREE.Matrix4().compose(
        solid.position,
        new THREE.Quaternion().setFromEuler(solid.rotation),
        solid.scale
      );
      const baseGeo = solid.geometry.clone();
      baseGeo.applyMatrix4(mat);

      const res = config.kind === 'circular'
        ? createCircularArray(baseGeo, config)
        : createLinearArray(baseGeo, config);
      baseGeo.dispose();

      if (config.merge && res.merged) {
        const check = analyzeManifold(res.merged);
        if (!check.isWatertight) {
          res.merged.dispose();
          this.ui.showToast('Merged array produced a non-watertight mesh — kept original solid.');
          return null;
        }
        solid.geometry.dispose();
        solid.geometry = res.merged;
        solid.position.set(0, 0, 0);
        solid.rotation.set(0, 0, 0);
        solid.scale.set(1, 1, 1);
        solid.kind = 'array';
        this.state.selectedIds = [solid.id];
        this.state.pushHistory();
        this.refreshUI();
        this.ui.showToast(`Created merged ${config.kind} array (${res.count}×).`);
        return [solid.id];
      }

      const createdIds = [solid.id];
      if (config.kind === 'circular' && res.geometries[0]) {
        // Keep res.geometries[0] so the primary solid sits on the circular array radius
        solid.geometry.dispose();
        solid.geometry = res.geometries[0];
        solid.position.set(0, 0, 0);
        solid.rotation.set(0, 0, 0);
        solid.scale.set(1, 1, 1);
      } else if (res.geometries[0]) {
        res.geometries[0].dispose();
      }
      for (let i = 1; i < res.geometries.length; i++) {
        const copy = this.createSolidRecord(`${solid.name} [${i + 1}]`, 'array', res.geometries[i], { arrayKind: config.kind });
        this.state.solids.set(copy.id, copy);
        createdIds.push(copy.id);
      }
      this.state.selectedIds = createdIds;
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Created ${config.kind} array (${res.count} solids).`);
      return createdIds;
    } catch (err) {
      this.ui.showToast(`Array failed: ${err.message}`);
      return null;
    }
  }

  addFastenerCutter(config = {}, surfaceHit = null) {
    try {
      const rawGeo = createFastenerCutterGeometry(config);
      const dims = getFastenerDimensions(config.size, config.clearance);
      let geo = rawGeo;
      if (surfaceHit) {
        geo = orientGeometryToSurface(rawGeo, surfaceHit.point, surfaceHit.faceNormalWorld);
        rawGeo.dispose();
      } else {
        geo.translate(0, 14, 0);
      }
      const label = `${dims.size} ${config.type} Cutter`;
      const solid = this.createSolidRecord(label, 'fastener', geo, {
        ...config,
        targetId: surfaceHit?.id || null,
        isFastenerCutter: true,
      });
      this.state.solids.set(solid.id, solid);
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Placed ${label} (Ø${dims.holeDia} mm). Click Subtract Cut to carve.`);
      return solid;
    } catch (err) {
      this.ui.showToast(`Fastener failed: ${err.message}`);
      return null;
    }
  }

  subtractSelectedFastener() {
    const cutter = this.state.selectedIds
      .map((id) => this.state.solids.get(id))
      .find((s) => s?.meta?.isFastenerCutter || s?.kind === 'fastener');
    if (!cutter) {
      this.ui.showToast('Select a fastener cutter first.');
      return null;
    }

    let target = cutter.meta?.targetId ? this.state.solids.get(cutter.meta.targetId) : null;
    if (!target || target.id === cutter.id) {
      target = Array.from(this.state.solids.values()).find((s) => s.id !== cutter.id && s.visible && !s.meta?.isFastenerCutter);
    }
    if (!target) {
      this.ui.showToast('No target solid found to subtract from.');
      return null;
    }

    let resultGeo = null;
    let partnerRes = null;
    try {
      const matA = new THREE.Matrix4().compose(target.position, new THREE.Quaternion().setFromEuler(target.rotation), target.scale);
      const matB = new THREE.Matrix4().compose(cutter.position, new THREE.Quaternion().setFromEuler(cutter.rotation), cutter.scale);
      resultGeo = performBoolean(target.geometry, matA, cutter.geometry, matB, 'subtract');
      const check = analyzeManifold(resultGeo);
      if (!check.isWatertight) {
        resultGeo.dispose();
        this.ui.showToast('Operation created open edges and was reverted to keep your model printable. Try a slightly different cut angle or overlap.', 4500);
        return null;
      }

      // Compute mirrored partner cut BEFORE mutating target (atomic rollback if partner fails)
      const targetPartner = this.getActiveMirrorPartner(target);
      if (targetPartner && targetPartner.id !== cutter.id && targetPartner.visible) {
        const cutterWorld = cutter.geometry.clone();
        cutterWorld.applyMatrix4(matB);
        const mirrorCutter = createMirroredGeometry(cutterWorld, { x: true, y: false, z: false });
        cutterWorld.dispose();
        try {
          const matTP = new THREE.Matrix4().compose(targetPartner.position, new THREE.Quaternion().setFromEuler(targetPartner.rotation), targetPartner.scale);
          partnerRes = performBoolean(targetPartner.geometry, matTP, mirrorCutter, null, 'subtract');
          const pCheck = analyzeManifold(partnerRes);
          if (!pCheck.isWatertight) {
            partnerRes.dispose();
            resultGeo.dispose();
            this.ui.showToast('Operation created open edges on the mirrored partner and was reverted to keep your model printable.', 4500);
            return null;
          }
        } finally {
          mirrorCutter.dispose();
        }
      }

      target.geometry.dispose();
      target.geometry = resultGeo;
      target.position.set(0, 0, 0);
      target.rotation.set(0, 0, 0);
      target.scale.set(1, 1, 1);
      resultGeo = null;

      if (targetPartner && partnerRes) {
        targetPartner.geometry.dispose();
        targetPartner.geometry = partnerRes;
        targetPartner.position.set(0, 0, 0);
        targetPartner.rotation.set(0, 0, 0);
        targetPartner.scale.set(1, 1, 1);
        partnerRes = null;
      }

      cutter.geometry.dispose();
      this.state.solids.delete(cutter.id);
      this.state.selectedIds = [target.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Subtracted ${cutter.name} from "${target.name}".`);
      return target;
    } catch (err) {
      resultGeo?.dispose();
      partnerRes?.dispose();
      this.ui.showToast(`Subtract failed: ${err.message}`);
      return null;
    }
  }

  setTransformMode(mode) {
    this.state.transformMode = mode;
    if (this.state.tool === 'sketch') this.state.tool = 'select';
    this.refreshUI();
  }

  setPlaneMode(mode) {
    this.inputRouter?.cancelStroke?.();
    this.state.planeMode = mode;
    this.sceneMgr.workplane.setMode(mode);
    this.refreshUI();
  }

  setDepthOffset(offsetMm) {
    this.state.depthOffset = Math.max(-100, Math.min(100, Math.round(offsetMm)));
    this.sceneMgr.workplane.setDepthOffset(this.state.depthOffset);
    this.ui.syncHeader(
      this.state,
      this.sceneMgr.workplane.getActivePlane().label,
      Boolean(this.sceneMgr.workplane.surfaceLock)
    );
    this.sceneMgr.requestRender();
  }

  toggleMirrorAxis(axis) {
    this.state.mirror[axis] = !this.state.mirror[axis];
    this.sceneMgr.updateMirrorVisuals(this.state.mirror);
    this.refreshUI();
  }

  toggleMirrorMerge() {
    this.state.mirror.merge = !this.state.mirror.merge;
    this.refreshUI();
  }

  setMaterialMode(mode) {
    this.state.materialMode = mode;
    this.refreshUI();
  }

  toggleFingerDraw() {
    this.state.fingerDraw = !this.state.fingerDraw;
    this.refreshUI();
    this.ui.showToast(this.state.fingerDraw ? 'Finger Draw ON (touch draws)' : 'Finger Draw OFF (touch orbits)');
  }

  toggleSafeGpuMode() {
    const nextMode = this.sceneMgr.safeGpuActive ? 'off' : 'on';
    const { profile, needsReloadForAntialias } = this.sceneMgr.setSafeGpuMode(nextMode);
    this.ui.syncSafeGpuUI(profile);
    if (profile.safeGpuActive) {
      this.ui.showToast(
        needsReloadForAntialias
          ? 'Safe GPU Mode ON (DPR 1×, 60 FPS cap). Reload to disable antialiasing.'
          : 'Safe GPU Mode ON (DPR 1×, 60 FPS cap, shadows off).'
      );
    } else {
      this.ui.showToast(
        needsReloadForAntialias
          ? 'Safe GPU Mode OFF. Reload to restore antialiasing.'
          : 'Safe GPU Mode OFF.'
      );
    }
  }

  selectSingle(id, additive = false) {
    this.state.selectedIds = applySelectionClick(this.state.selectedIds, id, {
      additive,
      multiSelect: Boolean(this.state.multiSelect),
    });
    this.refreshUI();
  }

  toggleMultiSelect(force) {
    this.state.multiSelect = typeof force === 'boolean' ? force : !this.state.multiSelect;
    this.refreshUI();
    this.ui.showToast(this.state.multiSelect ? 'Multi-Select ON — tap solids to add/remove' : 'Multi-Select OFF');
    return this.state.multiSelect;
  }

  zoomToFit(durationMs = 250) {
    const pose = this.sceneMgr.zoomToFit(this.state.selectedIds, durationMs);
    this.ui.showToast(this.state.selectedIds.length > 0 ? 'Focused on selection' : 'Framed all objects');
    return pose;
  }

  renameItem(id, newName) {
    const trimmed = String(newName || '').trim();
    if (!trimmed) return false;
    const item = this.state.sketches.get(id) || this.state.solids.get(id);
    if (!item || item.name === trimmed) return false;
    item.name = trimmed.slice(0, 48);
    this.state.pushHistory();
    this.refreshUI();
    this.ui.showToast(`Renamed to "${item.name}"`);
    return true;
  }

  mergeVisibleSolids() {
    if (this.liveBoolSession) this.commitLiveBooleanSession();
    const visibleSolids = Array.from(this.state.solids.values()).filter((s) => s.visible);
    if (visibleSolids.length < 2) {
      this.ui.showToast('Need at least 2 visible solids to merge.');
      return null;
    }

    const worldGeos = visibleSolids.map((s) => {
      const m = new THREE.Matrix4().compose(
        s.position,
        new THREE.Quaternion().setFromEuler(s.rotation),
        s.scale
      );
      const g = s.geometry.clone();
      g.applyMatrix4(m);
      return g;
    });

    try {
      const { geometry: accGeo, hadDisjointShells } = unionMultipleGeometries(worldGeos);
      const check = analyzeManifold(accGeo);
      if (!check.isWatertight) {
        accGeo.dispose();
        this.ui.showToast('Merge created open edges and was reverted to keep your model printable.', 4500);
        return null;
      }

      for (const s of visibleSolids) {
        s.geometry.dispose();
        this.state.solids.delete(s.id);
      }
      const mergedSolid = this.createSolidRecord('Merged Body', 'union', accGeo, { mergedCount: visibleSolids.length });
      this.state.solids.set(mergedSolid.id, mergedSolid);
      this.state.selectedIds = [mergedSolid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(
        hadDisjointShells
          ? 'Merged into 1 body (disjoint shells)'
          : `Merged ${visibleSolids.length} visible solids into 1 watertight body.`
      );
      return mergedSolid;
    } catch (err) {
      this.ui.showToast(`Merge failed: ${err.message}`);
      return null;
    } finally {
      for (const g of worldGeos) g.dispose();
    }
  }

  toggleSelection(id, checked) {
    if (checked && !this.state.selectedIds.includes(id)) {
      this.state.selectedIds = [...this.state.selectedIds, id];
    } else if (!checked) {
      this.state.selectedIds = this.state.selectedIds.filter((x) => x !== id);
    }
    this.refreshUI();
  }

  toggleVisibility(id) {
    const obj = this.state.sketches.get(id) || this.state.solids.get(id);
    if (!obj) return;
    obj.visible = !obj.visible;
    this.refreshUI();
  }

  setSolidScaleAxis(id, axis, value) {
    const solid = this.state.solids.get(id);
    if (!solid) return;
    solid.scale[axis] = Math.max(0.05, value);
    const partner = this.getActiveMirrorPartner(solid);
    if (partner) mirrorTransformAcrossX(solid, partner);
    this.state.pushHistory();
    this.refreshUI();
  }

  resizeSelectedSketchDimension(id, v1, field = 'primary', v2 = null) {
    const sk = this.state.sketches.get(id);
    if (!sk) return false;
    const ok = resizeSketchToDimension(sk, v1, field);
    if (sk.type === 'rectangle' && Number.isFinite(v2) && v2 > 0.1) {
      resizeSketchToDimension(sk, v2, 'height');
    }
    if (ok) {
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(
        sk.type === 'rectangle' && Number.isFinite(v2)
          ? `Resized to ${v1} × ${v2} mm`
          : `Resized to ${v1} mm`
      );
    }
    return ok;
  }

  setSolidDimensionAnchored(id, axis, targetMm, anchor = 'center', aspectLock = false) {
    const solid = this.state.solids.get(id);
    if (!solid) return null;
    const bb = resizeSolidAnchored(solid, axis, targetMm, { anchor, aspectLock });
    if (bb) {
      const partner = this.getActiveMirrorPartner(solid);
      if (partner) syncMirrorGeometryAcrossX(solid, partner);
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Resized ${axis.toUpperCase()} to ${targetMm} mm (${anchor}).`);
    }
    return bb;
  }

  scaleSelectedToMeasure(targetMm, mode = 'uniform') {
    const mt = this.sceneMgr.measureTool;
    if (!mt.pointA || !mt.pointB) {
      this.ui.showToast('Measure two points first.');
      return null;
    }
    const solidId = this.state.selectedIds.find((id) => this.state.solids.has(id)) ||
      Array.from(this.state.solids.keys())[0];
    if (!solidId) {
      this.ui.showToast('No solid available to scale.');
      return null;
    }
    const solid = this.state.solids.get(solidId);
    const res = scaleSolidToMeasuredDistance(solid, mt.pointA, mt.pointB, targetMm, mode);
    if (res) {
      const partner = this.getActiveMirrorPartner(solid);
      if (partner) syncMirrorGeometryAcrossX(solid, partner);
      mt.clear();
      this.state.selectedIds = [solid.id];
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Scaled "${solid.name}" to ${targetMm} mm (×${res.ratio.toFixed(3)}).`);
    }
    return res;
  }

  duplicateSelected() {
    const created = [];
    const handledPairs = new Set();
    for (const id of this.state.selectedIds) {
      if (this.state.solids.has(id)) {
        const s = this.state.solids.get(id);
        const existingPair = s.meta?.mirrorPairId;
        if (existingPair && handledPairs.has(existingPair)) continue;

        const partner = this.getActiveMirrorPartner(s);
        if (partner) {
          handledPairs.add(existingPair);
          const newPairId = nextId('mpair');
          const copy = this.createSolidRecord(`${s.name} Copy`, s.kind, s.geometry.clone(), {
            ...structuredClone(s.meta || {}),
            mirrorPairId: newPairId,
          });
          copy.position.copy(s.position).add(new THREE.Vector3(16, 0, 16));
          copy.rotation.copy(s.rotation);
          copy.scale.copy(s.scale);

          const pCopy = this.createSolidRecord(`${partner.name} Copy`, partner.kind, partner.geometry.clone(), {
            ...structuredClone(partner.meta || {}),
            mirrorPairId: newPairId,
          });
          mirrorTransformAcrossX(copy, pCopy);

          this.state.solids.set(copy.id, copy);
          this.state.solids.set(pCopy.id, pCopy);
          created.push(copy.id);
        } else {
          const cleanMeta = structuredClone(s.meta || {});
          delete cleanMeta.mirrorPairId;
          const copy = this.createSolidRecord(`${s.name} Copy`, s.kind, s.geometry.clone(), cleanMeta);
          copy.position.copy(s.position).add(new THREE.Vector3(16, 0, 16));
          copy.rotation.copy(s.rotation);
          copy.scale.copy(s.scale);
          this.state.solids.set(copy.id, copy);
          created.push(copy.id);
        }
      } else if (this.state.sketches.has(id)) {
        const sk = this.state.sketches.get(id);
        const copy = {
          ...structuredClone({ ...sk, plane: undefined }),
          id: nextId('sk'),
          name: `${sk.name} Copy`,
          plane: {
            origin: sk.plane.origin.clone().addScaledVector(sk.plane.normal, 12),
            uAxis: sk.plane.uAxis.clone(),
            vAxis: sk.plane.vAxis.clone(),
            normal: sk.plane.normal.clone(),
            label: sk.plane.label,
          },
        };
        this.state.sketches.set(copy.id, copy);
        created.push(copy.id);
      }
    }
    if (created.length > 0) {
      this.state.selectedIds = created;
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Duplicated ${created.length} item(s).`);
    }
  }

  deleteSelected() {
    let count = 0;
    const toDelete = new Set(this.state.selectedIds);
    for (const id of [...toDelete]) {
      const solid = this.state.solids.get(id);
      if (solid) {
        const partner = this.getActiveMirrorPartner(solid);
        if (partner) toDelete.add(partner.id);
      }
    }
    if (
      this.liveBoolSession &&
      (toDelete.has(this.liveBoolSession.hostId) ||
        toDelete.has(this.liveBoolSession.childId) ||
        toDelete.has(this.liveBoolSession.hostPartnerId))
    ) {
      this.cancelTransientSessions(false);
    }
    for (const id of toDelete) {
      if (this.state.sketches.delete(id)) count++;
      if (this.state.solids.has(id)) {
        this.state.solids.get(id).geometry.dispose();
        this.state.solids.delete(id);
        count++;
      }
    }
    this.state.selectedIds = [];
    if (count > 0) {
      this.state.pushHistory();
      this.refreshUI();
      this.ui.showToast(`Deleted ${count} item(s).`);
    }
  }

  syncFromTransformGizmo() {
    const mesh = this.sceneMgr.transformControls.object;
    if (!mesh || !mesh.userData?.id) return;
    const solid = this.state.solids.get(mesh.userData.id);
    if (!solid) return;
    solid.position.copy(mesh.position);
    solid.rotation.copy(mesh.rotation);
    solid.scale.copy(mesh.scale);

    const partner = this.getActiveMirrorPartner(solid);
    if (partner) {
      mirrorTransformAcrossX(solid, partner);
      const partnerMesh = this.sceneMgr.solidMeshes.get(partner.id);
      if (partnerMesh) {
        partnerMesh.position.copy(partner.position);
        partnerMesh.rotation.copy(partner.rotation);
        partnerMesh.scale.copy(partner.scale);
      }
      this.sceneMgr.requestRender();
    }
    this.updateMetrics();
  }

  loadSnapshot(snap, preSanitized = null) {
    this.inputRouter?.cancelStroke?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    this.cancelTransientSessions(false);

    const clean = preSanitized || sanitizeSnapshot(snap);
    if (!clean.valid && (!Array.isArray(snap?.sketches) || !Array.isArray(snap?.solids))) {
      return clean;
    }

    for (const s of this.state.solids.values()) s.geometry.dispose();
    this.state.sketches.clear();
    this.state.solids.clear();

    const allIds = [];
    for (const sk of clean.sketches) {
      allIds.push(sk.id);
      this.state.sketches.set(sk.id, sk);
    }
    for (const so of clean.solids) {
      allIds.push(so.id);
      this.state.solids.set(so.id, {
        id: so.id,
        name: so.name,
        visible: so.visible,
        kind: so.kind,
        meta: so.meta,
        position: new THREE.Vector3(...so.position),
        rotation: new THREE.Euler(...so.rotation),
        scale: new THREE.Vector3(...so.scale),
        geometry: so.geometry,
      });
    }
    syncIdCounter(allIds);
    this.state.selectedIds = clean.selectedIds.filter((id) => this.state.sketches.has(id) || this.state.solids.has(id));
    if (clean.mirror) {
      this.state.mirror = { ...this.state.mirror, ...clean.mirror };
      this.sceneMgr.updateMirrorVisuals(this.state.mirror);
    }
    if (clean.materialMode) this.state.materialMode = clean.materialMode;
    if (clean.ghostSketches !== undefined) this.state.ghostSketches = clean.ghostSketches;
    this.refreshUI();
    return clean;
  }

  undo() {
    this.inputRouter?.cancelStroke?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    const snap = this.state.undoSnapshot();
    if (snap) {
      this.state.markDirty();
      this.loadSnapshot(snap);
      this.ui.showToast('Undo');
    }
  }

  redo() {
    this.inputRouter?.cancelStroke?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    const snap = this.state.redoSnapshot();
    if (snap) {
      this.state.markDirty();
      this.loadSnapshot(snap);
      this.ui.showToast('Redo');
    }
  }

  loadTemplate(name, toast = true) {
    this.inputRouter?.cancelStroke?.();
    this.sceneMgr?.pushPull?.cancelDrag?.();
    this.cancelTransientSessions(false);
    for (const s of this.state.solids.values()) s.geometry.dispose();
    this.state.sketches.clear();
    this.state.solids.clear();

    const tpl = loadTemplateData(name);
    for (const sk of tpl.sketches) this.state.sketches.set(sk.id, sk);
    for (const so of tpl.solids) this.state.solids.set(so.id, so);
    this.state.selectedIds = tpl.sketches.length > 0 ? [tpl.sketches[0].id] : tpl.solids.length > 0 ? [tpl.solids[0].id] : [];
    this.state.pushHistory();
    this.refreshUI();
    if (toast) this.ui.showToast(tpl.message);
  }

  saveProjectJSON() { return this.io.saveProjectJSON(); }
  loadProjectFile(file) { return this.io.loadProjectFile(file); }
  importMeshFromFile(file, unit = 'mm') { return this.io.importMeshFromFile(file, unit); }
  importMeshFromBuffer(name, format, data, unit = 'mm') { return this.io.importMeshFromBuffer(name, format, data, unit); }
  rescaleLastImported(factor) { return this.io.rescaleLastImported(factor); }
  confirmExportWithGate(format, meshes, doExportFn) { return this.io.confirmExportWithGate(format, meshes, doExportFn); }
  exportSTL() { return this.io.exportSTL(); }
  export3MF() { return this.io.export3MF(); }
  exportGLB() { return this.io.exportGLB(); }

  updateMetrics(force = false) {
    if (!force && this.ui.isDrawerCollapsed?.()) {
      this.ui._drawerDirty = true;
      return;
    }
    const meshes = this.sceneMgr.getVisibleSolidMeshes();
    if (meshes.length === 0) {
      this.ui.updateAnalysis(null);
      return;
    }
    this.ui.updateAnalysis(computeSceneSolidMetrics(meshes));
  }

  refreshSceneAndMetrics() {
    this.sceneMgr.syncSketches(this.state.sketches, this.state.selectedIds, this.state.ghostSketches);
    this.sceneMgr.syncSolids(
      this.state.solids,
      this.state.selectedIds,
      this.state.materialMode,
      this.state.transformMode,
      this.state.tool
    );
    this.sceneMgr.syncPushPullHandle(this.state.sketches, this.state.solids, this.state.selectedIds, this.liveBoolSession);
    this.updateMetrics(false);
  }

  getSerializedCadState() { return this.ai.getSerializedCadState(); }
  copyAIContextPrompt() { return this.ai.copyAIContextPrompt(); }
  applyCleanDesignPayload(payload, options = {}) { return this.ai.applyCleanDesignPayload(payload, options); }
  copyRecipeShareLink(rawText = '') { return this.ai.copyRecipeShareLink(rawText); }
  toggleGhostSketches(force) { return this.ai.toggleGhostSketches(force); }
  updateSolidById(id, patch = {}) { return this.ai.updateSolidById(id, patch); }
  deleteSolidsById(ids = []) { return this.ai.deleteSolidsById(ids); }

  refreshUI() {
    this.refreshSceneAndMetrics();
    this.ui.syncHeader(
      this.state,
      this.sceneMgr.workplane.getActivePlane().label,
      Boolean(this.sceneMgr.workplane.surfaceLock)
    );
    if (this.ui.isDrawerCollapsed?.()) {
      this.ui._drawerDirty = true;
    } else {
      this.ui._drawerDirty = false;
      this.ui.renderOutliner(this.state);
      this.ui.renderInspector(this.state);
    }
    if (this.state.sketches.size > 0 || this.state.solids.size > 0) {
      this.scheduleAutosave();
    }
  }
}

// Wire grazing banner quick-fix buttons
document.getElementById('btn-grazing-auto')?.addEventListener('click', () => {
  if (window.sketchCAD) {
    window.sketchCAD.setPlaneMode('auto');
    document.querySelectorAll('[data-plane]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.plane === 'auto')));
    const banner = document.getElementById('grazing-banner');
    if (banner) banner.hidden = true;
  }
});
document.getElementById('btn-grazing-look')?.addEventListener('click', () => {
  if (window.sketchCAD) {
    window.sketchCAD.lookAtActivePlane();
    const banner = document.getElementById('grazing-banner');
    if (banner) banner.hidden = true;
  }
});

// Wire global error recovery shield & emergency ?reset=1 escape hatch
document.getElementById('btn-fatal-keep-reload')?.addEventListener('click', () => {
  window.location.reload();
});
document.getElementById('btn-fatal-reset')?.addEventListener('click', async () => {
  await clearAllPersistence();
  const cleanUrl = window.location.pathname;
  window.location.replace(cleanUrl);
});

window.addEventListener('error', (e) => {
  // Ignore benign cross-origin script errors without detail
  if (e?.message === 'Script error.') return;
  showFatalRecoveryOverlay('Application Error', e?.error?.stack || e?.message || 'Unexpected error');
});

window.addEventListener('unhandledrejection', (e) => {
  showFatalRecoveryOverlay('Unexpected Error', e?.reason?.stack || e?.reason?.message || String(e?.reason));
});

async function bootstrap() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('reset') === '1') {
    await clearAllPersistence();
    window.location.replace(window.location.pathname);
    return;
  }
  try {
    const canvas = document.getElementById('viewport');
    const prebuiltWebGL = await createWebGLRendererWithDiagnostics(canvas, { retryDelayMs: 250 });
    window.sketchCAD = new SketchCADApp(prebuiltWebGL);
  } catch (err) {
    const msg = err?.message || String(err);
    const isWebGL = /webgl/i.test(msg);
    showFatalRecoveryOverlay(
      isWebGL ? 'WebGL 3D Context Unavailable' : 'Startup Error',
      isWebGL
        ? 'Your browser could not allocate a WebGL 3D context (often caused by too many open 3D tabs or a recent GPU reset). Close extra tabs and restart your browser — your drawing is safely saved.'
        : err?.stack || msg,
      err?.technicalDetail || (isWebGL ? msg : '')
    );
  }
}

bootstrap();
