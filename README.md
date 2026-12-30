# X4 Station Visualizer

Interactive Three.js + Vite web app for loading and inspecting **X4: Foundations** station construction plan XML files.

## What it does

- Parses station plan XML (`<plans><plan>...`) and loads modules in build order.
- Renders station modules in 3D with three-point lighting (key, fill and rim), shadows, camera presets, and selection.
- Uses hashed asset lookup (`dae_hash_table.json`) to find module mesh files.
- Attempts fast binary mesh loading (`.bin` + `.json`) and falls back to Collada (`.dae`).
- Shows module/category stats, estimated bounding envelope, and estimated construction resources.
- Includes visibility filtering and build-sequence timeline playback.
- Ships with built-in sample plans and supports uploading/pasting custom XML.

## Requirements

1. **Node.js 18+** (recommended current LTS).
2. **Converted X4 game assets** in an `assets1/` folder at the project root. They come from your own copy of the game; see the [Game Asset Setup Guide](docs/ASSET_SETUP.md). Without them, plans still load but modules are drawn as placeholder shapes.

## Local development

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (`http://localhost:3001`, or the next free port).

## Build for production

```bash
npm run build
npm run preview
```

## Project scripts

- `npm run dev` - start Vite dev server
- `npm run build` - create optimized production build in `dist/` with chunk splitting
- `npm run preview` - preview built app locally
- `npm test` - run the automated tests (123 test suites in `tests/`; `npm test -- <text>` runs only the suites whose file name contains `<text>`)
- `npm run sync:dlc-components` - sync and update DLC component definitions
- `npm run generate:macro-refs` - rebuild macro to component reference tables
- `npm run generate:scene-cache` - generate precomputed binary scene cache files

## ⚡ Performance & Large-Plan Optimizations

Engineered to smoothly handle massive industrial plans (500+ modules) without UI lockups or frame freezing:

- **Asynchronous Shader Precompilation**: Precompiles materials ahead of time using `renderer.compileAsync` (`KHR_parallel_shader_compile`) against the bloom composer's render target. Module lights are held off until plan insertion completes, standardizing shader variations and preventing synchronous mid-render compilation spikes.
- **Render Throttling & Frame Pacing (`renderHeld`)**: Instead of rendering complete scenes for every added module, the render loop throttles intermediate draws (minimum 250 ms spacing or 4x previous frame duration). This reduces first-load times on large blueprints (such as the 585-module Prod Max) from **~138 s down to ~22 s**.
- **Concurrent Module & Part Ingestion**: Module sub-parts are fetched, decoded, and textured in parallel before file-order assembly, while pipelining the loading of upcoming modules ahead of placement.
- **Raw UV Sharing (`cloneSharingRawUvs`)**: Detaches `userData.rawUvs` before cloning template parts so typed arrays are shared by reference rather than undergoing costly JSON stringification/parsing during Three.js `Object3D.clone()`.
- **Precomputed Binary Scene Cache & Off-Thread Decoding**: Binary geometry caches (`generate:scene-cache`) are unpacked and decoded off the main thread via dedicated Web Workers (`scene-cache-worker`, `mesh-worker`, `bc-decode-worker`).
- **Dynamic Resource & Memory Management**:
  - Automatically caps active module point lights on large blueprints to maintain target framerates.
  - Shares matching materials and shader keys across module instances.
  - Explicitly releases discarded module geometries, unused part templates, and textures upon blueprint reset/reloading.
- **Responsive Viewport & Freeze Diagnostics**:
  - Continuous canvas resizing powered by `ResizeObserver`, ensuring stable rendering with graceful stacking on narrower viewports (<820 px).
  - Built-in freeze recorder diagnostic tool (`tools/diagnostics/freeze-recorder.js`) to capture main-thread stalls, frame hitches, and compilation pauses.

## 🎯 Fit & Alignment Controls

The visualizer provides precision tools for sizing the station's construction plot and framing the 3D scene:

### 1. Fit Plot to Blueprint
Automatically shrink or expand the holographic Plot Bounding Box to tightly envelop all visible modules:
1. **Left-Click** any module to attach the 3D Transform Gizmo (press `T` for Move or `G` for Combined mode if needed).
2. **Right-Click the Center Diamond (XYZ handle)** located at the center of the gizmo.
3. The engine automatically recalculates the minimum whole-kilometer extents along all three axes (`+X`, `-X`, `+Y`, `-Y`, `+Z`, `-Z`) anchored at the origin, applying a 0.5 m violation tolerance. The updated dimensions display on the floating HUD overlay and persist for the active blueprint in `localStorage`.

