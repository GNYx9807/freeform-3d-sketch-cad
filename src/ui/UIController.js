import * as THREE from 'three';

export class UIController {
  constructor(app) {
    this.app = app;
    this.toastTimer = null;

    this.outlinerList = document.getElementById('outliner-list');
    this.inspectorContent = document.getElementById('inspector-content');
    this.selectionBadge = document.getElementById('selection-badge');
    this.watertightBadge = document.getElementById('watertight-badge');
    this.metricBBox = document.getElementById('metric-bbox');
    this.metricTris = document.getElementById('metric-tris');
    this.metricVolume = document.getElementById('metric-volume');
    this.metricWeight = document.getElementById('metric-weight');
    this.hudPlane = document.getElementById('hud-plane');
    this.surfaceBadge = document.getElementById('surface-lock-badge');
    this.depthSlider = document.getElementById('depth-slider');
    this.depthValue = document.getElementById('depth-value');
    this.toastEl = document.getElementById('status-toast');
    this.drawer = document.getElementById('inspector-drawer');
    this.contextBar = document.getElementById('context-bar');
    this.drawerPinned = false;
    this._drawerDirty = false;

    this.bindStaticEvents();
  }

  isDrawerCollapsed() {
    return Boolean(this.drawer?.classList.contains('collapsed'));
  }

  flushDrawerIfOpen() {
    if (!this._drawerDirty || this.isDrawerCollapsed()) return;
    this._drawerDirty = false;
    this.app.updateMetrics?.(true);
    this.renderOutliner(this.app.state);
    this.renderInspector(this.app.state);
  }

  getFastenerConfig() {
    return {
      size: document.getElementById('fastener-size')?.value || 'M3',
      type: document.getElementById('fastener-type')?.value || 'counterbore',
      clearance: document.getElementById('fastener-clearance')?.value || 'normal',
      depthMm: parseFloat(document.getElementById('fastener-depth')?.value || '16'),
    };
  }

