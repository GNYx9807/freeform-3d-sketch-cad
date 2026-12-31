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

    this.bindStaticEvents();
  }

  showToast(msg, duration = 2400) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, duration);
  }

  bindStaticEvents() {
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
    document.getElementById('btn-export-stl').addEventListener('click', () => this.app.exportSTL());
    document.getElementById('btn-export-3mf').addEventListener('click', () => this.app.export3MF());
    document.getElementById('btn-export-glb').addEventListener('click', () => this.app.exportGLB());

    document.getElementById('btn-toggle-inspector').addEventListener('click', (e) => {
      const collapsed = this.drawer.classList.toggle('collapsed');
      e.currentTarget.setAttribute('aria-pressed', String(!collapsed));
    });

    // AI Cleanup panel controls
    const aiBtn = document.getElementById('btn-ai-cleanup');
    const aiPanel = document.getElementById('ai-cleanup-panel');
    aiBtn.addEventListener('click', () => {
      const willOpen = aiPanel.hidden;
      aiPanel.hidden = !willOpen;
      aiBtn.setAttribute('aria-pressed', String(willOpen));
      if (willOpen && this.drawer.classList.contains('collapsed')) {
        this.drawer.classList.remove('collapsed');
        document.getElementById('btn-toggle-inspector').setAttribute('aria-pressed', 'true');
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

    document.getElementById('btn-duplicate').addEventListener('click', () => this.app.duplicateSelected());
    document.getElementById('btn-delete').addEventListener('click', () => this.app.deleteSelected());
  }

  syncHeader(state, activePlaneLabel, surfaceLocked) {
    this.depthSlider.value = String(state.depthOffset);
    this.depthValue.textContent = `${state.depthOffset} mm`;
    this.hudPlane.textContent = `Plane: ${activePlaneLabel}`;
    this.surfaceBadge.hidden = !surfaceLocked;

    document.querySelectorAll('[data-mirror]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Boolean(state.mirror[btn.dataset.mirror])));
    });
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

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = `outliner-eye-btn${item.visible ? '' : ' hidden-item'}`;
      eyeBtn.textContent = item.visible ? '◉' : '○';
      eyeBtn.title = item.visible ? 'Hide' : 'Show';
      eyeBtn.ariaLabel = item.visible ? `Hide ${item.name}` : `Show ${item.name}`;
      eyeBtn.addEventListener('click', () => this.app.toggleVisibility(item.id));

      row.append(cb, nameBtn, eyeBtn);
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

    // Editable mm bounding box dimensions via scale
    solid.geometry.computeBoundingBox();
    const size = solid.geometry.boundingBox.getSize(new THREE.Vector3());
    const w = Math.max(0.1, (size.x || 1) * solid.scale.x);
    const h = Math.max(0.1, (size.y || 1) * solid.scale.y);
    const d = Math.max(0.1, (size.z || 1) * solid.scale.z);

    this.inspectorContent.appendChild(
      this.makeNumberRow('Width X (mm)', Number(w.toFixed(1)), 1, 1000, 1, (v) => {
        if (size.x > 0.01) this.app.setSolidScaleAxis(solid.id, 'x', v / size.x);
      })
    );
    this.inspectorContent.appendChild(
      this.makeNumberRow('Height Y (mm)', Number(h.toFixed(1)), 1, 1000, 1, (v) => {
        if (size.y > 0.01) this.app.setSolidScaleAxis(solid.id, 'y', v / size.y);
      })
    );
    this.inspectorContent.appendChild(
      this.makeNumberRow('Depth Z (mm)', Number(d.toFixed(1)), 1, 1000, 1, (v) => {
        if (size.z > 0.01) this.app.setSolidScaleAxis(solid.id, 'z', v / size.z);
      })
    );

    const hr = document.createElement('hr');
    hr.className = 'inspector-divider';
    this.inspectorContent.appendChild(hr);

    // Shell / Hollow controls
    let wallMm = 2.5;
    let openFace = 'top';
    this.inspectorContent.appendChild(
      this.makeNumberRow('Wall (mm)', wallMm, 0.4, 25, 0.5, (v) => {
        wallMm = v;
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

    const solidActions = document.createElement('div');
    solidActions.className = 'action-stack';
    const shellBtn = document.createElement('button');
    shellBtn.type = 'button';
    shellBtn.className = 'primary-action';
    shellBtn.textContent = 'Apply Shell';
    shellBtn.addEventListener('click', () => this.app.shellSolid(solid, wallMm, openFace));

    const bedBtn = document.createElement('button');
    bedBtn.type = 'button';
    bedBtn.textContent = 'Drop to Bed';
    bedBtn.addEventListener('click', () => this.app.dropSelectedToBed());
    solidActions.append(shellBtn, bedBtn);
    this.inspectorContent.appendChild(solidActions);

    const hint = document.createElement('p');
    hint.className = 'empty-note';
    hint.textContent = 'Tip: Press F for Lay Flat, M for Measure, V to Move/Rotate/Scale.';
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
