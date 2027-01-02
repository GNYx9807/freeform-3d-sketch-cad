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
- **IndexedDB Autosave & Session Recovery:** Silently saves your workspace (`~800 ms` debounce + immediate flush on tab hide / `pagehide` + `navigator.storage.persist()`), automatically restores the last session on reload (`"Previous session restored"` banner with one-click reset), and supports portable **`Save / Open Project (.f3d.json)`**.
- **Tablet Floating Numpad:** Compact glassmorphism numeric keypad (`inputmode="none"`) for all mm inputs on touch/pen devices so the OS keyboard never covers the 3D viewport.
- **v2.6.1 Full-Operation Linked Mirror Sync, ViewCube 90° Arrows & Drag-Orbit, and 3-Tier WebGL Diagnostics:**
  - **ViewCube 90° Adjacent Face Arrows (`▲ ▼ ◀ ▶`) & Drag-Orbit:** Step straight to adjacent flat faces without tapping `3D` first, and drag directly on the ViewCube to orbit smoothly in 3D (zero extra WebGL context).
  - **Full-Operation Linked Mirror Sync (`mirrorPairId`):** With `Mirror X` enabled, linked pairs stay symmetrically synced across Move, Rotate, Scale, Push/Pull, Ribbon Thickness, Hollow, Boolean Cut, Knife Slice, Fastener Subtract, Copy, and Delete in single Undo steps (turn `Mirror X` off to edit independently).
- **v2.6.2 Audit Hardening, Spatial-Hash Manifold Engine, Render/VRAM Optimization & Stress/Fuzz Suite:**
  - Eliminated RAF fork storms, Push/Pull & Measure render stalls, and tablet VRAM leaks across `SceneManager`, `MeasureTool`, `ViewCube`, and `LiveDimensionOverlay`.
  - Upgraded `manifold.js` with directed half-edge orientation + non-zero volume watertight validation, `Number.isFinite` geometry guards, O(N) 3D spatial-hash T-junction/micro-gap cleanup, and safe concave bevel / lateral Loft / vertical hairpin Ribbon handling.
  - Added deferred collapsed-drawer DOM updates, version + reference WeakMap cache invalidation, clean `.GLB` export (excluding helper `LineSegments`), content-hashed offline PWA Service Worker precaching, and a 50-step stress/fuzz test suite (`tests/stress.test.js`).
- **v2.6.3 Universal Tablet GPU Guard, Auto Safe GPU Mode, 60 FPS Render Pacing & Smart Context Recovery:**
  - Preventive tablet GPU caps (DPR `<= 1.5`, shadow map cap) and automatic **Safe GPU Mode** (`antialias: false`, `pixelRatio: 1`, shadowless PBR light balance, `DynamicDrawUsage` stroke buffers) triggered automatically on prior `webglcontextlost`, low-memory tablets (`<= 4 GB`), or sensitive mobile GPU drivers (`Maleoon`, `PowerVR`, `SwiftShader`, `Mali-G3x/5x/6x`), plus a 1-tap `Safe GPU` toggle in `⋯ Menu`.
  - 60 FPS WebGL render pacing (`minFrameIntervalMs = 16`) on 120/144 Hz tablets while preserving full-rate stylus input sampling and single-RAF scheduling.
  - 2.5 s automatic `webglcontextlost` → `webglcontextrestored` recovery window before showing the fatal screen, plus explicit Chromium `"was blocked"` Recent Apps recovery guidance.
- **v2.7.0 Bulletproof Coplanar Union, Sculpted Tapered Ribbon & Ergonomic Frame Bend:**
  - **Coplanar-Safe Union & Auto-Embed:** Deterministic 3-pass micro-perturbation CSG retry for identical-thickness touching parts, overlap-first multi-body `unionMultipleGeometries()` with clean disjoint-shell support, and automatic `1.5 mm` endpoint auto-embed when snapping Ribbons to existing solids.
  - **Sculpted Tapered Ribbon:** Ergonomic cross-sections (`Pill`, `Beveled`, `Round`, `Flat`), 3-point smoothstep taper (`Start / Mid / End` `0.3–2.0×`), Catmull-Rom curve smoothing, rounded watertight end caps, and live Inspector editing with Linked Mirror X sync.
  - **Cylindrical Curve / Bend Modifier & Multi-Segment Rounded Extrude:** Manifold-preserving midpoint edge subdivision + cylindrical wrap (`Y` / `X` axis, `−60°..+60°`) in Inspector (`0° / 10° / 18°` presets), plus 3-segment smooth rounded bevels in `extrude.js`.
