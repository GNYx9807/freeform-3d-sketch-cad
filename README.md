# Freeform 3D Sketch CAD

A **zero-API, zero-server** browser-based 3D CAD studio that turns rough freeform 3D sketches directly into clean, watertight, millimeter-scale solids ready for 3D printing. Built with **Vite**, **Vanilla ES Modules**, **Three.js**, and **`three-bvh-csg`**. Installable as an offline **PWA** on tablets and desktop browsers (`base: './'` static build).

## Key Features

### Tablet-First Input & Smart Workplanes
- **Stylus vs Touch Separation:** On tablets, `pointerType === 'pen'` draws immediately without changing modes, while `touch` orbits (1 finger) and zooms/pans (2 fingers). Toggle **`Finger`** for touch-only drawing.
- **Desktop Controls:** Left-drag draws in Sketch mode; right-drag (or `Space` + drag) orbits; scroll wheel zooms.
- **3 Smart Workplanes:**
  - **Fixed `XZ` Default & Hysteresis Auto-Plane:** Starts locked on the floor (`XZ`) so orbiting never surprises you; enable **Auto-Plane** in `⋯ Menu` for `±12°` hysteresis switching.
  - **Look At Plane (`V`):** Smoothly aligns the camera 90° perpendicular to the active workplane for crisp 2D-like sketching.
  - **3D Hover Reticle & Height Drop Line:** Shows a live target ring plus a dashed vertical projection line to `Y = 0` with `Y: XX.X mm` readout.
  - **3D Endpoint/Midpoint Snap (`Shift+S`) & Auto-Chain:** Screen-space snapping aligns the workplane depth automatically to the snapped 3D point and chains connected edges into coplanar loops or true 3D polylines.
  - **Draw-on-Surface:** Starting a stroke on an existing solid face locks onto its plane and world normal.
  - **Depth Offset:** Slide the active workplane along its normal in millimeters (`−10 mm` / `+10 mm` steps + slider).
- **3-State Contextual UI:** Starts with a slim 4-tool bar (`Draw / Select / Measure / Undo-Redo`) and hidden Inspector so ~90% of the screen stays open; selecting a sketch pops up a floating bottom action bar (`Extrude / Tube / Loft / Clean-Raw / Delete`), and selecting a solid opens the contextual Properties drawer (bottom sheet on tablets). Secondary tools live neatly inside **`File ▾`** and **`⋯ Menu`**.

### Instant Auto-Clean Sketch Engine
When you lift the pen or mouse (`pointerup`), rough strokes are classified and cleaned mathematically:
- **Line:** Straightens open strokes and snaps angles to `0° / 45° / 90°`.
- **Circle:** Algebraic Kåsa least-squares circle fit with exact center and radius.
- **Rectangle / Rounded Box:** Oriented Bounding Box (OBB) alignment with editable corner radius.
- **Freeform Curve:** Chaikin corner-cutting smoothing + uniform resampling.
- Every sketch stays selectable in the scene with **`Clean ↔ Raw`** toggle, **`Snap Strength`** slider, and editable mm dimensions.

