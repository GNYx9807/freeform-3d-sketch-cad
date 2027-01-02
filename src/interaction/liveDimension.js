import * as THREE from 'three';
import { computeStrokeLiveMetrics, getSketchDimensionSummary } from '../geometry/dimensions.js';
import { plane2DTo3D } from '../geometry/manifold.js';

/**
 * Manages the floating cursor mm dimension label while sketching AND the clickable
 * inline mm dimension badge anchored to the selected sketch in 3D space.
 */
export class LiveDimensionOverlay {
  constructor(camera, canvas, callbacks) {
    this.camera = camera;
    this.canvas = canvas;
    this.cb = callbacks;

    this.cursorEl = document.getElementById('live-cursor-dim');
    this.badgeEl = document.getElementById('sketch-dim-badge');
    this.projected = new THREE.Vector3();
    this.anchorWorld = new THREE.Vector3();
    this.activeSketch = null;
    this.editing = false;

    this._onBadgeClick = (e) => {
      if (this.editing || !this.activeSketch) return;
      e.stopPropagation();
      this.openEditor();
    };
    if (this.badgeEl) {
      this.badgeEl.addEventListener('click', this._onBadgeClick);
    }
  }

  updateCursor(points2D, clientX, clientY, customLabel = null, cachedRect = null) {
    if (!this.cursorEl) return;
    if (!customLabel && (!points2D || points2D.length < 2)) {
      this.hideCursor();
      return;
    }
    const label = customLabel || computeStrokeLiveMetrics(points2D).label;
    const rect = cachedRect || this.canvas.getBoundingClientRect();
    const x = Math.min(rect.width - 110, Math.max(10, clientX - rect.left + 16));
    const y = Math.max(10, clientY - rect.top - 28);
    this.cursorEl.textContent = label;
    this.cursorEl.style.transform = `translate(${x}px, ${y}px)`;
    this.cursorEl.hidden = false;
  }

  hideCursor() {
    if (this.cursorEl) this.cursorEl.hidden = true;
  }

  attachToSketch(sketch) {
    if (this.editing && this.activeSketch?.id === sketch?.id) return;
    this.editing = false;
    this.activeSketch = sketch || null;
    if (!this.badgeEl) return;

    if (!sketch || !sketch.visible) {
      this.badgeEl.hidden = true;
      return;
    }

    const pts = sketch.mode === 'raw' ? sketch.rawPoints : sketch.points;
    if (!pts || pts.length < 2) {
      this.badgeEl.hidden = true;
      return;
    }

    let cx = 0, cy = 0;
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= pts.length;
    cy /= pts.length;
    this.anchorWorld.copy(plane2DTo3D({ x: cx, y: cy }, sketch.plane));

    const summary = getSketchDimensionSummary(sketch);
    if (!summary) {
      this.badgeEl.hidden = true;
      return;
    }
    this.badgeEl.classList.remove('editing');
    this.badgeEl.textContent = summary.label;
    this.badgeEl.title = 'Click to type exact mm dimension';
    this.badgeEl.hidden = false;
  }

  openEditor() {
    if (!this.activeSketch || !this.badgeEl) return;
    const summary = getSketchDimensionSummary(this.activeSketch);
    if (!summary) return;
    const sketchId = this.activeSketch.id;

    this.editing = true;
    this.badgeEl.classList.add('editing');
    this.badgeEl.innerHTML = '';

    const form = document.createElement('form');
    form.className = 'dim-edit-form';

    const input1 = document.createElement('input');
    input1.type = 'number';
    input1.id = 'sketch-dim-input';
    input1.step = '0.5';
    input1.min = '0.5';
    input1.max = '2000';
    input1.value = String(summary.primaryValue);
    input1.dataset.numpad = 'true';
    input1.dataset.label = this.activeSketch.type === 'circle' ? 'Diameter (mm)' : this.activeSketch.type === 'rectangle' ? 'Width (mm)' : 'Length (mm)';
    input1.ariaLabel = 'Dimension in mm';

    let input2 = null;
    if (this.activeSketch.type === 'rectangle' && summary.secondaryValue !== null) {
      const times = document.createElement('span');
      times.textContent = '×';
      input2 = document.createElement('input');
      input2.type = 'number';
      input2.id = 'sketch-dim-input-h';
      input2.step = '0.5';
      input2.min = '0.5';
      input2.max = '2000';
      input2.value = String(summary.secondaryValue);
      input2.dataset.numpad = 'true';
      input2.dataset.label = 'Height (mm)';
      input2.ariaLabel = 'Height in mm';
      form.append(input1, times, input2);
    } else {
      form.append(input1);
    }

    const okBtn = document.createElement('button');
    okBtn.type = 'submit';
    okBtn.textContent = '✓';
    okBtn.ariaLabel = 'Apply dimension';
    form.appendChild(okBtn);

    const cancel = () => {
      this.editing = false;
      this.attachToSketch(this.activeSketch);
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v1 = parseFloat(input1.value);
      const v2 = input2 ? parseFloat(input2.value) : null;
      this.editing = false;
      if (Number.isFinite(v1) && v1 > 0.1) {
        this.cb.onCommitDimension?.(sketchId, v1, summary.field, v2);
      } else {
        cancel();
      }
    });

    form.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        cancel();
      }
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

  dispose() {
    this.hideCursor();
    this.activeSketch = null;
    this.editing = false;
    if (this.badgeEl) {
      this.badgeEl.hidden = true;
      if (this._onBadgeClick) {
        this.badgeEl.removeEventListener('click', this._onBadgeClick);
      }
    }
  }

  updatePosition() {
    if (!this.badgeEl || this.badgeEl.hidden || !this.activeSketch) return;
    this.projected.copy(this.anchorWorld).project(this.camera);
    if (this.projected.z > 1) {
      this.badgeEl.style.opacity = '0';
      return;
    }
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    const x = (this.projected.x * 0.5 + 0.5) * w;
    const y = (-this.projected.y * 0.5 + 0.5) * h + 24;
    this.badgeEl.style.opacity = '1';
    this.badgeEl.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  }
}