- **v2.8.0 Sketch-to-CAD Parametric DSL v2, Headless Visual Overlay Verification CLI & Instant `#recipe=` Share Loader:**
  - **Parametric Recipe DSL v2 (`version: 2`):** Compact JSON schema (`extrude` with `holes` + 3-segment `bevel` + `bend`, sculpted `ribbon` with editable `ribbonParams`, `loft`, `primitive`, `mirrorX`, `hollow`, and `operations` with `clearanceMm` 3D-print tolerance).
  - **Headless Visual Self-Verification CLI (`npm run cad:check`):** Renders `4view.png` (2×2 with mm dimensions), `overlay.png` (3D model aligned over a user's sketch PNG), `report.json` (watertight & PLA weight report + `#recipe=` link), plus optional `.f3d.json` and `.stl` exports.
  - **Instant `#recipe=` URL Share Loader & Copy Recipe Link:** Deflate-raw + base64url URL codec (`CompressionStream` / `DecompressionStream`) automatically loads shared parametric models on boot and supports `.recipe.json` import. See [docs/SKETCH_TO_CAD_WORKFLOW.md](docs/SKETCH_TO_CAD_WORKFLOW.md).
  - **3-Tier WebGL Recovery & Real Diagnostics:** Escalates through Standard → Lightweight (fresh `<canvas>`) → Ultra-Lightweight (`250 ms` delay, `pixelRatio: 1`, shadows off) and surfaces real `webglcontextcreationerror` `statusMessage` details on the recovery screen.
- **v2.6.0 Tablet Performance, Memory, Modular Architecture & Tablet UX Flow:**
  - **Versioned WeakMap Metrics Cache:** Caches per-geometry manifold topology & local bounding boxes keyed by `position.version` / `index.version`, eliminating redundant `geometry.clone()` + `analyzeManifold()` calls on every UI refresh.
  - **Copy-on-Write Structural-Sharing Undo/Redo:** Shares immutable `Float32Array` geometry buffers across history steps (allocating fresh copies on restore) for dramatically lower tablet RAM usage and instant Undo/Redo.
  - **Binary IndexedDB & Dirty-Flag Autosave:** Stores `Float32Array` buffers natively via Structured Clone only when the scene is dirty, with guaranteed immediate `flush()` on `visibilitychange` / `pagehide`.
  - **Code-Splitting & Offline Precache:** Lazy-loads Export (`.3MF`/`.GLB`/`.STL`), Import (`.STL`/`.OBJ`), AI/MCP, and Knife Slice chunks on demand while `vite.config.js` automatically injects all hashed chunks into `sw.js` for 100% offline PWA reliability.
  - **Tablet Solid Action Bar & Multi-Select:** Selecting solids reveals a floating bottom bar (`Move | Rotate | Scale | Hollow | Copy | Properties | Delete`, or `Union | Cut | Align X/Z | Bed` for 2+ solids) with a one-tap `Multi` toggle (no Shift key needed) while keeping the 3D viewport spacious until `Properties` is opened.
  - **One-Tap `Fit` (Zoom-to-Fit) & Outliner `Merge Visible` + Inline `Rename`:** Frame selected or all objects smoothly from the ViewCube `Fit` button, merge all visible solids into one watertight print body in one tap, and rename objects inline in the Outliner.
- **v2.5.6 Mid-Stroke Snap Suppression, Strict Stylus Palm Lock, Digitizer Spike Guard & Angle Hysteresis:**
  - **Mid-Stroke Snap Suppression:** `Freehand` strokes snap cleanly on `pointerdown` and `pointerup` without magnetic side-pulling during `pointermove` (`Rect / Circle / Line` keep full snap active).
  - **Strict `pointerId` & Stylus Palm Isolation:** Locks `activeDrawPointerId` and ignores stray touch/palm or mismatched pointer events throughout the stroke.
  - **1-Frame Digitizer Spike Guard:** Drops single-frame `> 45 px / < 30 ms` stylus sensor glitches before One-Euro stabilization while tracking genuine fast motion smoothly.
  - **Angle-Lock Hysteresis:** `Line` and Hold-to-Snap lines lock onto `0° / 45° / 90°` at `±6°` and stay locked until `±9°` to eliminate boundary jitter.
- **v2.5.5 Camera-Nearest Snap Priority, Smart Side-View Depth Alignment & Safe WebGL Reload:**
  - **Camera-Nearest Snap Priority:** Side views (`RIGHT` / `LEFT`) always prioritize front-facing edges/corners over overlapping back-side geometry and reject occluded targets behind hit surfaces.
  - **Smart Side-View Depth Alignment:** Snapping to an edge `> 5 mm` away from a flat ViewCube plane shifts only the plane depth offset to match that edge (e.g. attaching glasses temples cleanly at `x = ±55 mm`), while preserving Same-Plane Depth Lock for same-plane bridges (`<= 5 mm`).
  - **Safe WebGL Reload:** Removes artificial `forceContextLoss()` on page unload and retries lightweight WebGL fallback on a freshly replaced `<canvas>`.
- **v2.5.4 Forgiving Hold-to-Snap Circles, Same-Plane Depth Lock & Hollow Ribbon Primitives:**
  - **Forgiving Tablet Hold-to-Snap:** `10 px` stylus tremor tolerance (`380 ms`) and forgiving circle recognition (up to `35%` open gap & `1.45` aspect ratio) across `Solid`, `Ribbon`, and `Cut` modes.
  - **Same-Plane Depth Lock & Centered Ribbons:** Flat ViewCube / locked planes hold their exact depth when snapping to existing solids (projecting snapped points onto the active plane) and seat open ribbon bridges `1 mm` into target bodies for gap-free 3D prints.
  - **Hollow Ribbon Primitives:** `Circle` and `Rect` in `Ribbon` mode generate watertight hollow 3D rings and frames.
- **v2.5.3 Stabilizer, Hold-to-Snap (QuickShape), Tool-Respecting Stylus & Long-Press Menu:**
  - **Live One-Euro Stroke Stabilizer:** Adaptive tremor filtering during `Freehand` sketching that preserves exact start/end snap points.
  - **Hold-to-Snap (QuickShape):** Pause `~400 ms` at the end of a `Freehand` stroke to snap into a crisp `Line`, `Circle`, `Rectangle` (90° corners), or `Polygon` (keep dragging to fine-tune size). Normal quick lifts stay organic.
  - **Smart `0° / 45° / 90°` & Perpendicular Angle Lock:** Automatic axis lock (`±7°`) with live axis guide line and angle readout in `Line` mode.
  - **Tool-Respecting Stylus & Long-Press Quick Menu:** Stylus (`pen`) strictly follows the active tool (`Select`, `Measure`, `Slice`, `Draw`), and holding `~450 ms` on any 3D solid opens a quick menu (`Resize`, `Sketch`, `Hollow`, `Copy`, `Delete`) without interfering with `Hold-to-Snap`.
- **v2.5.0 Feature-Edge Magnetic Snap, Interactive ViewCube, 2D Shape Tools, Instant `Cut` & WebGL Resilience:**
  - **Interactive CSS 3D ViewCube + `3D` Home:** Zero-WebGL-context orientation cube (`FRONT / BACK / RIGHT / LEFT / TOP / BOTTOM`) synced with the camera; click any face for a flat 90° view + matching workplane lock, or click `3D` / orbit freely at any time.
  - **Effortless 2D Sketch Tools (`Freehand | Rect | Circle | Line`) & Face Sketch:** Drag exact `Rect` (`W × H mm`) or `Circle` (`Ø mm`), tap point-to-point `Line` polygons with 5 mm grid snap, or double-tap any solid face (`Sketch on Face`) to lock onto it flat at 90°.
  - **WebGL Startup Resilience:** Layered `WebGLRenderer` fallback (`antialias: false` lightweight retry), `pagehide`/`beforeunload` GPU context release, and clear recovery guidance if the browser is out of WebGL contexts.
  - **True Feature-Edge Magnetic Snap:** Filters out flat-face triangulation diagonals (`> 15°` dihedral threshold), caches outer feature edges/corners/midpoints per geometry, applies sticky hysteresis (`19 px` touch / `14 px` mouse) with `Corner > Midpoint > Edge > Surface` priority, and renders crisp outer outlines on every solid.
  - **Instant `Cut` Pen Mode (`Solid | Ribbon | Cut`):** Draw a closed loop directly on any solid to carve a watertight through-hole immediately, with live depth editing via the Push/Pull arrow or `#floating-numpad`.
  - **Live `Add | Cut | Separate` Toggle:** Drawing a `Solid` on an existing solid reveals `#boolean-mode-bar` so you can switch losslessly between `Separate` (distinct matte palette tone), `Add` (`Union`), and `Cut` (`Subtract`) before committing.
  - **One-Tap `Hollow`:** Hollow any selected solid into a watertight `2.0 mm` shell in one tap (with `#floating-numpad` wall thickness editing and automatic watertight revert guard).
- **v2.4.1 Universal English UI, Watertight Guard & Progressive Disclosure:**
  - **100% Universal English UI:** Clean, consistent plain-English labels across every toolbar, modal, tooltip, badge, and error message (keyboard shortcut hints automatically hide on touch devices).
  - **Progressive Disclosure:** Core `Draw` (`Solid` / `Ribbon`), `Select`, `Slice`, `Mirror X`, `Photo`, `Undo/Redo`, `Export (.3MF / .STL)`, and `Save / Open Project` stay front-and-center; engineering tools (`Wire Mode`, `Array / Pattern`, `GLB Export`, `Bolts`, `AI Cleanup`, detailed topology metrics) tuck neatly inside collapsible **`Advanced`** sections.
  - **Print-Readiness & Self-Intersection Guards:** Automatically reverts any Boolean/Slice operation that produces open or non-manifold edges, blocks figure-8 self-intersecting outlines before extrusion, bevels sharp hairpin ribbon turns, and runs an export print-readiness gate before `.3MF` / `.STL` download.
  - **Pen Modes (`Solid | Ribbon | Wire`):** Default **`Solid`** mode turns closed organic strokes immediately into watertight 3D solids (`6 mm`); **`Ribbon`** sweeps open or closed paths into watertight 3D strips/frames (`4 × 4 mm`); **`Wire`** (inside `Advanced`) preserves classic wire sketches.
  - **Magnetic Surface & Edge Anchor:** Starting near any solid face, triangle edge, curve segment, or endpoint snaps the stroke and aligns Auto-Plane depth to that exact 3D point.
  - **Direct Push/Pull Gizmo + Numpad Badge:** Drag the 3D arrow to adjust thickness (push negative to CSG subtract), or tap the floating mm badge to type exact dimensions with `#floating-numpad`.
  - **Live `Mirror X` Toggle:** One-tap symmetry preview and mirrored solid generation directly from the top bar.
  - **Multi-Angle Knife Slice (`Slice`):** Draw a straight or curved cut line from any camera view to split a solid into two watertight halves with drop-side preview (`Drop Side A`, `Drop Side B`, `Keep Both`, `Cancel`).
  - **Trace Photo (`Trace Photo`):** Place a translucent photo (downscaled to `<= 1600 px` for tablet VRAM safety) on the active workplane and calibrate it 1:1 in millimeters using 2-point scaling + `#floating-numpad`.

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