### Watertight 3D Modeling & Print Ergonomics
All generated solids maintain millimeter scale and outward-facing watertight topology (`openEdges === 0`, `nonManifoldEdges === 0`):
- **Push / Pull (`E`):** Drag the 3D arrow handle on a closed sketch to extrude (with optional bevel) or cut directly into an existing solid (`New` / `Union` / `Cut`).
- **Tube / Sweep (`T`):** Converts open or closed 3D curves into watertight circular or square tubes with Bishop frames.
- **Loft (`L`):** Resamples and aligns 2+ closed sketches into a smooth capped watertight body.
- **Mirror (`X / Y / Z`):** Live mirror planes with optional Boolean merge.
- **Linear & Circular Array:** Repeat any solid along `X / Y / Z` or radially around an axis (`360°` or partial arc) as separate solids or merged into one watertight body.
- **Metric Fasteners (`M2–M5`):** Built-in watertight cutters for **Through Hole**, **Counterbore**, **Countersink**, and **Hex Nut Trap** with **Tight (`+0.15 mm`)**, **Normal (`+0.25 mm`)**, and **Loose (`+0.35 mm`)** 3D-print clearances, surface-normal placement, and one-click Boolean subtract.
- **Shell / Hollow:** Hollows any selected solid with configurable wall thickness (`mm`) and open face (`Top`, `Bottom`, `Front`, `Back`, `Left`, `Right`, or closed `None`).
- **Lay Flat (`F`) & Drop to Bed:** Click any face to rotate it flat onto `Y = 0`; multi-select solids to align centers on `X / Y / Z`.
- **Precision Dimensions:** Live cursor mm readout while sketching, clickable sketch badges to type exact mm (anchored start/edge), **Anchored `W × H × D`** (`Center / Min / Max` + `Aspect Lock`), and **`Scale-to-Measure`** directly from the Measure Tool (`M`).
- **STL / OBJ Import & Remix:** Drag & drop or click **`Import`** to load `.stl` / `.obj` meshes, auto-welded, outward-normal checked, dropped to `Y = 0`, with unit scale warnings (`×10`, `×25.4`, `×0.1`) for instant CSG remixing.
- **Shading & Print Analysis:** `CAD Shaded`, `Matte Clay`, `Wireframe`, and **`Overhang Check`** (>45° downward surfaces highlighted in red), plus real-time bounding box, triangle count, volume (`cm³`), PLA weight (`1.24 g/cm³`), and Watertight status.
- **Export & Save:** Binary **`.STL`**, multi-part **`.3MF`** (zero-dependency ZIP/XML, Z-up, Bambu Studio / PrusaSlicer compatible), **`.GLB`**, and **`.json`** project save/load with 30-step Undo/Redo.
- **IndexedDB Autosave & Session Recovery:** Silently saves your workspace (`~800 ms` debounce + immediate flush on tab hide / `pagehide`), automatically restores the last session on reload (`"Son oturum kurtarıldı"` banner with one-click reset), and provides **`File ▾ → New Scene`**.
- **Tablet Floating Numpad:** Compact glassmorphism numeric keypad (`inputmode="none"`) for all mm inputs on touch/pen devices so the OS keyboard never covers the 3D viewport.
- **v2.4 Instant 3D Sketching, Multi-Angle Slice & Reference Photo Trace:**
  - **Pen Modes (`Katı | Şerit | Tel`):** Default **`Katı`** mode turns closed organic strokes immediately into watertight 3D solids (`6 mm`); **`Şerit`** sweeps open or closed paths into watertight 3D strips/frames (`4 × 4 mm`); **`Tel`** preserves classic wire sketches.
  - **Magnetic Surface & Edge Anchor:** Starting near any solid face, triangle edge, curve segment, or endpoint snaps the stroke and aligns Auto-Plane depth to that exact 3D point.
  - **Direct Push/Pull Gizmo + Numpad Badge:** Drag the 3D arrow to adjust thickness (push negative to CSG subtract), or tap the floating mm badge to type exact dimensions with `#floating-numpad`.
  - **Live `Ayna` (Mirror X) Toggle:** One-tap symmetry preview and mirrored solid generation directly from the top bar.
  - **Multi-Angle Knife Slice (`Kes`, `K`):** Draw a straight or curved cut line from any camera view to split a solid into two watertight halves with drop-side preview (`Üstü/Sağı At`, `Altı/Solu At`, `İkisini de Tut`).
  - **Reference Image Trace (`Fotoğraf Ekle`):** Place a translucent photo (downscaled to `<= 1600 px` for tablet VRAM safety) on the active workplane and calibrate it 1:1 in millimeters using 2-point scaling + `#floating-numpad`.

### Starter Templates
- **Blank Canvas**
- **Loft Vase Profiles** — 3 stacked circular profiles lofted into a watertight vase
- **Bracket with Cutout** — Rounded plate with a Boolean-subtracted through-hole and top boss sketch
- **3D Tube Handle** — Arched curve swept into an 11 mm watertight handle

## Optional AI Cleanup Bridge (No API Keys Required)

The app runs 100% standalone without any AI service. When you want AI-assisted cleanup from rough sketches:
1. **Serverless JSON (works everywhere, including static hosting):**
   - Click **`AI`** in the top bar → **`Copy 3D Context Prompt`**.
   - Paste the prompt into any AI chat, then paste the returned JSON back and click **`Paste & Apply AI JSON`**.
   - Rough sketches remain visible as translucent **Ghost Sketches** for comparison.
2. **Optional Local MCP Bridge (4-view PNG snapshot + live editing):**
   - See [mcp/README.md](./mcp/README.md) for `npm run mcp` and `mcpServers` configuration.
   - Connect on `localhost` via `?mcp=1` or clicking the **`MCP: Offline`** badge. Remote/static deployments stay silently offline with zero console errors.

## Quickstart

```bash
npm install
npm run dev      # Start local dev server
npm test         # Run unit tests (autoClean, watertightness, CSG, Shell, Lay Flat, .3MF, AI/MCP)
npm run build    # Build static bundle into dist/ (base: './')
npm run preview  # Preview production bundle locally
npm run mcp      # Optional local MCP bridge (ws://127.0.0.1:4318)
```
