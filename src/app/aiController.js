/**
 * Lazy-loaded AI Cleanup & optional localhost-only MCP Bridge controller.
 * Keeps AI reconstruction and WebSocket bridge code out of the initial boot bundle.
 */
export class AIController {
  constructor(app) {
    this.app = app;
    this.mcpClient = null;
  }

  async initMcpIfLocalhost() {
    if (typeof window === 'undefined') return;
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (!isLocal) return;
    try {
      const { McpBridgeClient } = await import('../bridge/mcpClient.js');
      this.mcpClient = new McpBridgeClient(this.app);
      this.app.mcpClient = this.mcpClient;
    } catch {
      // Silently stay offline
    }
  }

  getSerializedCadState() {
    const { state } = this.app;
    const snap = state.exportProjectJSON();
    return {
      ghostSketches: Boolean(state.ghostSketches),
      selectedIds: [...state.selectedIds],
      sketches: snap.sketches,
      solids: snap.solids.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        visible: s.visible,
        position: s.position,
        rotation: s.rotation,
        scale: s.scale,
      })),
    };
  }

  async copyAIContextPrompt() {
    const { buildAIContextPrompt } = await import('../ai/designSchema.js');
    const prompt = buildAIContextPrompt(this.app.state.exportProjectJSON());
    try {
      await navigator.clipboard.writeText(prompt);
      this.app.ui.showToast('Copied 3D context prompt to clipboard.');
    } catch {
      const ta = document.getElementById('ai-json-input');
      if (ta) {
        ta.value = prompt;
        ta.select();
      }
      this.app.ui.showToast('Clipboard blocked — prompt placed in text box.');
    }
    return prompt;
  }

  async applyCleanDesignPayload(payload) {
    const { reconstructDesign } = await import('../ai/reconstructor.js');
    const res = reconstructDesign(payload);
    const { state } = this.app;
    if (res.mode === 'replace') {
      this.app.cancelTransientSessions?.(false);
      for (const s of state.solids.values()) s.geometry.dispose();
      state.solids.clear();
    }
    const createdIds = [];
    for (const s of res.solids) {
      const rec = this.app.createSolidRecord(s.name, s.kind, s.geometry, s.meta);
      state.solids.set(rec.id, rec);
      createdIds.push(rec.id);
    }
    if (res.ghostSketches && state.sketches.size > 0) {
      state.ghostSketches = true;
    }
    state.selectedIds = createdIds;
    state.pushHistory();
    this.app.refreshUI();
    this.app.ui.showToast(`Applied AI design: ${createdIds.length} clean solid(s).`);
    return { createdIds, ghostSketches: state.ghostSketches };
  }

  toggleGhostSketches(force) {
    const { state } = this.app;
    state.ghostSketches = typeof force === 'boolean' ? force : !state.ghostSketches;
    this.app.refreshUI();
    this.app.ui.showToast(state.ghostSketches ? 'Ghost Sketches ON' : 'Ghost Sketches OFF');
    return { ghostSketches: state.ghostSketches };
  }

  updateSolidById(id, patch = {}) {
    const { state } = this.app;
    const solid = state.solids.get(id);
    if (!solid) throw new Error(`Solid not found: ${id}`);
    if (typeof patch.name === 'string') solid.name = patch.name;
    if (typeof patch.visible === 'boolean') solid.visible = patch.visible;
    if (Array.isArray(patch.position) && patch.position.length === 3) {
      solid.position.set(patch.position[0], patch.position[1], patch.position[2]);
    }
    if (Array.isArray(patch.rotationDeg) && patch.rotationDeg.length === 3) {
      solid.rotation.set(
        (patch.rotationDeg[0] * Math.PI) / 180,
        (patch.rotationDeg[1] * Math.PI) / 180,
        (patch.rotationDeg[2] * Math.PI) / 180
      );
    }
    if (Array.isArray(patch.scale) && patch.scale.length === 3) {
      solid.scale.set(patch.scale[0], patch.scale[1], patch.scale[2]);
    }
    state.pushHistory();
    this.app.refreshUI();
    return { id: solid.id, name: solid.name, visible: solid.visible };
  }

  deleteSolidsById(ids = []) {
    const { state } = this.app;
    const deleted = [];
    for (const id of ids) {
      const solid = state.solids.get(id);
      if (solid) {
        solid.geometry.dispose();
        state.solids.delete(id);
        deleted.push(id);
      }
    }
    state.selectedIds = state.selectedIds.filter((id) => !deleted.includes(id));
    if (deleted.length > 0) {
      state.pushHistory();
      this.app.refreshUI();
    }
    return { deleted };
  }
}