### 2. Center Blueprint within Plot
Translate all modules so that their collective center aligns with the geometric center of the plot:
1. **Left-Click the Center Diamond (XYZ handle)** on the 3D Transform Gizmo.
2. In the **Center Modules in Plot BB** modal dialog, confirm by clicking **Center in Plot** (or choose **FEFB** to designate the module as the First Element For Branching).

### 3. Interactive Corner Gizmo (Manual Axis Sizing)
1. Move the cursor near any of the 8 corners of the holographic plot bounding box to reveal red corner handles.
2. **Click and Drag** a corner handle. The drag locks onto the dominant axis and resizes the boundary in discrete **1 km** increments.
3. Releasing the mouse button saves the configuration and triggers an automatic camera **FIT**.

### 4. Camera Viewport Fit
- Click the **`FIT`** button on the viewport HUD (or click on any category header in the sidebar) to smoothly center and zoom the camera to frame all visible modules.

### Quick Reference: Hotkeys & Gizmo Shortcuts

| Key / Mouse Action | Function |
| :--- | :--- |
| **Right-Click Center Diamond** | **Fit Plot to Blueprint** (shrink/grow plot BB to modules) |
| **Left-Click Center Diamond** | Open **Center Modules in Plot BB** dialog |
| **Drag Red Corner Dot** | Manually resize plot boundary on locked axis (1 km steps) |
| **`T`** | Toggle **Move (Translate)** gizmo mode |
| **`R`** | Toggle **Rotate (Yaw, Pitch, Roll)** gizmo mode |
| **`G`** | Toggle **Combined (All: Move + Rotate)** gizmo mode |
| **`D`** | Toggle component **Bounding Box Dimensions** overlay |
| **`S`** | Toggle **Magnetic Snap Points** display |
| **`E`** | Toggle **Pier Exclusion Zones** (a tunnel from each docking clamp to the plot wall; amber when clear, red when a module is in it). The plot BB shows only while the zones are off |
| **`Ctrl + Z`** | **Undo** last action (module moves, rotations, diamond center, fit plot, FEFB) |
| **`Esc`** | Detach 3D gizmo / clear active module selection |

## 🧩 Draggable Decorator Pipeline for Station Layout Progression

The **Layout** panel provides an actionable pipeline architecture where layout rules act as **draggable decorators**. Rather than presenting static configurations simultaneously, the panel empowers users to compose a custom station generation pipeline:

- **Empty State Baseline**: The actionable panel starts empty at first (`0 Active`), ready to be populated.
- **Decorator Palette / Tray**: Top drawer featuring chips for the layout decorators:
  1. **Layers**: Module category stacking order (Docks, Storage, Production, Habitats, Defense, Structure). With *Docks* among them, the docks are placed before anything else, by their own Vertical and Perimeter settings, wherever the Layers card is; no other decorator moves them, and the rest of the station is arranged around them and their piers' lanes.
  2. **Alignment Anchor**: Moves the station as one piece, every module keeping its place among the others: *Origin* to (0, 0, 0), *Bounding Center* and *Compact Core* to the plot's middle, *Ground Floor* down to the plot's floor, *X-Reflection* to its -X side — strictly allows only one selection. Docks placed by *Layers* stay where they are.
  3. **Radial Pattern**: Radial Spokes, Helical Twist, Point Symmetry and Below-Dock Ring, measured from the blueprint; these combine.
  4. **Row Pattern**: Linear Rows (keeps a blueprint's own rows) or Fresh Rows (lays the rows out anew).
  5. **Spinal Tap**: Upright Spine or Lying Spine, the station's structure in the middle and the modules on ribs.
  6. **Cross Spine**: puts one upright spine of new crosses through the middle of the station and runs arms of them from it to the modules. The crosses are `struct_arg_cross_01`, or their equivalent for the faction most of the modules are of (Paranid, Teladi, Terran; the Split and Boron ones do not connect on all sides, so those stations get Argon's). Where a module is in the middle, the spine is as near to it as there is a clear column. Structure modules of the station's own that stand in line with it become part of it. In a station with exactly one `_cross_01` of its own, the spine goes through that one, wherever it stands, in its type. Every arm starts from the closest of the spine and the arms already there, and goes sideways as far as it can: up or down only where that saves more than two crosses for each level (as from an arm right above or below the module), and then at the module's end. All its crosses are square to each other and connect exactly. A module that does not line up with them (or a group of modules joined to each other, as one piece) is moved the shortest clear way to meet the last cross of its arm, at a connection point or, where none has room, flush against its hull; it goes back when Cross Spine is taken out. Where two crosses in line hold nothing but the next ones, one 800 m piece of the same faction takes their place: `_base_02` in a level run, turned along it, and `_vertical_02` in an upright one; for the odd one of a run it is a 400 m piece (`_base_01`, `_vertical_01`). Crosses with a module attached, junctions and the steps of a stepped arm (all in its last few crosses, where they fit) stay crosses (also with *Add Structures*; the station's own structure modules are never replaced). With only *Docks* in the *Layers*, adding them moves nothing but the docks and piers: every other module stays where *Cross Spine* has it. Docks placed by *Layers* are not moved, nor is anything into another module (one that overlaps another already may go up to 10 m deeper), a docking lane or the plot's wall. A pier moves to the closest connection point, even if that takes it, or its lanes, up to 25 m into what is there. Where all that leaves no way, the arm goes to the module instead, each cross a little off the one before. It goes with any of the others. Habitats about 415 m from side to side (such as `hab_arg_l_01`) count as 400 m, a cross's width, in every layout; Cross Spine also stands habitats of every kind square and turns each with its shortest side to the spine, so that its length points at it; those 400 m ones even where they are packed so close that they then reach into each other. One that would reach into the spine, any other module, a docking lane or the plot's wall turns one cross further out if there is room, and is otherwise not turned; nor is one that would lose a joint. They turn back when Cross Spine is removed.
  7. **Add Structures**: joins the station's separate parts with the fewest new crosses (as *Cross Spine*'s), from connection point to connection point, without moving or turning any module. A cross is only added as part of a chain that meets a module at both ends; parts that no such chain can reach stay as they are. It works on the modules as they stand once every other decorator is done, so it goes with any of them or on its own (with *Cross Spine*, it joins what the spine could not reach). The crosses keep inside the plot and out of docking lanes, and leave again with the decorator.
