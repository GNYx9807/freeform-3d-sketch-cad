import { sanitizeSnapshot } from '../core/state.js';
import { dropSolidToBed } from '../geometry/layFlat.js';

/**
 * Lazy-loaded Import / Export / Project persistence controller.
 * Dynamically imports STL/OBJ loaders, GLTF/STL exporters, and .3MF ZIP builder on demand
 * so the initial tablet bundle stays lean and fast.
 */
export class IOController {
  constructor(app) {
    this.app = app;
    this.lastImportedId = null;
  }

  async saveProjectJSON() {
    const { downloadArrayBuffer } = await import('../geometry/export.js');
    const json = JSON.stringify(this.app.state.exportProjectJSON(), null, 2);
    const buf = new TextEncoder().encode(json).buffer;
    downloadArrayBuffer(buf, 'sketch3d-project.f3d.json', 'application/json');
    this.app.ui.showToast('Saved sketch3d-project.f3d.json');
  }

  async loadProjectFile(file) {
    try {
      if (file && typeof file.size === 'number' && file.size > 20 * 1024 * 1024) {
        this.app.ui.showToast('Project file exceeds 20 MB tablet safety limit.', 4000);
        return false;
      }
      const text = await file.text();
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && (data.version === 2 || Array.isArray(data.parts))) {
        await this.app.ai.applyCleanDesignPayload(data, {
          forceReplace: true,
          fitView: true,
          fromShareLink: true,
        });
        this.app.scheduleAutosave();
        await this.app.autosave?.flush?.();
        return true;
      }
      if (!data || typeof data !== 'object' || (!Array.isArray(data.sketches) && !Array.isArray(data.solids))) {
        this.app.ui.showToast('Invalid project file — current scene was kept unchanged.', 4000);
        return false;
      }
      const clean = sanitizeSnapshot(data);
      if (!clean.valid && (data.sketches?.length > 0 || data.solids?.length > 0)) {
        for (const s of clean.solids) s.geometry?.dispose?.();
        this.app.ui.showToast('Invalid project file — current scene was kept unchanged.', 4000);
        return false;
      }
      this.app.loadSnapshot(data, clean);
      this.app.state.pushHistory();
      this.app.scheduleAutosave();
      await this.app.autosave?.flush?.();
      this.app.ui.showToast(`Opened ${file.name}`);
      return true;
    } catch {
      this.app.ui.showToast('Invalid project file — current scene was kept unchanged.', 4000);
      return false;
    }
  }

  async importMeshFromFile(file, unit = 'mm') {
    try {
      const { importMeshFile } = await import('../geometry/importMesh.js');
      const res = await importMeshFile(file, { unit, centerXZ: true, dropToBed: true });
      const solid = this.app.createSolidRecord(res.name, 'imported', res.geometry, {
        sourceFile: res.sourceFile,
        format: res.format,
        unit: res.unit,
      });
      this.app.state.solids.set(solid.id, solid);
      this.app.state.selectedIds = [solid.id];
      this.lastImportedId = solid.id;
      this.app.state.pushHistory();
      this.app.refreshUI();
      if (res.scaleWarning) {
        this.app.ui.showUnitWarning(res.scaleWarning.message);
      } else {
        this.app.ui.hideUnitWarning();
      }
      const wt = res.analysis.isWatertight ? 'watertight' : `${res.analysis.openEdges} open edges`;
      this.app.ui.showToast(`Imported ${res.sourceFile} (${wt}, dropped to Y=0).`);
      return solid;
    } catch (err) {
      this.app.ui.showToast(`Import failed: ${err.message}`);
      return null;
    }
  }

  async importMeshFromBuffer(name, format, data, unit = 'mm') {
    const { parseOBJText, parseSTLBuffer } = await import('../geometry/importMesh.js');
    const res = format === 'obj'
      ? parseOBJText(data, { unit, centerXZ: true, dropToBed: true })
      : parseSTLBuffer(data, { unit, centerXZ: true, dropToBed: true });
    const solid = this.app.createSolidRecord(name, 'imported', res.geometry, {
      sourceFile: `${name}.${format}`,
      format,
      unit: res.unit,
    });
    this.app.state.solids.set(solid.id, solid);
    this.app.state.selectedIds = [solid.id];
    this.lastImportedId = solid.id;
    this.app.state.pushHistory();
    this.app.refreshUI();
    if (res.scaleWarning) {
      this.app.ui.showUnitWarning(res.scaleWarning.message);
    } else {
      this.app.ui.hideUnitWarning();
    }
    return { solid, analysis: res.analysis, scaleWarning: res.scaleWarning };
  }

  rescaleLastImported(factor) {
    const { state } = this.app;
    const id = this.lastImportedId && state.solids.has(this.lastImportedId)
      ? this.lastImportedId
      : state.selectedIds.find((sid) => state.solids.has(sid));
    if (!id || !Number.isFinite(factor) || factor <= 0) return;
    const solid = state.solids.get(id);
    solid.geometry.scale(factor, factor, factor);
    solid.geometry.computeVertexNormals();
    solid.geometry.computeBoundingBox();
    solid.geometry.computeBoundingSphere();
    dropSolidToBed(solid);
    this.app.ui.hideUnitWarning();
    state.pushHistory();
    this.app.refreshUI();
    this.app.ui.showToast(`Rescaled "${solid.name}" by ×${factor}.`);
  }

  async confirmExportWithGate(format, meshes, doExportFn) {
    const { evaluateExportPrintReadiness } = await import('../geometry/export.js');
    const readiness = evaluateExportPrintReadiness(meshes);
    if (readiness.printable) {
      await doExportFn();
      return;
    }
    const overlay = document.getElementById('export-warn-overlay');
    const msgEl = document.getElementById('export-warn-msg');
    const anywayBtn = document.getElementById('btn-export-anyway');
    const cancelBtn = document.getElementById('btn-export-cancel');
    if (!overlay || !msgEl || !anywayBtn || !cancelBtn) {
      await doExportFn();
      return;
    }
    const issueCount = readiness.openEdges + readiness.nonManifoldEdges;
    msgEl.textContent = `${issueCount} open/non-manifold edges detected — your slicer may require auto-repair.`;
    overlay.hidden = false;

    const cleanup = () => {
      overlay.hidden = true;
      anywayBtn.onclick = null;
      cancelBtn.onclick = null;
    };
    anywayBtn.onclick = () => {
      cleanup();
      doExportFn();
    };
    cancelBtn.onclick = () => {
      cleanup();
      this.app.ui.showToast(`${format.toUpperCase()} export canceled.`);
    };
  }

  async exportSTL() {
    const meshes = this.app.sceneMgr.getVisibleSolidMeshes();
    if (meshes.length === 0) {
      this.app.ui.showToast('No visible solids to export.');
      return;
    }
    await this.confirmExportWithGate('stl', meshes, async () => {
      try {
        const { buildBinarySTL, downloadArrayBuffer } = await import('../geometry/export.js');
        const buf = buildBinarySTL(meshes);
        downloadArrayBuffer(buf, 'sketch3d-model.stl', 'model/stl');
        this.app.ui.showToast(`Exported print-ready watertight .STL (${(buf.byteLength / 1024).toFixed(1)} KB).`);
      } catch (err) {
        this.app.ui.showToast(`STL export failed: ${err.message}`);
      }
    });
  }

  async export3MF() {
    const meshes = this.app.sceneMgr.getVisibleSolidMeshes();
    if (meshes.length === 0) {
      this.app.ui.showToast('No visible solids to export.');
      return;
    }
    await this.confirmExportWithGate('3mf', meshes, async () => {
      try {
        const [{ build3MF }, { downloadArrayBuffer }] = await Promise.all([
          import('../geometry/export3mf.js'),
          import('../geometry/export.js'),
        ]);
        const buf = build3MF(meshes);
        downloadArrayBuffer(buf, 'sketch3d-model.3mf', 'model/3mf');
        this.app.ui.showToast(`Exported print-ready watertight .3MF (${meshes.length} part(s), ${(buf.byteLength / 1024).toFixed(1)} KB).`);
      } catch (err) {
        this.app.ui.showToast(`.3MF export failed: ${err.message}`);
      }
    });
  }

  async exportGLB() {
    const meshes = this.app.sceneMgr.getVisibleSolidMeshes();
    if (meshes.length === 0) {
      this.app.ui.showToast('No visible solids to export.');
      return;
    }
    try {
      const { exportGLB, downloadArrayBuffer } = await import('../geometry/export.js');
      const buf = await exportGLB(meshes);
      downloadArrayBuffer(buf, 'sketch3d-model.glb', 'model/gltf-binary');
      this.app.ui.showToast(`Exported GLB (${(buf.byteLength / 1024).toFixed(1)} KB).`);
    } catch (err) {
      this.app.ui.showToast(`GLB export failed: ${err.message}`);
    }
  }
}