  toggleFastenerPanel(show) {
    const panel = document.getElementById('fastener-panel');
    if (panel) panel.hidden = !show;
    if (show && this.drawer.classList.contains('collapsed')) {
      this.drawer.classList.remove('collapsed');
      document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'true');
      this.flushDrawerIfOpen();
    }
  }

  updateAutosaveStatus(timestamp) {
    const el = document.getElementById('autosave-status');
    if (!el) return;
    if (!timestamp) {
      el.textContent = 'Auto-save ready';
      return;
    }
    const d = new Date(timestamp);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    el.textContent = `Auto-saved ${hh}:${mm}`;
  }

  showRecoveryBanner(durationMs = 5000) {
    const el = document.getElementById('recovery-banner');
    if (!el) return;
    el.hidden = false;
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => {
      el.hidden = true;
    }, durationMs);
  }

  hideRecoveryBanner() {
    clearTimeout(this.recoveryTimer);
    const el = document.getElementById('recovery-banner');
    if (el) el.hidden = true;
  }

  showToast(msg, duration = 2400) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, duration);
  }

  showUnitWarning(message) {
    const banner = document.getElementById('import-unit-banner');
    const msgEl = document.getElementById('import-unit-msg');
    if (banner && msgEl) {
      msgEl.textContent = message;
      banner.hidden = false;
    }
  }

  hideUnitWarning() {
    const banner = document.getElementById('import-unit-banner');
    if (banner) banner.hidden = true;
  }

  bindStaticEvents() {
    // File menu -> New Scene & Recovery banner button
    document.getElementById('btn-new-scene')?.addEventListener('click', () => {
      this.app.resetNewScene();
    });
    document.getElementById('btn-recovery-new')?.addEventListener('click', () => {
      this.app.resetNewScene();
    });

    // Starter templates
    const tplSelect = document.getElementById('template-select');
    tplSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val) {
        this.app.loadTemplate(val);
        e.target.selectedIndex = 0;
      }
    });

    // Workplane buttons
    document.querySelectorAll('[data-plane]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.plane;
        this.app.setPlaneMode(mode);
        document.querySelectorAll('[data-plane]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      });
    });

    // Look At Plane (90° perpendicular camera align)
    document.getElementById('btn-look-at-plane')?.addEventListener('click', () => {
      this.app.lookAtActivePlane();
    });

    // Quick live Mirror X toggle in top bar
    document.getElementById('btn-quick-mirror-x')?.addEventListener('click', () => {
      this.app.toggleMirrorAxis('x');
    });

    // Pen draw modes (Solid / Ribbon / Cut / Wire) & 2D shape tools (Freehand / Rect / Circle / Line)
    document.querySelectorAll('[data-pen-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setPenMode(btn.dataset.penMode);
        this.closeMenus?.();
      });
    });
    document.querySelectorAll('[data-draw-shape]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setDrawShape(btn.dataset.drawShape);
      });
    });
    document.getElementById('btn-quick-snap')?.addEventListener('click', () => {
      this.app.toggleSnapEnabled();
    });

    // 3D Snap & Auto-Chain toggles
    document.getElementById('btn-snap-toggle')?.addEventListener('click', () => {
      this.app.toggleSnapEnabled();
    });
    document.getElementById('btn-chain-toggle')?.addEventListener('click', () => {
      this.app.toggleAutoChain();
    });

    // Depth offset
    this.depthSlider.addEventListener('input', (e) => {
      this.app.setDepthOffset(Number(e.target.value));
    });
    document.getElementById('depth-minus').addEventListener('click', () => {
      this.app.setDepthOffset(this.app.state.depthOffset - 10);
    });
    document.getElementById('depth-plus').addEventListener('click', () => {
      this.app.setDepthOffset(this.app.state.depthOffset + 10);
    });
    document.getElementById('depth-reset').addEventListener('click', () => {
      this.app.setDepthOffset(0);
    });

    // Mirror toggles
    document.querySelectorAll('[data-mirror]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const axis = btn.dataset.mirror;
        this.app.toggleMirrorAxis(axis);
      });
    });
    document.getElementById('mirror-merge-btn').addEventListener('click', () => {
      this.app.toggleMirrorMerge();
    });

    // Material mode
    document.getElementById('material-select').addEventListener('change', (e) => {
      this.app.setMaterialMode(e.target.value);
    });

    // Left toolbar modeling tools
    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setTool(btn.dataset.tool);
      });
    });

    // Finger Draw toggle
    document.getElementById('btn-finger-draw').addEventListener('click', () => {
      this.app.toggleFingerDraw();
    });

    // Safe GPU Mode toggle
    document.getElementById('btn-safe-gpu')?.addEventListener('click', () => {
      this.app.toggleSafeGpuMode();
    });

    // Transform gizmo modes
    document.querySelectorAll('[data-transform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setTransformMode(btn.dataset.transform);
      });
    });

    // History, JSON, Export, Inspector Toggle
    document.getElementById('btn-undo').addEventListener('click', () => this.app.undo());
    document.getElementById('btn-redo').addEventListener('click', () => this.app.redo());
    document.getElementById('btn-save-json').addEventListener('click', () => this.app.saveProjectJSON());
    const fileInput = document.getElementById('file-load-json');
    document.getElementById('btn-load-json').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.app.loadProjectFile(file);
      e.target.value = '';
    });

    // STL / OBJ mesh import button + drag & drop
    const importInput = document.getElementById('file-import-mesh');
    document.getElementById('btn-import-mesh').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.app.importMeshFromFile(file, 'mm');
      e.target.value = '';
    });

    // Reference image trace controls
    const refInput = document.getElementById('file-ref-image');
    document.getElementById('btn-add-ref-image')?.addEventListener('click', () => refInput?.click());
    document.getElementById('btn-pen-ref-image')?.addEventListener('click', () => refInput?.click());
    refInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.app.loadReferenceImageFile(file);
      e.target.value = '';
    });
    document.getElementById('ref-opacity-slider')?.addEventListener('input', (e) => {
      this.app.setReferenceImageOpacity(Number(e.target.value) / 100);
    });
    document.getElementById('btn-ref-calibrate')?.addEventListener('click', () => {
      this.app.startReferenceCalibration();
    });
    document.getElementById('btn-ref-toggle-vis')?.addEventListener('click', (e) => {
      const vis = this.app.toggleReferenceImageVisible();
      e.currentTarget.textContent = vis ? 'Hide' : 'Show';
    });
    document.getElementById('btn-ref-remove')?.addEventListener('click', () => {
      this.app.removeReferenceImage();
    });
    document.getElementById('btn-ref-cal-apply')?.addEventListener('click', () => {
      const val = parseFloat(document.getElementById('ref-cal-mm')?.value);
      if (Number.isFinite(val) && val > 0.1) {
        this.app.applyReferenceCalibration(val);
      }
    });
    document.getElementById('btn-ref-cal-cancel')?.addEventListener('click', () => {
      this.app.cancelReferenceCalibration();
    });

    // Knife Slice resolution buttons
    document.getElementById('btn-slice-drop-a')?.addEventListener('click', () => this.app.resolvePendingSlice('dropA'));
    document.getElementById('btn-slice-drop-b')?.addEventListener('click', () => this.app.resolvePendingSlice('dropB'));
    document.getElementById('btn-slice-keep-both')?.addEventListener('click', () => this.app.resolvePendingSlice('keepBoth'));
    document.getElementById('btn-slice-cancel')?.addEventListener('click', () => this.app.resolvePendingSlice('cancel'));

    // Live Add | Cut | Separate boolean mode bar
    document.querySelectorAll('[data-bool-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.switchLiveBooleanMode(btn.dataset.boolMode);
      });
    });

    // Outliner Merge Visible button
    document.getElementById('btn-merge-visible')?.addEventListener('click', () => {
      this.app.mergeVisibleSolids();
    });

    // Tablet-first Solid Action Bar (Multi-Select, Transform, Hollow, Copy, Union, Cut, Align, Bed, Properties, Delete)
    this.solidActionBar = document.getElementById('solid-action-bar');
    document.getElementById('solid-ctx-multi')?.addEventListener('click', () => {
      this.app.toggleMultiSelect();
    });
    document.querySelectorAll('[data-solid-transform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setTool('select');
        this.app.setTransformMode(btn.dataset.solidTransform);
      });
    });
    document.getElementById('solid-ctx-hollow')?.addEventListener('click', () => {
      const solid = this.app.state.selectedIds.map((id) => this.app.state.solids.get(id)).find(Boolean);
      if (solid) this.app.shellSolid(solid, 2.0, 'top');
    });
    document.getElementById('solid-ctx-copy')?.addEventListener('click', () => {
      this.app.duplicateSelected();
    });
    document.getElementById('solid-ctx-union')?.addEventListener('click', () => {
      this.app.runBoolean('union');
    });
    document.getElementById('solid-ctx-cut')?.addEventListener('click', () => {
      this.app.runBoolean('subtract');
    });
    document.getElementById('solid-ctx-align-x')?.addEventListener('click', () => {
      this.app.alignSelected('x');
    });
    document.getElementById('solid-ctx-align-z')?.addEventListener('click', () => {
      this.app.alignSelected('z');
    });
    document.getElementById('solid-ctx-bed')?.addEventListener('click', () => {
      this.app.dropSelectedToBed();
    });
    document.getElementById('solid-ctx-props')?.addEventListener('click', () => {
      const isCollapsed = this.drawer.classList.contains('collapsed');
      this.drawerPinned = isCollapsed;
      this.drawer.classList.toggle('collapsed', !isCollapsed);
      document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', String(isCollapsed));
      document.getElementById('solid-ctx-props')?.setAttribute('aria-pressed', String(isCollapsed));
      if (isCollapsed) this.flushDrawerIfOpen();
    });
    document.getElementById('solid-ctx-delete')?.addEventListener('click', () => {
      this.app.deleteSelected();
    });

    const stage = document.querySelector('.viewport-stage');
    const dropOverlay = document.getElementById('drop-overlay');
    let dragDepth = 0;
    stage.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      dropOverlay.hidden = false;
    });
    stage.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    stage.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.hidden = true;
    });
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (ext === 'stl' || ext === 'obj') {
        this.app.importMeshFromFile(file, 'mm');
      } else if (ext === 'json') {
        this.app.loadProjectFile(file);
      } else {
        this.showToast(`Unsupported file ".${ext}". Drop .STL, .OBJ, or .JSON.`);
      }
    });

    // Unit scale warning banner
    document.querySelectorAll('[data-rescale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const factor = Number(btn.dataset.rescale);
        this.app.rescaleLastImported(factor);
      });
    });
    document.getElementById('btn-dismiss-unit').addEventListener('click', () => {
      this.hideUnitWarning();
    });
    document.getElementById('btn-export-stl').addEventListener('click', () => this.app.exportSTL());
    document.getElementById('btn-export-3mf').addEventListener('click', () => this.app.export3MF());
    document.getElementById('btn-export-glb').addEventListener('click', () => this.app.exportGLB());

    document.getElementById('btn-toggle-inspector').addEventListener('click', (e) => {
      this.closeMenus?.();
      const willOpen = this.drawer.classList.contains('collapsed');
      this.drawerPinned = willOpen;
      this.drawer.classList.toggle('collapsed', !willOpen);
      e.currentTarget.setAttribute('aria-pressed', String(willOpen));
      if (willOpen) this.flushDrawerIfOpen();
    });

    // Dropdown popover menus (File & More)
    const fileBtn = document.getElementById('btn-file-menu');
    const filePop = document.getElementById('file-menu-popover');
    const moreBtn = document.getElementById('btn-more-menu');
    const morePop = document.getElementById('more-menu-popover');

    const closeMenus = () => {
      if (filePop) filePop.hidden = true;
      if (morePop) morePop.hidden = true;
      fileBtn?.setAttribute('aria-expanded', 'false');
      moreBtn?.setAttribute('aria-expanded', 'false');
    };
    this.closeMenus = closeMenus;

    fileBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = filePop.hidden;
      closeMenus();
      filePop.hidden = !willOpen;
      fileBtn.setAttribute('aria-expanded', String(willOpen));
    });
    moreBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = morePop.hidden;
      closeMenus();
      morePop.hidden = !willOpen;
      moreBtn.setAttribute('aria-expanded', String(willOpen));
    });
    filePop?.querySelectorAll('.menu-item').forEach((item) => {
      item.addEventListener('click', () => closeMenus());
    });
    morePop?.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => closeMenus());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMenus();
    });

    // Bottom floating Sketch Context Bar (State B)
    document.getElementById('ctx-extrude')?.addEventListener('click', () => {
      const sk = this.app.state.selectedIds.map((id) => this.app.state.sketches.get(id)).find((s) => s?.closed);
      if (sk) this.app.extrudeSketch(sk, 20, 0, 'new');
      else this.showToast('Close the sketch loop first to extrude.');
    });
    document.getElementById('ctx-tube')?.addEventListener('click', () => {
      const sk = this.app.state.selectedIds.map((id) => this.app.state.sketches.get(id)).find(Boolean);
      if (sk) this.app.tubeSketch(sk, sk.tubeDiameter ?? 10, sk.tubeProfile ?? 'circular');
    });
    document.getElementById('ctx-loft')?.addEventListener('click', () => this.app.runLoft());
    document.getElementById('ctx-raw-toggle')?.addEventListener('click', () => {
      const sk = this.app.state.selectedIds.map((id) => this.app.state.sketches.get(id)).find(Boolean);
      if (sk && !sk.is3DPolyline) {
        this.app.setSketchMode(sk.id, sk.mode === 'raw' ? 'clean' : 'raw');
      }
    });
    document.getElementById('ctx-open-inspector')?.addEventListener('click', () => {
      this.drawerPinned = true;
      this.drawer.classList.remove('collapsed');
      document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'true');
      this.flushDrawerIfOpen();
    });
    document.getElementById('ctx-delete')?.addEventListener('click', () => this.app.deleteSelected());

    document.getElementById('btn-close-drawer')?.addEventListener('click', () => {
      this.drawerPinned = false;
      this.drawer.classList.add('collapsed');
      document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'false');
    });
    document.getElementById('btn-menu-fasteners')?.addEventListener('click', () => {
      closeMenus();
      this.drawerPinned = true;
      this.toggleFastenerPanel(true);
    });
    document.getElementById('btn-close-fasteners')?.addEventListener('click', () => {
      this.toggleFastenerPanel(false);
    });

    // Fastener library controls
    document.getElementById('btn-add-fastener')?.addEventListener('click', () => {
      this.app.addFastenerCutter(this.getFastenerConfig());
    });
    document.getElementById('btn-sub-fastener')?.addEventListener('click', () => {
      this.app.subtractSelectedFastener();
    });

    // AI Cleanup panel controls
    const aiBtn = document.getElementById('btn-ai-cleanup');
    const aiPanel = document.getElementById('ai-cleanup-panel');
    aiBtn.addEventListener('click', () => {
      this.closeMenus?.();
      const willOpen = aiPanel.hidden;
      aiPanel.hidden = !willOpen;
      aiBtn.setAttribute('aria-pressed', String(willOpen));
      if (willOpen) {
        this.drawerPinned = true;
        this.drawer.classList.remove('collapsed');
        document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'true');
        this.flushDrawerIfOpen();
      }
    });
    document.getElementById('btn-ghost-toggle').addEventListener('click', () => {
      this.app.toggleGhostSketches();
    });
    document.getElementById('btn-ai-copy-prompt').addEventListener('click', () => {
      this.app.copyAIContextPrompt();
    });
    document.getElementById('btn-ai-apply').addEventListener('click', () => {
      const input = document.getElementById('ai-json-input').value;
      const errEl = document.getElementById('ai-error-msg');
      errEl.hidden = true;
      errEl.textContent = '';
      try {
        const cleaned = input.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
        const parsed = JSON.parse(cleaned);
        this.app.applyCleanDesignPayload(parsed);
      } catch (err) {
        errEl.textContent = err?.message || 'Invalid JSON payload.';
        errEl.hidden = false;
      }
    });
    document.getElementById('btn-ai-copy-link')?.addEventListener('click', () => {
      const input = document.getElementById('ai-json-input')?.value || '';
      this.app.copyRecipeShareLink(input);
    });

    // Measure Tool -> Scale-to-Measure controls
    const scaleBtn = document.getElementById('btn-measure-scale');
    const targetMmInput = document.getElementById('measure-target-mm');
    const scaleModeSelect = document.getElementById('measure-scale-mode');
    const triggerMeasureScale = () => {
      const val = parseFloat(targetMmInput?.value);
      if (Number.isFinite(val) && val > 0.1) {
        this.app.scaleSelectedToMeasure(val, scaleModeSelect?.value || 'uniform');
      }
    };
    scaleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerMeasureScale();
    });
    targetMmInput?.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') triggerMeasureScale();
    });
    document.getElementById('measure-label')?.addEventListener('pointerdown', (e) => e.stopPropagation());

    document.getElementById('btn-duplicate').addEventListener('click', () => this.app.duplicateSelected());
    document.getElementById('btn-delete').addEventListener('click', () => this.app.deleteSelected());
  }

  syncSafeGpuUI(profile) {
    const active = Boolean(profile?.safeGpuActive);
    const btn = document.getElementById('btn-safe-gpu');
    if (btn) {
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = active ? 'Safe GPU: ON' : 'Safe GPU';
    }
    const badge = document.getElementById('safe-gpu-badge');
    if (badge) {
      badge.hidden = !active;
    }
  }

  syncHeader(state, activePlaneLabel, surfaceLocked) {
    this.depthSlider.value = String(state.depthOffset);
    this.depthValue.textContent = `${state.depthOffset} mm`;
    this.hudPlane.textContent = `Plane: ${activePlaneLabel}`;
    this.surfaceBadge.hidden = !surfaceLocked;

    document.querySelectorAll('[data-mirror]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Boolean(state.mirror[btn.dataset.mirror])));
    });
    const quickMirrorBtn = document.getElementById('btn-quick-mirror-x');
    if (quickMirrorBtn) quickMirrorBtn.setAttribute('aria-pressed', String(Boolean(state.mirror.x)));
    document.querySelectorAll('[data-pen-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.penMode === (state.penMode || 'solid')));
    });
    document.querySelectorAll('[data-draw-shape]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.drawShape === (state.drawShape || 'freehand')));
    });
    const quickSnap = document.getElementById('btn-quick-snap');
    if (quickSnap) quickSnap.setAttribute('aria-pressed', String(Boolean(state.snapEnabled)));
    document.getElementById('mirror-merge-btn').setAttribute('aria-pressed', String(state.mirror.merge));
    document.getElementById('material-select').value = state.materialMode;
    document.getElementById('btn-finger-draw').setAttribute('aria-pressed', String(state.fingerDraw));

    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.tool === state.tool));
    });
    document.querySelectorAll('[data-transform]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.transform === state.transformMode));
    });

    document.getElementById('btn-undo').setAttribute('aria-disabled', String(!state.canUndo()));
    document.getElementById('btn-redo').setAttribute('aria-disabled', String(!state.canRedo()));
    const ghostBtn = document.getElementById('btn-ghost-toggle');
    if (ghostBtn) ghostBtn.setAttribute('aria-pressed', String(Boolean(state.ghostSketches)));
    const snapBtn = document.getElementById('btn-snap-toggle');
    if (snapBtn) snapBtn.setAttribute('aria-pressed', String(Boolean(state.snapEnabled)));
    const chainBtn = document.getElementById('btn-chain-toggle');
    if (chainBtn) chainBtn.setAttribute('aria-pressed', String(Boolean(state.autoChain)));

    this.syncContextualLayout(state);
  }

  /**
   * 3-State Contextual UI:
   * - State A (no selection): hide bottom context bar & collapse right drawer (unless pinned)
   * - State B (sketch(es) selected): show floating bottom sketch action bar
   * - State C (solid(s) selected): open solid properties drawer automatically
   */
  syncContextualLayout(state) {
    const sel = state.selectedIds || [];
    const selectedSolids = sel.map((id) => state.solids.get(id)).filter(Boolean);
    const hasSketch = sel.some((id) => state.sketches.has(id));
    const hasSolid = selectedSolids.length > 0;
    const mirrorSyncBadge = document.getElementById('mirror-sync-badge');
    if (mirrorSyncBadge) {
      const showMirrorSync = Boolean(
        state.mirror?.x &&
        selectedSolids.some((s) => Boolean(s.meta?.mirrorPairId) && this.app.getActiveMirrorPartner?.(s))
      );
      mirrorSyncBadge.hidden = !showMirrorSync;
    }
    const penBar = document.getElementById('pen-mode-bar');
    if (penBar) {
      penBar.hidden = state.tool !== 'sketch' || hasSketch || hasSolid;
    }

    const solidBar = this.solidActionBar || document.getElementById('solid-action-bar');
    const showSolidBar = !hasSketch && (hasSolid || state.tool === 'select');
    if (solidBar) {
      solidBar.hidden = !showSolidBar;
      if (showSolidBar) {
        const multiBtn = document.getElementById('solid-ctx-multi');
        if (multiBtn) {
          multiBtn.setAttribute('aria-pressed', String(Boolean(state.multiSelect)));
          multiBtn.textContent = state.multiSelect ? 'Multi ON' : 'Multi';
        }
        const singleMode = selectedSolids.length === 1;
        const multiMode = selectedSolids.length >= 2;
        const anySolid = selectedSolids.length >= 1;

        const setVis = (id, vis) => {
          const el = document.getElementById(id);
          if (el) el.hidden = !vis;
        };
        setVis('solid-ctx-div', anySolid);
        solidBar.querySelectorAll('[data-solid-transform]').forEach((b) => {
          b.hidden = !singleMode;
          b.setAttribute('aria-pressed', String(b.dataset.solidTransform === state.transformMode));
        });
        setVis('solid-ctx-hollow', singleMode);
        setVis('solid-ctx-copy', anySolid);
        setVis('solid-ctx-union', multiMode);
        setVis('solid-ctx-cut', multiMode);
        setVis('solid-ctx-align-x', multiMode);
        setVis('solid-ctx-align-z', multiMode);
        setVis('solid-ctx-bed', multiMode);
        setVis('solid-ctx-props', anySolid);
        setVis('solid-ctx-delete', anySolid);

        const propsBtn = document.getElementById('solid-ctx-props');
        if (propsBtn) {
          propsBtn.setAttribute('aria-pressed', String(!this.drawer.classList.contains('collapsed')));
        }
      }
    }

    if (hasSolid) {
      if (this.contextBar) this.contextBar.hidden = true;
      // Keep the viewport spacious by default; only open Inspector when user pins/clicks Properties
      if (!this.drawerPinned) {
        this.drawer.classList.add('collapsed');
        document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'false');
      }
      return;
    }

    if (hasSketch) {
      if (this.contextBar) {
        this.contextBar.hidden = false;
        const selectedSketches = sel.map((id) => state.sketches.get(id)).filter(Boolean);
        const closedCount = selectedSketches.filter((s) => s.closed).length;
        const extBtn = document.getElementById('ctx-extrude');
        const loftBtn = document.getElementById('ctx-loft');
        const rawBtn = document.getElementById('ctx-raw-toggle');
        if (extBtn) extBtn.setAttribute('aria-disabled', String(closedCount === 0));
        if (loftBtn) loftBtn.setAttribute('aria-disabled', String(closedCount < 2));
        if (rawBtn && selectedSketches.length === 1) {
          rawBtn.textContent = selectedSketches[0].mode === 'raw' ? 'Show Clean' : 'Show Raw';
        }
      }
      if (!this.drawerPinned) {
        this.drawer.classList.add('collapsed');
        document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'false');
      }
      return;
    }

    // State A: nothing selected
    if (this.contextBar) this.contextBar.hidden = true;
    if (!this.drawerPinned) {
      this.drawer.classList.add('collapsed');
      document.getElementById('btn-toggle-inspector')?.setAttribute('aria-pressed', 'false');
    }
  }

  renderOutliner(state) {
    this.outlinerList.innerHTML = '';
    const items = [];
    for (const sk of state.sketches.values()) {
      items.push({ id: sk.id, name: sk.name, kind: 'Sketch', visible: sk.visible });
    }
    for (const so of state.solids.values()) {
      items.push({ id: so.id, name: so.name, kind: 'Solid', visible: so.visible });
    }

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'Scene is empty. Draw a sketch or pick a template.';
      this.outlinerList.appendChild(p);
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      const isSelected = state.selectedIds.includes(item.id);
      row.className = `outliner-item${isSelected ? ' selected' : ''}`;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isSelected;
      cb.ariaLabel = `Select ${item.name}`;
      cb.addEventListener('change', (e) => {
        this.app.toggleSelection(item.id, e.target.checked);
      });

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'outliner-name-btn';
      nameBtn.innerHTML = `<span class="outliner-kind">${item.kind === 'Sketch' ? '✎' : '◆'}</span>`;
      const span = document.createElement('span');
      span.textContent = item.name;
      nameBtn.appendChild(span);
      nameBtn.addEventListener('click', (e) => {
        this.app.selectSingle(item.id, e.shiftKey || e.metaKey || e.ctrlKey);
      });

      const startInlineRename = () => {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'outliner-rename-input';
        input.value = item.name;
        input.maxLength = 48;
        input.ariaLabel = `Rename ${item.name}`;
        let done = false;
        const commit = (save) => {
          if (done) return;
          done = true;
          if (save) this.app.renameItem(item.id, input.value);
          else this.renderOutliner(this.app.state);
        };
        input.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Enter') commit(true);
          else if (ev.key === 'Escape') commit(false);
        });
        input.addEventListener('blur', () => commit(true));
        nameBtn.replaceWith(input);
        input.focus();
        input.select();
      };

      nameBtn.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        startInlineRename();
      });

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'outliner-rename-btn';
      renameBtn.textContent = '✎';
      renameBtn.title = 'Rename';
      renameBtn.ariaLabel = `Rename ${item.name}`;
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        startInlineRename();
      });

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = `outliner-eye-btn${item.visible ? '' : ' hidden-item'}`;
      eyeBtn.textContent = item.visible ? '◉' : '○';
      eyeBtn.title = item.visible ? 'Hide' : 'Show';
      eyeBtn.ariaLabel = item.visible ? `Hide ${item.name}` : `Show ${item.name}`;
      eyeBtn.addEventListener('click', () => this.app.toggleVisibility(item.id));

      row.append(cb, nameBtn, renameBtn, eyeBtn);
      this.outlinerList.appendChild(row);
    }
  }

  renderInspector(state) {
    this.inspectorContent.innerHTML = '';
    const sel = state.selectedIds;

    if (sel.length === 0) {
      this.selectionBadge.textContent = 'None';
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'Draw on the 3D plane with pen/mouse, or select an object from the Outliner.';
      this.inspectorContent.appendChild(p);
      return;
    }

    if (sel.length > 1) {
      this.selectionBadge.textContent = `${sel.length} Selected`;
      const allSketches = sel.every((id) => state.sketches.has(id) && state.sketches.get(id).closed);
      const twoSolids = sel.length === 2 && sel.every((id) => state.solids.has(id));

      const stack = document.createElement('div');
      stack.className = 'action-stack';
      if (allSketches && sel.length >= 2) {
        const loftBtn = document.createElement('button');
        loftBtn.type = 'button';
        loftBtn.className = 'primary-action';
        loftBtn.textContent = 'Loft Profiles';
        loftBtn.addEventListener('click', () => this.app.runLoft());
        stack.appendChild(loftBtn);
      }
      if (twoSolids) {
        const uBtn = document.createElement('button');
        uBtn.type = 'button';
        uBtn.className = 'primary-action';
        uBtn.textContent = 'Boolean Union';
        uBtn.addEventListener('click', () => this.app.runBoolean('union'));
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.textContent = 'Boolean Cut';
        sBtn.addEventListener('click', () => this.app.runBoolean('subtract'));
        stack.append(uBtn, sBtn);
      }
      if (sel.every((id) => state.solids.has(id)) && sel.length >= 2) {
        ['x', 'y', 'z'].forEach((axis) => {
          const aBtn = document.createElement('button');
          aBtn.type = 'button';
          aBtn.textContent = `Align ${axis.toUpperCase()}`;
          aBtn.addEventListener('click', () => this.app.alignSelected(axis));
          stack.appendChild(aBtn);
        });
        const bedBtn = document.createElement('button');
        bedBtn.type = 'button';
        bedBtn.textContent = 'Drop to Bed';
        bedBtn.addEventListener('click', () => this.app.dropSelectedToBed());
        stack.appendChild(bedBtn);
      }
      if (stack.children.length > 0) {
        this.inspectorContent.appendChild(stack);
      } else {
        const p = document.createElement('p');
        p.className = 'empty-note';
        p.textContent = 'Select 2+ closed sketches to Loft, or 2 solids for Boolean Union / Subtract.';
        this.inspectorContent.appendChild(p);
      }
      return;
    }

    const id = sel[0];
    if (state.sketches.has(id)) {
      this.renderSketchInspector(state.sketches.get(id), state);
    } else if (state.solids.has(id)) {
      this.renderSolidInspector(state.solids.get(id));
    }
  }

  renderSketchInspector(sk, state) {
    this.selectionBadge.textContent = `Sketch · ${sk.type}`;

    // Clean / Raw toggle
    const seg = document.createElement('div');
    seg.className = 'segmented';
    const cleanBtn = document.createElement('button');
    cleanBtn.type = 'button';
    cleanBtn.textContent = 'Clean';
    cleanBtn.setAttribute('aria-pressed', String(sk.mode !== 'raw'));
    cleanBtn.addEventListener('click', () => this.app.setSketchMode(sk.id, 'clean'));

    const rawBtn = document.createElement('button');
    rawBtn.type = 'button';
    rawBtn.textContent = 'Raw';
    rawBtn.setAttribute('aria-pressed', String(sk.mode === 'raw'));
    rawBtn.addEventListener('click', () => this.app.setSketchMode(sk.id, 'raw'));
    seg.append(cleanBtn, rawBtn);
    this.inspectorContent.appendChild(seg);

    // Optional 1-click geometric shape recognition (Snap Shape)
    if (!sk.is3DPolyline) {
      const snapShapeBtn = document.createElement('button');
      snapShapeBtn.type = 'button';
      snapShapeBtn.textContent = 'Snap Shape (Auto-Clean)';
      snapShapeBtn.addEventListener('click', () => this.app.applySnapShapeToSketch(sk.id));
      this.inspectorContent.appendChild(snapShapeBtn);
    }

    // Snap Strength slider
    this.inspectorContent.appendChild(
      this.makeRangeRow('Snap Strength', sk.snapStrength, 0, 1, 0.05, (v) => {
        this.app.updateSketchSnapStrength(sk.id, v);
      })
    );

    // Parametric dimension fields
    if (sk.type === 'circle') {
      this.inspectorContent.appendChild(
        this.makeNumberRow('Radius (mm)', sk.params.radius, 0.5, 500, 0.5, (v) => {
          this.app.updateSketchParam(sk.id, 'radius', v);
        })
      );
    } else if (sk.type === 'rectangle') {
      this.inspectorContent.appendChild(
        this.makeNumberRow('Width (mm)', sk.params.width, 1, 500, 0.5, (v) => {
          this.app.updateSketchParam(sk.id, 'width', v);
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('Height (mm)', sk.params.height, 1, 500, 0.5, (v) => {
          this.app.updateSketchParam(sk.id, 'height', v);
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('Corner R (mm)', sk.params.cornerRadius || 0, 0, 100, 0.5, (v) => {
          this.app.updateSketchParam(sk.id, 'cornerRadius', v);
        })
      );
    } else if (sk.type === 'line') {
      this.inspectorContent.appendChild(
        this.makeNumberRow('Length (mm)', sk.params.length, 1, 500, 0.5, (v) => {
          this.app.updateSketchParam(sk.id, 'length', v);
        })
      );
    }

    // Extrude / Push-Pull controls for closed sketches
    if (sk.closed) {
      let extrudeH = 20;
      let bevel = 0;
      const opSeg = document.createElement('div');
      opSeg.className = 'segmented three';
      ['new', 'union', 'subtract'].forEach((op) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = op === 'new' ? 'New' : op === 'union' ? 'Union' : 'Cut';
        b.setAttribute('aria-pressed', String(state.pushPullOp === op));
        b.addEventListener('click', () => {
          state.pushPullOp = op;
          this.renderInspector(state);
        });
        opSeg.appendChild(b);
      });
      this.inspectorContent.appendChild(opSeg);

      const hRow = this.makeNumberRow('Extrude (mm)', extrudeH, -200, 200, 1, (v) => {
        extrudeH = v;
      }, false);
      const bRow = this.makeNumberRow('Bevel (mm)', bevel, 0, 15, 0.5, (v) => {
        bevel = v;
      }, false);
      this.inspectorContent.append(hRow, bRow);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary-action';
      btn.textContent = 'Apply Push / Pull';
      btn.addEventListener('click', () => this.app.extrudeSketch(sk, extrudeH, bevel, state.pushPullOp));
      this.inspectorContent.appendChild(btn);
    }

    // Tube controls (open or closed)
    let tubeDia = sk.tubeDiameter ?? 10;
    let tubeProfile = sk.tubeProfile ?? 'circular';
    this.inspectorContent.appendChild(
      this.makeNumberRow('Tube Ø (mm)', tubeDia, 1, 80, 0.5, (v) => {
        tubeDia = v;
        sk.tubeDiameter = v;
      }, false)
    );
    const profRow = document.createElement('div');
    profRow.className = 'field-row';
    const profLabel = document.createElement('label');
    profLabel.textContent = 'Profile';
    const profSelect = document.createElement('select');
    profSelect.innerHTML = `<option value="circular">Circular</option><option value="square">Square</option>`;
    profSelect.value = tubeProfile;
    profSelect.addEventListener('change', (e) => {
      tubeProfile = e.target.value;
      sk.tubeProfile = tubeProfile;
    });
    profRow.append(profLabel, profSelect);
    this.inspectorContent.appendChild(profRow);

    const tubeBtn = document.createElement('button');
    tubeBtn.type = 'button';
    tubeBtn.textContent = 'Create 3D Tube';
    tubeBtn.addEventListener('click', () => this.app.tubeSketch(sk, tubeDia, tubeProfile));
    this.inspectorContent.appendChild(tubeBtn);
  }

  renderSolidInspector(solid) {
    this.selectionBadge.textContent = `Solid · ${solid.kind}`;

    const nameRow = document.createElement('div');
    nameRow.className = 'field-row';
    const lbl = document.createElement('label');
    lbl.textContent = 'Name';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = solid.name;
    inp.addEventListener('change', () => {
      solid.name = inp.value.trim() || solid.name;
      this.app.refreshUI();
    });
    nameRow.append(lbl, inp);
    this.inspectorContent.appendChild(nameRow);

    // Instant 3D parametric controls (Auto-Solid / Ribbon)
    if (solid.meta?.sourceType === 'autoSolid') {
      this.inspectorContent.appendChild(
        this.makeNumberRow('Thickness (mm)', Number((solid.meta.height ?? 6).toFixed(1)), -200, 200, 0.5, (v) => {
          this.app.updateAutoSolidHeight(solid, v);
        })
      );
    } else if (solid.meta?.sourceType === 'ribbon') {
      const rp = solid.meta.ribbonParams || {};
      let curW = rp.width ?? solid.meta.width ?? 4;
      let curT = rp.thickness ?? solid.meta.thickness ?? 4;
      let curP = rp.profile || solid.meta.profile || 'pill';
      if (curP === 'rectangular') curP = 'flat';
      if (curP === 'circular') curP = 'round';
      let startScale = rp.startScale ?? 1.0;
      let midScale = rp.midScale ?? 1.0;
      let endScale = rp.endScale ?? 1.0;

      const commitRibbon = () => {
        this.app.updateRibbonDimensions(solid, curW, curT, curP, { startScale, midScale, endScale });
      };

      const profRow = document.createElement('div');
      profRow.className = 'field-row';
      const profLbl = document.createElement('label');
      profLbl.textContent = 'Profile';
      const profSel = document.createElement('select');
      profSel.id = 'ribbon-profile-select';
      profSel.innerHTML =
        `<option value="pill">Pill (Ergonomic)</option>` +
        `<option value="beveled">Beveled</option>` +
        `<option value="round">Round</option>` +
        `<option value="flat">Flat</option>`;
      profSel.value = curP;
      profSel.addEventListener('change', (e) => {
        curP = e.target.value;
        commitRibbon();
      });
      profRow.append(profLbl, profSel);
      this.inspectorContent.appendChild(profRow);

      this.inspectorContent.appendChild(
        this.makeNumberRow('Width (mm)', Number(curW.toFixed(1)), 0.6, 120, 0.5, (v) => {
          curW = v;
          commitRibbon();
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('Thickness (mm)', Number(curT.toFixed(1)), 0.6, 120, 0.5, (v) => {
          curT = v;
          commitRibbon();
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('Start Taper', Number(startScale.toFixed(2)), 0.3, 2.0, 0.05, (v) => {
          startScale = v;
          commitRibbon();
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('Mid Taper', Number(midScale.toFixed(2)), 0.3, 2.0, 0.05, (v) => {
          midScale = v;
          commitRibbon();
        })
      );
      this.inspectorContent.appendChild(
        this.makeNumberRow('End Taper', Number(endScale.toFixed(2)), 0.3, 2.0, 0.05, (v) => {
          endScale = v;
          commitRibbon();
        })
      );
    }

    // Editable anchored W x H x D mm dimensions with Aspect Lock
    if (!solid.geometry.boundingBox) solid.geometry.computeBoundingBox();
    const size = solid.geometry.boundingBox.getSize(new THREE.Vector3());
    const w = Math.max(0.1, (size.x || 1) * solid.scale.x);
    const h = Math.max(0.1, (size.y || 1) * solid.scale.y);
    const d = Math.max(0.1, (size.z || 1) * solid.scale.z);

    let anchorMode = this.app.state.resizeAnchor || 'center';
    let aspectLock = Boolean(this.app.state.aspectLock);

    const optRow = document.createElement('div');
    optRow.className = 'field-row';
    const anchorSel = document.createElement('select');
    anchorSel.ariaLabel = 'Resize anchor';
    anchorSel.innerHTML =
      `<option value="center">Anchor: Center</option>` +
      `<option value="minX">Anchor: Min X</option>` +
      `<option value="maxX">Anchor: Max X</option>` +
      `<option value="minY">Anchor: Min Y</option>` +
      `<option value="maxY">Anchor: Max Y</option>` +
      `<option value="minZ">Anchor: Min Z</option>` +
      `<option value="maxZ">Anchor: Max Z</option>`;
    anchorSel.value = anchorMode;
    anchorSel.addEventListener('change', (e) => {
      anchorMode = e.target.value;
      this.app.state.resizeAnchor = anchorMode;
    });

    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.id = 'btn-aspect-lock';
    lockBtn.className = 'xs-btn';
    lockBtn.textContent = aspectLock ? 'Lock ON' : 'Lock OFF';
    lockBtn.setAttribute('aria-pressed', String(aspectLock));
    lockBtn.title = 'Lock proportional aspect ratio when resizing W/H/D';
    lockBtn.addEventListener('click', () => {
      aspectLock = !aspectLock;
      this.app.state.aspectLock = aspectLock;
      lockBtn.textContent = aspectLock ? 'Lock ON' : 'Lock OFF';
      lockBtn.setAttribute('aria-pressed', String(aspectLock));
    });
    optRow.append(anchorSel, lockBtn);
    this.inspectorContent.appendChild(optRow);

    this.inspectorContent.appendChild(
      this.makeNumberRow('Width X (mm)', Number(w.toFixed(1)), 1, 2000, 1, (v) => {
        this.app.setSolidDimensionAnchored(solid.id, 'x', v, anchorMode, aspectLock);
      })
    );
    this.inspectorContent.appendChild(
      this.makeNumberRow('Height Y (mm)', Number(h.toFixed(1)), 1, 2000, 1, (v) => {
        this.app.setSolidDimensionAnchored(solid.id, 'y', v, anchorMode, aspectLock);
      })
    );
    this.inspectorContent.appendChild(
      this.makeNumberRow('Depth Z (mm)', Number(d.toFixed(1)), 1, 2000, 1, (v) => {
        this.app.setSolidDimensionAnchored(solid.id, 'z', v, anchorMode, aspectLock);
      })
    );

    const hr = document.createElement('hr');
    hr.className = 'inspector-divider';
    this.inspectorContent.appendChild(hr);

    // One-Tap Hollow (Shell) shortcut right in main solid properties (not buried in Advanced)
    let wallMm = 2.0;
    let openFace = 'top';
    const quickHollowRow = document.createElement('div');
    quickHollowRow.className = 'action-stack';
    const hollowBtn = document.createElement('button');
    hollowBtn.type = 'button';
    hollowBtn.id = 'btn-one-tap-hollow';
    hollowBtn.className = 'primary-action';
    hollowBtn.textContent = 'Hollow (2.0 mm)';
    hollowBtn.title = 'Hollow out solid into a watertight shell';
    hollowBtn.addEventListener('click', () => this.app.shellSolid(solid, wallMm, openFace));

    const bedBtn = document.createElement('button');
    bedBtn.type = 'button';
    bedBtn.textContent = 'Drop to Bed';
    bedBtn.addEventListener('click', () => this.app.dropSelectedToBed());
    quickHollowRow.append(hollowBtn, bedBtn);
    this.inspectorContent.appendChild(quickHollowRow);

    this.inspectorContent.appendChild(
      this.makeNumberRow('Wall (mm)', wallMm, 0.4, 25, 0.5, (v) => {
        wallMm = v;
        hollowBtn.textContent = `Hollow (${v.toFixed(1)} mm)`;
      }, false)
    );
    const faceRow = document.createElement('div');
    faceRow.className = 'field-row';
    const faceLabel = document.createElement('label');
    faceLabel.textContent = 'Open Face';
    const faceSelect = document.createElement('select');
    faceSelect.innerHTML =
      `<option value="top">Top (+Y)</option>` +
      `<option value="bottom">Bottom (−Y)</option>` +
      `<option value="none">Closed (None)</option>` +
      `<option value="front">Front (+Z)</option>` +
      `<option value="back">Back (−Z)</option>` +
      `<option value="right">Right (+X)</option>` +
      `<option value="left">Left (−X)</option>`;
    faceSelect.value = openFace;
    faceSelect.addEventListener('change', (e) => {
      openFace = e.target.value;
    });
    faceRow.append(faceLabel, faceSelect);
    this.inspectorContent.appendChild(faceRow);

    const solidActions2 = document.createElement('div');
    solidActions2.className = 'action-stack';
    const faceSkBtn = document.createElement('button');
    faceSkBtn.type = 'button';
    faceSkBtn.id = 'btn-sketch-on-face';
    faceSkBtn.textContent = 'Sketch on Face';
    faceSkBtn.title = 'Click any face to lock workplane & look flat at it';
    faceSkBtn.addEventListener('click', () => this.app.setTool('facesketch'));
    const flatBtn = document.createElement('button');
    flatBtn.type = 'button';
    flatBtn.id = 'btn-solid-layflat';
    flatBtn.textContent = 'Lay Flat';
    flatBtn.addEventListener('click', () => this.app.setTool('layflat'));
    const boltBtn = document.createElement('button');
    boltBtn.type = 'button';
    boltBtn.textContent = 'Bolt Holes (M2–M5)';
    boltBtn.addEventListener('click', () => this.toggleFastenerPanel(true));
    solidActions2.append(faceSkBtn, flatBtn, boltBtn);
    this.inspectorContent.appendChild(solidActions2);

    // Curve / Bend Modifier (Cylindrical Wrap for eyewear frames & ergonomic parts)
    const bendHr = document.createElement('hr');
    bendHr.className = 'inspector-divider';
    this.inspectorContent.appendChild(bendHr);

    let bendAxis = solid.meta?.bendAxis || 'y';
    let bendAngle = 15;

    const bendAxisRow = document.createElement('div');
    bendAxisRow.className = 'field-row';
    const bendAxisLbl = document.createElement('label');
    bendAxisLbl.textContent = 'Curve / Bend';
    const bendAxisSel = document.createElement('select');
    bendAxisSel.id = 'bend-axis-select';
    bendAxisSel.innerHTML = `<option value="y">Y Axis (Wrap)</option><option value="x">X Axis (Arch)</option>`;
    bendAxisSel.value = bendAxis;
    bendAxisSel.addEventListener('change', (e) => {
      bendAxis = e.target.value;
    });
    bendAxisRow.append(bendAxisLbl, bendAxisSel);
    this.inspectorContent.appendChild(bendAxisRow);

    const bendAngleRow = this.makeNumberRow('Angle (°)', bendAngle, -45, 45, 1, (v) => {
      bendAngle = v;
    }, false);
    const bendAngleInput = bendAngleRow.querySelector('input');
    if (bendAngleInput) bendAngleInput.id = 'bend-angle-input';
    this.inspectorContent.appendChild(bendAngleRow);

    const bendChipsRow = document.createElement('div');
    bendChipsRow.className = 'action-stack';
    for (const presetDeg of [0, 10, 18]) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'xs-btn';
      chip.textContent = `${presetDeg}°`;
      chip.addEventListener('click', () => {
        bendAngle = presetDeg;
        if (bendAngleInput) bendAngleInput.value = String(presetDeg);
      });
      bendChipsRow.appendChild(chip);
    }
    const applyBendBtn = document.createElement('button');
    applyBendBtn.type = 'button';
    applyBendBtn.id = 'btn-apply-bend';
    applyBendBtn.className = 'primary-action';
    applyBendBtn.textContent = 'Apply Bend';
    applyBendBtn.addEventListener('click', () => {
      this.app.bendSolid(solid, { axis: bendAxis, angleDeg: bendAngle });
    });
    bendChipsRow.appendChild(applyBendBtn);
    this.inspectorContent.appendChild(bendChipsRow);

    // Pattern / Array controls tucked inside collapsible Advanced section
    const arrDetails = document.createElement('details');
    arrDetails.className = 'advanced-details';
    const arrSummary = document.createElement('summary');
    arrSummary.textContent = 'Advanced: Array / Pattern';
    arrDetails.appendChild(arrSummary);

    const arrBox = document.createElement('div');
    arrBox.className = 'array-box';
    let arrKind = 'linear';
    let arrAxis = 'x';
    let arrCount = 3;
    let arrSpacing = 25;
    let arrRadius = 30;
    let arrAngle = 360;
    let arrMerge = false;

    const arrHeader = document.createElement('div');
    arrHeader.className = 'segmented';
    const linBtn = document.createElement('button');
    linBtn.type = 'button';
    linBtn.textContent = 'Linear Array';
    linBtn.setAttribute('aria-pressed', 'true');
    const cirBtn = document.createElement('button');
    cirBtn.type = 'button';
    cirBtn.textContent = 'Circular Array';
    cirBtn.setAttribute('aria-pressed', 'false');
    arrHeader.append(linBtn, cirBtn);

    const axisRow = document.createElement('div');
    axisRow.className = 'field-row';
    const axisLbl = document.createElement('label');
    axisLbl.textContent = 'Axis';
    const axisSel = document.createElement('select');
    axisSel.innerHTML = `<option value="x">X</option><option value="y">Y</option><option value="z">Z</option>`;
    axisSel.value = arrAxis;
    axisSel.addEventListener('change', (e) => { arrAxis = e.target.value; });
    axisRow.append(axisLbl, axisSel);

    const countRow = this.makeNumberRow('Count', arrCount, 2, 24, 1, (v) => { arrCount = v; }, false);
    const spaceRow = this.makeNumberRow('Spacing (mm)', arrSpacing, -200, 200, 1, (v) => { arrSpacing = v; }, false);
    const radRow = this.makeNumberRow('Radius (mm)', arrRadius, 1, 200, 1, (v) => { arrRadius = v; }, false);
    const angRow = this.makeNumberRow('Angle (°)', arrAngle, 30, 360, 15, (v) => { arrAngle = v; }, false);
    radRow.hidden = true;
    angRow.hidden = true;

    const mergeLbl = document.createElement('label');
    mergeLbl.className = 'checkbox-row';
    const mergeCb = document.createElement('input');
    mergeCb.type = 'checkbox';
    mergeCb.addEventListener('change', () => { arrMerge = mergeCb.checked; });
    mergeLbl.append(mergeCb, document.createTextNode('Merge copies into one solid'));

    const applyArrBtn = document.createElement('button');
    applyArrBtn.type = 'button';
    applyArrBtn.textContent = 'Apply Array';
    applyArrBtn.addEventListener('click', () => {
      this.app.applyArrayToSolid(solid, {
        kind: arrKind,
        axis: arrAxis,
        count: arrCount,
        spacingMm: arrSpacing,
        radiusMm: arrRadius,
        totalAngleDeg: arrAngle,
        merge: arrMerge,
      });
    });

    linBtn.addEventListener('click', () => {
      arrKind = 'linear';
      linBtn.setAttribute('aria-pressed', 'true');
      cirBtn.setAttribute('aria-pressed', 'false');
      spaceRow.hidden = false;
      radRow.hidden = true;
      angRow.hidden = true;
      axisSel.value = 'x';
      arrAxis = 'x';
    });
    cirBtn.addEventListener('click', () => {
      arrKind = 'circular';
      cirBtn.setAttribute('aria-pressed', 'true');
      linBtn.setAttribute('aria-pressed', 'false');
      spaceRow.hidden = true;
      radRow.hidden = false;
      angRow.hidden = false;
      axisSel.value = 'y';
      arrAxis = 'y';
    });

    arrBox.append(arrHeader, axisRow, countRow, spaceRow, radRow, angRow, mergeLbl, applyArrBtn);
    arrDetails.appendChild(arrBox);
    this.inspectorContent.appendChild(arrDetails);

    const hint = document.createElement('p');
    hint.className = 'empty-note';
    hint.textContent = 'Tip: Press F for Lay Flat, M for Measure, V to Look at Plane.';
    this.inspectorContent.appendChild(hint);
  }

  makeNumberRow(labelText, value, min, max, step, onCommit, fireOnInput = false) {
    const row = document.createElement('div');
    row.className = 'field-row';
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.dataset.numpad = 'true';
    input.dataset.label = labelText;
    if (min < 0) input.dataset.allowNegative = 'true';
    const handler = () => {
      const n = parseFloat(input.value);
      if (Number.isFinite(n)) onCommit(n);
    };
    input.addEventListener(fireOnInput ? 'input' : 'change', handler);
    row.append(label, input);
    return row;
  }

  makeRangeRow(labelText, value, min, max, step, onInput) {
    const row = document.createElement('div');
    row.className = 'field-row';
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => onInput(parseFloat(input.value)));
    row.append(label, input);
    return row;
  }

  updateAnalysis(metrics) {
    if (!metrics || metrics.triangleCount === 0) {
      this.watertightBadge.textContent = 'No Solids';
      this.watertightBadge.className = 'wt-badge wt-empty';
      this.metricBBox.textContent = '—';
      this.metricTris.textContent = '0';
      this.metricVolume.textContent = '0.00 cm³';
      this.metricWeight.textContent = '0.0 g';
      return;
    }

    const { width, height, depth } = metrics.boundingBox;
    this.metricBBox.textContent = `${width.toFixed(1)} × ${height.toFixed(1)} × ${depth.toFixed(1)} mm`;
    this.metricTris.textContent = metrics.triangleCount.toLocaleString();
    this.metricVolume.textContent = `${metrics.volumeCm3.toFixed(2)} cm³`;
    this.metricWeight.textContent = `${metrics.plaWeightGrams.toFixed(1)} g`;

    if (metrics.isWatertight) {
      this.watertightBadge.textContent = 'Watertight';
      this.watertightBadge.className = 'wt-badge wt-ok';
    } else if (metrics.openEdges > 0) {
      this.watertightBadge.textContent = `${metrics.openEdges} Open`;
      this.watertightBadge.className = 'wt-badge wt-warn';
    } else {
      this.watertightBadge.textContent = `${metrics.nonManifoldEdges} Non-Manifold`;
      this.watertightBadge.className = 'wt-badge wt-warn';
    }
  }
}