- **Element Selection via `＋` Dropdown**: Clicking the `＋` on any decorator palette displays a dropdown of its selectable elements. Selecting an element adds **only that single element** into the Actionable Panel (carrying its parent decorator heading and active element badge).
- **Proactive Conflict Decision & Resolution**: Each added element proactively evaluates conflicts against existing members in the Actionable Panel:
  - **Mutual Exclusivity**: *Order of Layout* and *Alignment Anchor* permit only one active element at a time, and the radial patterns, Linear Rows, Fresh Rows, and the two spines replace each other. Adding an alternate element detects the conflict and automatically replaces the conflicting member.
  - **Unified Layers Decorator Heading**: For the *Layers* Decorator Palette, any Layers added exist within that **one single heading**. The order is `-` appended to the order name (e.g., `LAYERS - Docks-1 - Storage-2 - Production-3`).
  - **Strictly Only the Five Categories**: Layers elements strictly consist of the five canonical categories (`Docks`, `Storage`, `Production`, `Habitats`, `Defense`). Additional elements or non-canonical categories are disallowed.
  - **Zero Duplicate Names Guarantee**: Layers elements never have duplicate names across the application—neither in `displayValues` (`layersRow.checkboxes`), nor in the Decorator Palette dropdown, nor in the Actionable Panel. Category switching inside the unified card swaps assignments, and additions/reordering continuously preserve the exact 5 canonical categories uniquely numbered 1 through 5.
  - **Drag and Release Re-ordering**: Dragging and releasing any layer position within the unified Layers card reorders the Layers instantly, dynamically updating layer numbers, heading order string, and module category evaluation sequence.
  - **Cross-Decorator Exclusivity**: Selecting *Blueprint* in Order of Layout conflicts with and cleanly replaces a *Radial Pattern* or *Row Pattern* layout, and vice-versa: picking one of those unticks *Blueprint*.
  - **Blueprint Mode Reload & Skipped Decorators in Yellow**: When *Order of Layout* is set to *Blueprint*, the active blueprint name is reloaded into `#plan-name`, `#sample-dropdown-current-label`, and the actionable card badge (`.blueprint-reloaded-name`). All other actionable decorators in the pipeline (Layers, Alignment Anchor, Radial Pattern, Row Pattern) are skipped from procedural placement. Skipped items in the Actionable Decorators panel are styled with glowing yellow colors (`.is-skipped-by-blueprint` with yellow border, yellow glow, and a `.badge-skipped-yellow` stating `Skipped by Blueprint`). Switching away from Blueprint restores normal cyan styling and reactivates decorator execution.
  - **Pier Harbor Outward Orientation Parity & One Dock Pier Alignment**: All Pier Harbors (Argon, Paranid, Teladi, Split, Terran, Boron across 1-Dock, 3-Dock E-Pier, T-Pier, and 4-Dock variants) share the same orientation concerns as the Argon 3 Dock E-Pier, automatically aligning docking prongs outward towards the closest bounding box boundary and keeping magnetic snap points in sync. For One Dock Piers (`harbor_02`), base dock direction extends along local $-X$ (`(-1, 0, 0)`), ensuring outward space orientation. Snapped pier chains (such as the back-to-back One Dock Piers in "Tiny Shipyard") preserve mutual snap alignment (`connectionsnap002`), ensuring zero disconnect and proper dual-outward space docking.
