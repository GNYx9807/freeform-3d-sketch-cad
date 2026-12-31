import { WebSocketServer } from 'ws';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

export const MCP_TOOLS = [
  {
    name: 'get_cad_state',
    description: 'Returns the current 3D sketches (mm points & planes), solids, selection, and ghost sketch state.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_4view_snapshot',
    description: 'Renders a 2x2 PNG image showing Front (+Z), Right (+X), Top (+Y), and Isometric views of the active 3D CAD scene.',
    inputSchema: {
      type: 'object',
      properties: {
        size: { type: 'number', description: 'Output square image size in pixels (default 768).' },
      },
    },
  },
  {
    name: 'apply_clean_design',
    description: 'Applies a parametric 3D design JSON payload (primitives, extrude, tube, loft, booleans, shell, mirror, layFlat) to create clean watertight solids while keeping rough sketches as ghost guides.',
    inputSchema: {
      type: 'object',
      required: ['design'],
      properties: {
        design: { type: 'object', description: 'Design JSON matching src/ai/designSchema.js.' },
      },
    },
  },
  {
    name: 'update_solid',
    description: 'Updates a solid name, position, rotationDeg, scale, or visibility by id.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        position: { type: 'array', items: { type: 'number' } },
        rotationDeg: { type: 'array', items: { type: 'number' } },
        scale: { type: 'array', items: { type: 'number' } },
        visible: { type: 'boolean' },
      },
    },
  },
  {
    name: 'delete_solids',
    description: 'Deletes one or more solids by their ids.',
    inputSchema: {
      type: 'object',
      required: ['ids'],
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'toggle_ghost_sketches',
    description: 'Enables or disables translucent Ghost Sketch guides for rough sketches.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
      },
    },
  },
];

/**
 * Pure JSON-RPC handler for MCP protocol messages. Exported for unit testing.
 */
export function createMcpHandler(bridge) {
  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params = {} } = msg;

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'freeform-3d-sketch-cad-mcp', version: '1.0.0' },
        },
      };
    }

    if (method === 'notifications/initialized') {
      return null;
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      const args = params.arguments || {};
      const exists = MCP_TOOLS.some((t) => t.name === toolName);
      if (!exists) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        };
      }

      try {
        const res = await bridge.call(toolName, args);
        if (toolName === 'get_4view_snapshot' && res?.dataUrl) {
          const base64 = String(res.dataUrl).replace(/^data:image\/png;base64,/, '');
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                { type: 'image', data: base64, mimeType: 'image/png' },
                { type: 'text', text: 'Captured 2x2 4-view CAD snapshot (Front, Right, Top, Isometric).' },
              ],
            },
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err?.message || String(err) }],
          },
        };
      }
    }

    if (id !== undefined) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    }
    return null;
  };
}

function startServer() {
  const port = Number(process.env.MCP_CAD_PORT || 4318);
  const wss = new WebSocketServer({ host: '127.0.0.1', port });

  let activeSocket = null;
  let rpcSeq = 1;
  const pending = new Map();

  wss.on('connection', (ws) => {
    activeSocket = ws;
    process.stderr.write(`[sketch3d-mcp] Browser connected on ws://127.0.0.1:${port}\n`);

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === 'rpc_result' && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'Browser RPC failed'));
      }
    });

    ws.on('close', () => {
      if (activeSocket === ws) activeSocket = null;
      process.stderr.write('[sketch3d-mcp] Browser disconnected\n');
    });
  });

  const bridge = {
    call(method, params) {
      return new Promise((resolve, reject) => {
        if (!activeSocket || activeSocket.readyState !== 1) {
          reject(new Error('No browser tab connected to ws://127.0.0.1:' + port + '. Open Freeform 3D Sketch CAD on localhost first.'));
          return;
        }
        const id = `rpc_${rpcSeq++}`;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timeout waiting for browser response to ${method}`));
        }, 15000);
        pending.set(id, { resolve, reject, timer });
        activeSocket.send(JSON.stringify({ type: 'rpc', id, method, params }));
      });
    },
  };

  const handleMessage = createMcpHandler(bridge);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    const response = await handleMessage(msg);
    if (response) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  });

  process.stderr.write(`[sketch3d-mcp] Listening for browser on ws://127.0.0.1:${port} and MCP stdio\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
