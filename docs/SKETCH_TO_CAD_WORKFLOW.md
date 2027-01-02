# Sketch-to-CAD Engineering Workflow (DSL v2)

This guide defines the standard workflow for turning a user's 2D sketch PNG into a clean, watertight, 3D-printable parametric CAD model that opens directly in **Freeform 3D Sketch CAD** via a `#recipe=` share link.

## 1. Recipe DSL v2 Schema (`version: 2`)

Prefer compact parametric primitives (`50–120` lines) over raw triangle soups so every part remains editable in the web Inspector.

### Supported Part Types (`parts[]`)
- **`extrude`**:
  - Contour: `points2D` or `shape: { kind: "roundedRect" | "rect" | "circle" | "oval", cx, cy, width, height, radius, rx, ry, cornerRadius, segments }`
  - Optional `holes[]`: array of 2D contours/shapes cut cleanly **before** any `bend` modifier
  - `plane`: `"XY" | "XZ" | "YZ"`, `depthOffset` (mm), `height` (mm), `bevel` (mm, 3-segment smooth rounded edge)
  - Optional `bend: { axis: "y" | "x", angleDeg }` (`-60°..+60°`)
- **`ribbon`**:
  - `points3D`: `[[x, y, z], ...]`
  - `profile`: `"pill"` (ergonomic default) | `"beveled"` | `"round"` | `"flat"`
  - `width`, `thickness`, 3-point taper (`startScale`, `midScale`, `endScale` in `0.3..2.0`), `embedStart`, `embedEnd`, `planeNormal`
  - Preserves `meta.ribbonParams` so users can live-edit taper/profile in the Inspector
- **`loft`**: `sections[]` (2+ closed 2D shapes/contours with `plane` and `depthOffset`), `samples`
- **`primitive`**: `shape: "box" | "roundedBox" | "cylinder" | "sphere" | "cone"` + dimensions

### Per-Part & Global Modifiers
- `transform: { position: [x,y,z], rotationDeg: [rx,ry,rz], scale: [sx,sy,sz] }`
- `hollow: { wallMm, openFace }`
- `mirrorX: true` (creates a linked `mirrorPairId` partner; add `mirrorMerge: true` to fuse via Coplanar-Safe Union)
- `layFlat: true` (drops `min.y` onto `Y = 0`)
- `operations[]`: sequential `union`, `subtract`, `intersect` referencing part/operation IDs, with optional `clearanceMm` (3D-print tolerance expansion on `subtract` tools)

See [examples/ergonomic-glasses.recipe.json](../examples/ergonomic-glasses.recipe.json) for a complete eyewear frame example.

---

## 2. Mandatory Visual Self-Verification Loop

1. **Analyze the User's Sketch PNG:**
   - Extract overall proportions, symmetry, cutouts, and any handwritten millimeter dimensions.
   - If only a single orthographic view is provided, state sensible ergonomic depth/wrap assumptions (e.g., `4.5 mm` frame thickness, `14°` facial wrap, `130 mm` temple length).
2. **Author a Clean DSL v2 Recipe (`<model>.recipe.json`):**
   - Use `extrude + holes + bend`, sculpted `pill` tapered `ribbon`, `mirrorX`, and `operations` (with `clearanceMm: 0.2–0.3` for mating fits).
3. **Run the Headless Visual Self-Check CLI:**
   ```bash
   npm run cad:check -- --recipe <model>.recipe.json --sketch <user-sketch.png> --view front --out /tmp/cad-check --export-f3d /tmp/cad-check/model.f3d.json --export-stl /tmp/cad-check/model.stl
   ```
4. **Inspect All Generated Outputs:**
   - Open `4view.png` (Front / Right / Top / 3D Isometric + `W × H × D mm` readout).
   - Open `overlay.png` (semi-transparent orthographic render aligned over `<user-sketch.png>`).
   - Check `report.json` (`allWatertight === true`, `openEdges === 0`, `nonManifoldEdges === 0`, dimensions, PLA weight).
   - If proportions deviate or any part fails watertightness, revise the recipe and re-run (up to 3 iterations).
5. **Deliver to the User:**
   - Share the generated `#recipe=` live URL (opens directly on tablet/desktop in editable form), plus the `.f3d.json` and `.stl` files.
