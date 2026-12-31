/**
 * Optional localhost-only WebSocket bridge client for the local MCP server.
 * On remote hosts (e.g. GitHub Pages) or when the local MCP server is stopped,
 * this client stays silently offline with ZERO network errors or console noise.
 */
export class McpBridgeClient {
  constructor(app, options = {}) {
    this.app = app;
    this.port = options.port || 4318;
    this.ws = null;
    this.connected = false;
    this.reconnectTimer = null;
    this.disposed = false;
    this.statusEl = document.getElementById('mcp-status-badge');

    if (this.statusEl) {
      this.statusEl.style.cursor = this.isLocalhost() ? 'pointer' : 'default';
      this.statusEl.addEventListener('click', () => {
        if (!this.isLocalhost()) return;
        if (this.connected) {
          this.disconnect();
        } else {
          this.connect();
        }
      });
    }

    const params = new URLSearchParams(window.location.search);
    const shouldAutoConnect = this.isLocalhost() && params.get('mcp') === '1';
    if (shouldAutoConnect) {
      this.connect();
    } else {
      this.setStatus(false);
    }
  }

  disconnect() {
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setStatus(false);
  }

  isLocalhost() {
    const h = window.location.hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }

  setStatus(online) {
    this.connected = online;
    if (!this.statusEl) return;
    this.statusEl.textContent = online ? 'MCP: Connected' : 'MCP: Offline';
    this.statusEl.className = `mcp-badge ${online ? 'mcp-online' : 'mcp-offline'}`;
  }

  connect() {
    if (this.disposed || !this.isLocalhost()) return;
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.setStatus(true);
        ws.send(JSON.stringify({ type: 'hello', client: 'freeform-3d-sketch-cad' }));
      });

      ws.addEventListener('message', async (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (msg.type === 'rpc' && msg.id && msg.method) {
          await this.handleRpc(msg);
        }
      });

      ws.addEventListener('error', () => {
        // Silent offline fallback when local MCP server is not running
      });

      ws.addEventListener('close', () => {
        const wasConnected = this.connected;
        this.ws = null;
        this.setStatus(false);
        if (!this.disposed && wasConnected) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => this.connect(), 5000);
        }
      });
    } catch {
      this.setStatus(false);
    }
  }

  async handleRpc({ id, method, params = {} }) {
    try {
      let result;
      switch (method) {
        case 'get_cad_state':
          result = this.app.getSerializedCadState();
          break;
        case 'get_4view_snapshot': {
          const dataUrl = this.app.sceneMgr.capture4ViewSnapshot(params.size || 768);
          result = { mimeType: 'image/png', dataUrl };
          break;
        }
        case 'apply_clean_design':
          result = this.app.applyCleanDesignPayload(params.design || params);
          break;
        case 'update_solid':
          result = this.app.updateSolidById(params.id, params);
          break;
        case 'delete_solids':
          result = this.app.deleteSolidsById(params.ids || []);
          break;
        case 'toggle_ghost_sketches':
          result = this.app.toggleGhostSketches(params.enabled);
          break;
        default:
          throw new Error(`Unknown RPC method: ${method}`);
      }
      this.send({ type: 'rpc_result', id, ok: true, result });
    } catch (err) {
      this.send({ type: 'rpc_result', id, ok: false, error: err?.message || String(err) });
    }
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