- **Hand Appearance & Placement**:
  - Actionable cards, handles, and layer items feature a tactile hand cursor (`cursor: grab` 🖐️), switching to grabbing (`cursor: grabbing` ✊) on drag.
  - Dragging a layer element over other elements renders glowing cyan placement indicator lines (`.drag-placement-top` / `.drag-placement-bottom`) identifying exact drop insertion position.
- **Carried Headings & Organization**: When added to the active pipeline, each decorator retains its distinct parent title heading, glowing state dot, drag handle (`⠿`), progression up/down buttons (`▲`/`▼`), and removal controls (`✕`). For Layer elements, each item includes an inline category selector and evaluation tier badge (`#1`, `#2`, etc.).
- **Ordered Execution**: The top-to-bottom sequence of active elements in the panel determines how the procedural layout synthesis evolves. With no active elements, no module moves: not when *Blueprint* is unticked, the last element is removed, the plot is resized or a station is loaded.

## 📂 Project Structure

```
GoogleAntiGravity/
├── index.html                    # Main 3D viewport HTML5 entry point & UI controls
├── package.json                  # Monorepo workspaces & build scripts
├── package-lock.json             # Dependency lockfile
├── vite.config.js                # Vite server configuration & manual chunk code-splitting
├── README.md                     # Primary application guide & documentation
├── README1.md                    # Original project notes
├── Installation.md               # Node.js / Vite environment setup
├── walkthrough.md                # Log of the original asset conversion run
├── dae_hash_table.json           # Collada mesh hash index mapping macro names to 3D assets
├── packages/                     # Monorepo Clean Architecture domain & adapter packages
│   ├── domain/                   # Pure entities, spatial math, value objects (zero deps)
│   ├── application/              # Use cases, interactors, and ports (inbound/outbound)
│   ├── adapter-xml/              # Station plan XML parser, blueprint exporter, DLC patch handler
│   ├── adapter-three/            # Three.js rendering, shaders, materials, gizmos, UV animators
│   └── catalog/                  # Module costs, macro mappings, and bounding databases
├── src/                          # Application presentation, composition & UI controls
│   ├── app/                      # App components (export modals, build animator, undo history)
│   ├── layout/                   # Layout rules, spacing deltas, and progression analyzers
│   ├── composition-root.js       # Monorepo package wiring & dependency injection
│   ├── main.js                   # Composition root, UI events & file upload controllers
│   ├── viewer.js                 # Three.js rendering engine, camera, post-processing & lights
│   ├── module-display-panel.js   # Module hierarchy, visibility, and category controls
│   ├── samples.js                # Built-in sample station construction plans
│   └── style.css                 # Dark glassmorphic HUD & responsive control styling
├── tools/                        # Diagnostic and asset maintenance utilities
│   ├── diagnostics/              # 40+ scripts for geometry, snap, and freeze analysis
│   ├── freeze-recorder.js        # Console hitch & main-thread stall diagnostic tool
│   ├── generate-scene-cache.js   # Precomputed binary scene cache generator
│   └── sync-dlc-components.js    # Game DLC component synchronization
├── assets/                       # Extracted loose game assets, textures & binary meshes
├── docs/                         # ASSET_SETUP.md (game asset pipeline) and the construction plan blueprint spec
└── tests/                        # Automated test suite (123 test suites)
    └── run-all.js                # Test runner script
```

## Notes

- Game asset extraction and conversion (XRCatTool, XRConvertersMain, `.xmf` to `.dae`, folder layout) is documented in one place: [docs/ASSET_SETUP.md](docs/ASSET_SETUP.md).
- `README1.md` holds the original project notes, and `walkthrough.md` is a log of the first conversion run. Neither is a setup guide.
