/**
 * Lazy-loaded AI Cleanup & optional localhost-only MCP Bridge controller.
 * Keeps AI reconstruction and WebSocket bridge code out of the initial boot bundle.
 */
export class AIController {
  constructor(app) {
    this.app = app;
    this.mcpClient = null;
    this.lastAppliedRecipe = null;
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

  async applyCleanDesignPayload(payload, options = {}) {
    const { reconstructDesign } = await import('../ai/reconstructor.js');
    const res = reconstructDesign(payload);
    const { state } = this.app;
    if (res.mode === 'replace' || options.forceReplace) {
      this.app.cancelTransientSessions?.(false);
      for (const s of state.solids.values()) s.geometry.dispose();
      state.solids.clear();
      if (options.forceReplace) {
        state.sketches.clear();
      }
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
    this.lastAppliedRecipe = payload;
    state.selectedIds = createdIds.length === 1 ? createdIds : [];
    state.pushHistory();
    this.app.refreshUI();
    if (options.fitView) {
      this.app.sceneMgr.zoomToFit(createdIds, 0);
    }
    const partLabel = createdIds.length === 1 ? '1 part' : `${createdIds.length} parts`;
    this.app.ui.showToast(
      options.fromShareLink
        ? `Loaded parametric recipe (${partLabel})`
        : `Applied AI design: ${createdIds.length} clean solid(s).`
    );
    return { createdIds, ghostSketches: state.ghostSketches, recipeName: res.recipeName || null };
  }

  async loadRecipeFromUrlHash(hashStr = typeof window !== 'undefined' ? window.location.hash : '') {
    if (!hashStr || !hashStr.includes('recipe=')) return null;
    try {
      const { decodeRecipeFromHash } = await import('../ai/recipeCodec.js');
      const recipe = await decodeRecipeFromHash(hashStr);
      const result = await this.applyCleanDesignPayload(recipe, {
        forceReplace: true,
        fitView: true,
        fromShareLink: true,
      });
      if (typeof window !== 'undefined' && window.history?.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      return { ok: true, ...result };
    } catch (err) {
      this.app.ui.showToast(`Invalid recipe link: ${err?.message || 'Could not decode recipe.'}`, 5000);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  async copyRecipeShareLink(rawText = '') {
    let recipe = this.lastAppliedRecipe;
    const trimmed = String(rawText || '').trim();
    if (trimmed) {
      try {
        const cleaned = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
        recipe = JSON.parse(cleaned);
      } catch {
        this.app.ui.showToast('Paste a valid recipe JSON first to copy a share link.');
        return null;
      }
    }
    if (!recipe) {
      this.app.ui.showToast('Apply or paste a parametric recipe first.');
      return null;
    }

    const { encodeRecipeToShareUrl } = await import('../ai/recipeCodec.js');
    const baseUrl = typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : undefined;
    const encoded = await encodeRecipeToShareUrl(recipe, baseUrl);

    if (encoded.tooLongForUrl) {
      const { downloadArrayBuffer } = await import('../geometry/export.js');
      const buf = new TextEncoder().encode(JSON.stringify(recipe, null, 2)).buffer;
      downloadArrayBuffer(buf, 'parametric-model.recipe.json', 'application/json');
      this.app.ui.showToast('Recipe too long for URL — downloaded .recipe.json');
      return encoded;
    }

    try {
      await navigator.clipboard.writeText(encoded.url);
      this.app.ui.showToast('Copied #recipe= share link to clipboard.');
    } catch {
      const ta = document.getElementById('ai-json-input');
      if (ta) {
        ta.value = encoded.url;
        ta.select();
      }
      this.app.ui.showToast('Clipboard blocked — share link placed in text box.');
    }
    return encoded;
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
