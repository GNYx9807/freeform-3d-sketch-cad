# Optional Local MCP Bridge (`Freeform 3D Sketch CAD`)

The web app runs **100% standalone in the browser** with zero API keys and zero servers (including on GitHub Pages).
When running locally (`localhost` / `127.0.0.1`), you can optionally start this local MCP bridge so an AI coding assistant can inspect your 3D workspace, capture a **4-view PNG snapshot**, and rebuild rough sketches into clean watertight parametric solids.

## Start the Bridge

```bash
npm run mcp
```

By default it listens on `ws://127.0.0.1:4318`. Override with `MCP_CAD_PORT`:

```bash
MCP_CAD_PORT=4318 npm run mcp
```

When you open the CAD app on `http://localhost:5173/?mcp=1` (or click the **`MCP: Offline`** badge in the top bar on localhost), it connects to the local bridge and switches to **`MCP: Connected`**. When the server is stopped or not requested, the app stays completely silent in **`MCP: Offline`** mode with zero console errors.

## `mcpServers` Config Example

```json
{
  "mcpServers": {
    "sketch3d-cad": {
      "command": "node",
      "args": ["/Users/guney/Projeler/CAD/freeform-3d-sketch-cad/mcp/server.js"],
      "env": {
        "MCP_CAD_PORT": "4318"
      }
    }
  }
}
```

## Available Tools
- `get_cad_state` — Inspect sketches (planes, mm points), solids, selection, and Ghost Sketch state.
- `get_4view_snapshot` — Capture a 2×2 PNG grid (`Front +Z`, `Right +X`, `Top +Y`, `Isometric`).
- `apply_clean_design` — Construct watertight solids (`box`, `roundedBox`, `cylinder`, `sphere`, `cone`, `extrude`, `tube`, `loft`, `shell`, `boolean`, `mirror`, `layFlat`).
- `update_solid` — Rename, move, rotate, scale, or hide/show a solid by id.
- `delete_solids` — Remove solids by id.
- `toggle_ghost_sketches` — Show/hide rough sketches as translucent ghost guides.
