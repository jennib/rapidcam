# RapidCAM

**Parametric CAD/CAM for desktop CNC, lasers and tufting machines.**

Sketch a part, lock it down with real parametric constraints, generate toolpaths, and export G-code for GRBL, LinuxCNC, Smoothieware and the common laser controllers. No install and no account: your designs and G-code stay in your browser unless you choose to save one to [rcamhub](https://rcamhub.com).

### 👉 [Try it now at rapidcam.app](https://rapidcam.app) — nothing to install

Prefer a desktop app? Installers for Windows, macOS and Linux are at [rcamhub.com/download](https://rcamhub.com/download), and RapidCAM is in the Microsoft Store.

https://github.com/user-attachments/assets/c4c5327a-c474-4d0b-95a6-56a732f8f3a5

| Sketch editor | Constraint solver | CAM toolpaths |
|---|---|---|
| ![Sketch editor](docs/screenshots/editor.png) | ![Constraints](docs/screenshots/constraints.png) | ![CAM](docs/screenshots/cam.png) |

**Why RapidCAM?**

- **Runs anywhere** — it's a web app. Open it on any machine, no setup.
- **Truly parametric** — a Levenberg-Marquardt constraint solver with driving dimensions and variables. Type a variable formula straight into a property field (a circle's radius, a line's length, an image's size/angle…), reference variables from other variables, and constrain engrave images to the geometry around them — so edits stay consistent (not just a drawing program).
- **From sketch to G-code in one place** — profile, pocket, engrave, drill, and V-carve toolpaths with a 3D cut preview; **laser** cut/engrave output (including **photo/greyscale raster engraving**) with a flat path preview; **CNC relief carving** that turns a greyscale image into 2.5-D depth; **3-D relief milling** from an imported **STL** model or a greyscale image, roughed and then finished to a surface cusp you set; **V-carve inlay** that posts a pocket and its matching plug as two boards; and a **rotary 4th-axis** machine type that wraps any milling job around a cylinder.
- **Beyond the mill** — a **tufting** machine type for CNC rug tufting (with Image to Tufting), a **drag knife** toolpath for vinyl, card and leather, **nesting** of parts onto smaller sheets, and **Export as tiles** for jobs bigger than your machine's bed.
- **Talks to your machine** — send a program to gSender or ncSender, or connect over USB (Web Serial) to jog, probe and stream.
- **Parametric generators** — boxes, finger-joint and box-joint panels, cross-lap dividers, bolted corner joints, gears, kumiko, living hinges, trays, shelves, clamps, spoilboard grids and holes for screws, inserts, cabinet hinges and shelf pins, each driven by a few numbers you can change later.
- **In your language** — English, Deutsch, Español, Français, 日本語 and 简体中文.
- **Private by default** — all processing is local; your files stay on your machine. Analytics and crash reports are on by default and can be turned off.

---

## Feature overview

### Drawing tools

| Tool | Key | Description |
|------|-----|-------------|
| Select | `V` | Click/drag to select; move, resize, or rotate selected entities |
| Line | `L` | Click two points **or drag**; chains automatically |
| Rectangle | `R` | Click two corners **or drag one out**; hold `Alt` to draw from the centre |
| Circle | `C` | Click centre then a point on the circumference, **or drag out from the centre** |
| Arc | `A` | Click centre, start, end |
| Slot | `U` | Click two centre points; auto-constrains the two arc caps |
| Polygon | `N` | Click centre then a vertex **or drag out**; `[`/`]` change side count |
| Polyline | `P` | Click vertices; `Enter` to close; open or closed |
| Bezier | `B` | Click four control points (cubic) |
| Text | — | Click to place; double-click to edit in place; outlines can be profiled, pocketed, engraved, or **v-carved**. Fonts come from the bundled pair, a local `.ttf`/`.otf`/`.woff`, or the web — search Google's families in the picker — and are embedded in the project file |
| Dimension | `D` | Click anywhere on two things, then click to place. What you pick decides what it measures: two points give a distance (or Δx/Δy, from which way you drag), a point and an edge the **perpendicular** distance, two parallel edges the gap, two crossing edges the **angle**. Pick one thing and click open space for its own size — a length, or a circle's **diameter** (`Tab` for radius, or a line's angle from horizontal). Drag a placed dimension to reposition it |
| Offset | `O` | Click an entity, then the side, to place a parallel copy there — or **type an exact distance** and let the side follow the cursor; the distance shows beside the pointer. A rounded or bevelled rectangle keeps its corners, offset the same distance as its edges. Hold `Shift` to offset a whole **closed chain** — a shape drawn as several pieces joined end to end — as one ring |
| Fillet | `F` | Click a corner to round it — drag to size by eye or type an exact radius; `Shift` rounds **every** corner at once. On a rectangle or polyline it is an editable property, not a cut, and each corner keeps its own treatment |
| Chamfer | — | Click a corner to bevel it — drag to size by eye or type an exact distance. Editable afterwards, and bevelling one corner leaves the others alone |
| Trim | `T` | Click the segment to remove at an intersection |
| Mirror | `M` | Reflect selected entities across a picked axis line |
| Rotate | `Q` | Rotate selected entities by angle around a pivot |
| Scale | `S` | Scale selected entities by factor around a pivot |

### Parametric constraint solver

RapidCAM uses a **Levenberg-Marquardt** solver with Tikhonov regularisation. Non-pinned degrees of freedom are always anchored so that editing a driving dimension produces a minimal-movement solution (no unexpected rotations).

**Available constraints** (applied from the constraint bar, which shows the ones that fit the selection, or automatically by tools):

- Coincident — two points share the same location
- Horizontal / Vertical — line is axis-aligned
- Parallel / Perpendicular / Collinear — angular relationships between lines
- Equal — two lengths or radii are equal
- Symmetric — entity mirrored about a line
- Midpoint — point lies at the midpoint of a line
- Fixed — entity is locked to the world frame
- Tangent — circle/arc is tangent to a line or another arc
- Point on Line / Point on Arc / Point on Circle
- Concentric
- Angle — angular constraint between two lines

Line-type constraints (horizontal, vertical, parallel, perpendicular, collinear, equal, angle, tangent, point-on-line) also apply to **individual polyline segments** — click a segment in the select tool to constrain it like a standalone line, without exploding the polyline. Tangents to an *arc* are solved against its full circle (standard CAD behaviour); if the contact point falls outside the arc's sweep the constraint bar shows a non-blocking warning.

**Engrave images can be positioned by constraints** too — an image exposes its four corners and centre as snap/pick points, so you can make a corner *coincident* with a hole, centre it on a point, or put a corner *on* a line/circle, and the image reflows to follow. By default an image is a rigid body, so a point constraint *translates* it and positioning never distorts it. Its Properties panel says what constraints **may** change about it — **resize**, **rotate**, both, or neither — with **Lock aspect** deciding whether a resize stays uniform (that one checkbox now governs the solver as well as typed edits). The main use is **calibrating a scan**: allow resize, dimension a feature of known size on the image, and the whole image scales to match with the aspect ratio exact. Grant only the freedom you need — each spare one is another way for the solver to satisfy a constraint wrongly (tilting the image to meet a size, or shrinking it away to meet an angle).

**Text exposes its box** — the ink-box corners, edge midpoints and centre — as snap/pick points too, so you can dimension a text block's size or its distance from an edge. Editing the string keeps those relationships live.

### Align / Center

The **Align** toolbar (and the right-click menu) centres the selected item(s) inside a container in one click — **Center H**, **Center V**, or **Center** (both). The toolbar appears once the selection can be centred. Select the thing to move plus the shape to centre it in (a rectangle — including one drawn as four lines — a circle, or another block) and click. It's **fully live but one-way**: the mover re-centres as you edit it *and* follows the container if you move or resize it, while the container itself never moves. (Under the hood it's a directional `center` constraint; delete it to un-centre.)

### Smart alignment hints & snapping

When moving objects, resizing transform boxes, dragging endpoints/vertices, measuring, or placing new shapes with any drawing or creation tool, **smart alignment hints** automatically appear as vibrant dashed guide lines:

- **Axis alignment** — Snaps to edges, centres, and bounding boxes of unselected geometry, the stock boundary, the origin `(0, 0)`, and the shape's own previous vertices/anchors (e.g. horizontal/vertical leveling against a line's start point).
- **Supported tools** — All creation tools (Line, Rectangle, Circle, Polyline, Arc, Slot, Polygon, Ellipse, Bezier, Pen, Spline, Point, Text, Mirror), measurement (Measure), and manipulation (Select, Scale).
- **Visual feedback** — High-contrast dashed magenta guide lines with cross-tick markers and reference endpoints indicate aligned axes.
- **Suppression** — Hold <kbd>Ctrl</kbd> during any move, resize, or drawing gesture to temporarily suppress alignment snapping and guide lines for freehand placement.

**DOF-based entity colouring:** After each solve, every entity is coloured by its constraint status — **blue** = under-defined (free DOFs remain), **normal** = fully defined, **red** = over-constrained or conflicting. The analysis uses RREF null-space decomposition so that mutual dependencies between entities are handled correctly.

### Rigid blocks

**Make Block** (`Ctrl+G`) freezes a selection into a **rigid block** — a solver-aware group whose members collapse to one 3-DOF transform (translate + rotate), so a many-member sketch solves in O(#blocks) instead of O(n²). **Edit Block** (`Ctrl+E`) temporarily unfreezes it to change members, **Remove from Block** extracts one member, and **Explode Block** (`Ctrl+Shift+G`) dissolves it back to plain geometry.

Blocks are reusable: **Edit → Save Block to Library** stores one in its canonical local frame, and **Edit → Insert Block…** places it back at a chosen origin, angle and uniform scale. Inserting as a **linked instance** shares a single definition across copies, so editing any instance updates them all — and both saved blocks and linked definitions can be renamed.

**Blocks nest.** A block can contain other blocks (a fixture block holding a
hole-pattern block), the way AutoCAD, Fusion and SolidWorks all allow. Double-click
a block to step inside it, again to step into a nested child; the status bar shows
the trail and dims everything outside, and **Escape** steps back out one level.
Geometry you draw while inside joins the block. **Explode Block** goes down one
level, revealing any nested blocks rather than flattening them to geometry.

A block is dimensionable as a whole: its **origin**, bounding-box **corners and edge midpoints** are snap/dimension points. A cross-boundary dimension (origin to outside geometry) drives the block's transform, while bbox-anchored dimensions stay reference-only, so they measure without rotating the block.

### Driving dimensions vs. reference dimensions

Driving dimensions change the geometry when edited (shown in cyan). Reference (driven) dimensions display the measured value in grey, wrapped in parentheses: `(50.00 mm)`. Toggle between the two modes in the dimension inspector.

### Variables & formula fields

Named variables (`pitch`, `diameter`, …) can be defined in the Variables panel and used in any dimension value field, pattern count/spacing field, or property field. Expressions like `pitch * 2` are evaluated at solve time, and a **variable may reference other variables** (`margin = width * 0.1`), resolved in dependency order (reference cycles are detected, not looped). The global material thickness is always available as `stock` (or `$stock`), alongside built-in keywords for the blank (`stock_width`/`stock_height`), the work area (`sheet_width`/`sheet_height`), the WCS origin (`origin_x`/`origin_y`/`origin_z`), `pi`/`e`, and a serial `counter` — and a user variable of the same name overrides a built-in.

You can also type a formula **directly into a scalar property field** — a circle's radius, an arc's radius/angles, a line's length, a rectangle's W/H, an image's width/height/angle — instead of adding a dimension. A driven field shows an **ƒx** badge (click to unbind, or type a plain number to go back to a literal); it's fed to the *same* constraint solver as dimensions, so formulas and geometric constraints reconcile through one channel. If a formula's variable is later deleted, the field turns **red** (and the badge a **⚠**) rather than silently holding a stale value.

### Parametric patterns

- **Linear pattern** — copies geometry in an X/Y grid; **Circular pattern** — copies around a centre point over a total angle
- **Count *and* spacing accept variable expressions** (e.g. a `tabs` variable, or `pitch * 2`), so a variable can drive how *many* copies exist, not just where they sit
- Linear and circular patterns update after a master edit or variable change. Surviving instances keep their IDs. A selected copy has a dashed outline and its master is highlighted in teal. Choose **Edit Master** to draw additional shapes directly into the pattern, even without a group. Click **Done** when finished. Construction guides and fixtures are excluded. You can also select existing shapes with the master and choose **Add Selection to Master**.
- Deleting a master feature removes its linked copies. Delete and Cut accept complete linked instances. For a change to just one feature in one copy, use **Make Independent** first.
- Right-click a copy to **Edit Master**, **Select Pattern**, **Make Independent** (keeps a separate copy of its machining), or **Suppress Instance**. Reopen the pattern to restore suppressed positions. Independent positions stay outside the pattern.
- **CAM toolpaths follow patterns** by default. Use **Include associated toolpaths** to choose which existing operations repeat in this pattern. New toolpaths follow automatically unless you turn off **Follow pattern** on the toolpath. Explicitly selected targets are always retained.
- **Machining order** defaults to **By operation**. **By instance** repeats consecutive operations confined to the same pattern, in their original sequence for each part. **By tool** groups compatible drilling, pocketing and engraving operations on separate targets. It preserves the order of overlapping cutter envelopes, rest passes and releases. It searches for the fewest tool changes in runs of up to ten operations, then uses a greedy schedule for longer runs. Mixed selections and setup changes separate runs. Check the preview before posting.

### Layers

Entities live on named, coloured, show/hide layers. Construction geometry (dashed) is kept on separate layers and excluded from CAM operations.

On a **laser** document a layer can also carry the beam settings for everything on it — power, speed, passes, and what the geometry is *for* (cut / score / engrave / filled engrave). That makes the colour-driven workflow the whole job: see [Laser jobs from layers](#laser-jobs-from-layers).

### Laser jobs from layers

Laser work is colour-driven — cut on black, score on red, engrave on blue — so on
a laser document each layer can carry its own beam settings and say what its
geometry is *for*:

| On the layer | Meaning |
|---|---|
| **Job type** | Cut, Score, Engrave, or Engrave (filled) — or *tuning only*, a layer that sets power for the toolpaths cutting it without being a job itself |
| **Power / speed / passes** | Beam percentage, feed, and how many times each path is re-traced |
| **Kerf** | Auto by default (see below), or forced outside/inside for an inlay or press fit |

Press **Toolpaths from Layers** in the CAM panel and the drawing becomes a
program: one toolpath per layer, in layer order, named after the layer. Hidden
layers and workholding layers are skipped, and you're told which and why.

Power, speed and passes stay **live** — re-tune a layer after a test cut and
every toolpath cutting it follows, no rebuild needed. The job *type* is
deliberately not live: a cut, an engrave and a fill emit fundamentally different
geometry, so changing a type doesn't silently retype toolpaths you've already
previewed. Change it and rebuild.

Kerf compensation has a direction. To finish at the size you drew, the beam runs
**outside** an outline and **inside** a hole — so a kerf-compensated cut layer
containing holes builds two toolpaths, holes first (which is also how you'd run
it by hand: cut the interior while the part is still held by the sheet).

### CAM

| Feature | Details |
|---------|---------|
| Profile cut | Contour-follows any closed chain; inside/outside, tabs, dogbone/T-bone corner reliefs, lead-in / lead-out arcs, optional full-depth finishing pass. Curved profiles post as smooth `G2`/`G3` (arc-fitted) instead of faceted G1 |
| Pocket clearing | Three strategies: **offset** (default) — concentric contour-parallel loops that wrap islands with helical entry and no per-row lifting; **adaptive** — the same loops with trochoidal circles wherever the cutter would be buried deeper than a straight stepover, holding the load down at the cost of a longer path; or classic **zig-zag raster**. All respect islands and flood-fill region picking; optional finishing pass |
| Facing / surfacing | Skim the top of the blank — or the spoilboard — flat. No geometry needed: the extent comes from the job. The cutter runs a full radius past every edge (what a pocket over a rectangle can't do), rows alternate with no lift, and a spoilboard pass is zeroed on the board, banners its setup, and is refused in the same program as cutting toolpaths |
| Rest machining | A pocket can clear only what a larger, earlier tool left standing — its corner radii and any channel it couldn't enter — by naming that tool's diameter. Works with every clearing strategy |
| Engrave | Follows geometry on its centreline at depth (lines, arcs, beziers, text); standalone arcs/beziers emit native `G2`/`G3` |
| Relief carving (mill) | Carve a height field as 2.5-D depth — from an **imported STL model** (see 3-D model import below) or a **greyscale image** with a ball-nose (or V-bit): each pixel's darkness becomes Z depth (darkest = cut depth, white = surface), swept as continuous scan rows reached over stepdown passes. Tone curve (gamma), stepover scaled to the bit, invert, and a live cut-time estimate; rendered in the 3D preview |
| Relief roughing (mill) | Hog out the bulk of a relief first: a coarse flat/bull tool clears the image in flat **Z-levels** down to a **finish allowance**, ramping into each cut, so the ball-nose finish pass only skims the last of the material — making *deep* reliefs practical. Runs before the relief-carve (finish) op with its own tool; warns if it would gouge below the finish surface |
| V-carve | Variable-depth carving with a V-bit — depth tracks distance from the wall so strokes taper to a sharp spine, clamped to a max depth. Carves text (counters become holes) and flood-fill regions (with islands); shown in the drawing |
| V-carve inlay | One operation, two boards: a V-pocket in board A and the same design in board B with the field cleared, mirrored so the plug is the correct hand once flipped. The **glue gap** narrows the plug at every depth so there is room for glue, and the **saw allowance** deepens only the male so there is stock to saw and plane flush. Posts both programs as two files in a zip |
| Chamfer | Bevels an edge with a V-bit by **width**; plunge depth derived from the bit angle, with an optional sharp-corner lift |
| Drill | Plunge at points / circle centres; optional G83-style peck retract |
| Start depth | Any toolpath can begin **below** the stock surface, so it cuts into a floor an earlier one already cleared — lettering on a pocket floor, without the bit travelling through air to reach it. Measured absolutely from the stock top, as Depth is; a **↓ pocket floor** button fills in the floor the previous toolpath left and names where it came from |
| Tabs / bridges | Automatic tab insertion on profile cuts |
| Two-sided (flip) | Machine both faces from one drawing: tag each toolpath **Top** or **Bottom**, then export a **side-A** program (top ops, ending with **registration dowel-pin holes** bored through the stock into the spoilboard) and a **side-B** program whose geometry is mirrored about the flip axis so features line up through the part after you flip the stock onto the pins. Mirroring is done at the entity level, so leads/tabs/dogbones/T-bones/climb come out correct on the reverse, and bottom-face text engraves mirror-imaged. Guards asymmetric pins, an unsuitable boring tool, and a through-cut that would free the part before the flip. Preview either face with an A/B toggle in the 3D view |
| Rotary / 4th axis | Switch the machine type to **CNC Mill — Rotary / 4th axis** to machine around a cylinder (spoil rods, columns, rolling pins, pens). The canvas becomes the **unrolled cylinder surface** — set the stock as Length × Diameter and the wrapped dimension locks to π·diameter, so a straight line across the wrap cuts a **ring** and a diagonal cuts a **helix**. Every toolpath type works unchanged; at export the flat program is wrapped, posting the wrapped axis as **A/B rotary degrees** with **G93 inverse-time feed** so combined linear+rotary moves hold the commanded surface speed. Choose the **Z0 reference** — the **stock surface** (touch off the cylinder top) or the **rotary centre** (axis of rotation); centre-zeroing lines up with gSender's native rotary preview with no extra toggle. The flat canvas carries a **wrap hint** — a degree ruler down the wrapped axis, quarter-turn guides, the seam edges, and the A0 line (which follows the **work origin**, so a centred origin reads −180°…+180°); toggle it from **View ▸ Rotary Wrap Hint** |
| Stock & workholding | Place the stock blank anywhere inside a larger machine work area (the WCS origin follows the blank), and flag layers as **fixtures**: closed shapes on a fixture layer are clamps — drawn amber-dashed, never machined, with an optional clamp height — and the pre-flight check flags any move that would hit one |
| Tool library | Named tool definitions with diameter, V-bit angle, and feed/speed presets, with live search filtering and one-click import of manufacturer libraries in **Autodesk Fusion 360** (`.tools` / `.json`) format |
| Laser output | Switch the machine type to **laser** for fixed-Z beam output: vector **cut** (optional kerf compensation), vector **engrave**, and low-power **score/fold** lines, plus **area-fill engrave** (scan-line flood of closed shapes, counters left clear) and **greyscale raster engrave** of an imported image (sweeps the photo as scan rows, modulating beam power per pixel — darker = more power — with invert and overscan). Power (%) + pass count instead of spindle/Z. Pick a laser controller — GRBL/FluidNC (`M4` dynamic or `M3` constant), Marlin, Smoothieware, LinuxCNC (PWM spindle), or **Ruida DSP binary** (`.rd`, experimental — see [docs/ruida-dsp-export.md](docs/ruida-dsp-export.md)) — each an editable post in `src/cam/laserposts/` and `src/cam/dsp/`. Per-op air assist (M8/M9). Power and speed can live **on the layer** instead of on each toolpath, so the whole job is described by colour and built in one press — see [Laser jobs from layers](#laser-jobs-from-layers). A built-in **Material Test** generator sweeps power × speed across a labelled grid so you can dial in settings for a new material. Reuses the same geometry as milling; designed so waterjet/plasma can slot in later | A **rotary** laser (tumblers, bottles, pens, bats) is its own machine type — **Laser — Rotary (cylinder)** — which brings the cylinder stock model, the wrap hint and the carved-cylinder preview to the beam. It posts by **axis substitution**: the wrapped axis stays an ordinary linear word in surface millimetres and the program carries a banner stating what one revolution must measure (set the rotary's steps/mm from it), because GRBL — which drives most laser rotaries — has no 4th axis to send degrees to |
| G-code export | GRBL, LinuxCNC and Smoothieware post-processors (mill) / selectable laser controllers (laser); post per-operation or a ticked subset to one file; per-op coolant (`M7`/`M8`) and machine-wide custom start/end blocks; every `.nc` embeds a PrusaSlicer-compatible PNG thumbnail for OS file-browser previews |
| Pre-flight checks | Every export or send lints the posted program first and confirms before writing anything: rapids travelling sideways below the stock top, moves outside the stock while engaged, cuts below the stock bottom, straight plunges at cutting feed, a manual tool change with no pause, fixture/clamp collisions, and on laser jobs, bed perimeter overtravel and zero power/feed anomalies |
| Send G-code | Post the program straight to a running **gSender** or **ncSender** over its local API instead of downloading — including both sides of a two-sided job in sequence — or open it in **GEditor** ([editor.rapidcam.app](https://editor.rapidcam.app)) to read, edit and 3D-simulate it first |
| Cuts in the drawing | The finished part under the drawing itself: a slider brings in the stock with the cuts the toolpaths make (profile, pocket, engrave, v-carve, chamfer, drill, image relief + relief roughing, laser burn), and a right-button drag turns the drawing and the part together. All sheets of a nested job show at once, a two-sided job turns over to side B, and **rotary** stock rolls up into its bar. **Simulate** plays the cutting in order at ten times machine speed, with a time line, a toolpath list and the real cutter shapes. On the 2-D canvas, every operation's cutter path is drawn in its operation's colour — the offset side, lead-in arc, ramps and tabs — and the selected toolpath's path comes forward, its rapids dashed; toggle the overlay from **View ▸ Toolpaths**. |

> **Open vs. closed geometry:** Engrave cuts follow any path on its centreline, including standalone arcs and beziers (emitted as native `G2`/`G3` arcs where possible). Profile and pocket operations require *closed* geometry — a lone arc, line, open polyline, or bezier is skipped with an explanatory `; NOTE:` in the G-code rather than silently dropped. Combine segments into a closed loop (or use a closed polyline / region pick) to profile or pocket them.

### File I/O

- **Native project format** — JSON snapshot with full document state (undo history preserved across sessions); embeds used fonts and **image pixels** so a saved job reproduces (and cuts) identically on any machine
- **SVG import/export** — round-trips clean paths; exported SVG preserves layer colours
- **DXF import** — **File → Import DXF** reads LINE, CIRCLE, ARC, POINT, LWPOLYLINE and legacy POLYLINE (bulged segments become **true arcs**, not tessellation), SPLINE and ELLIPSE (tessellated), and INSERT block references with rotation/scale; honours `$INSUNITS` (inch files scale to mm automatically), and **asks which units a file that declares none is in** — showing the resulting size both ways — rather than assuming millimetres and landing an inch drawing 25.4× too small; anything unsupported is skipped with a summary rather than silently dropped
- **DXF export** — **File → Export DXF** writes true arcs, splines (béziers stay exact NURBS curves), closed polylines, and text as engraveable outline polylines, with layer names preserved — for handoff to LightBurn, QCAD, LibreCAD, Fusion, or a laser-cutting service
- **3-D model import** — **File → Import 3D Model (STL)…** rasterises a mesh into a height field to carve as a relief. An STL states no units and no up axis, so the dialog asks: millimetres or inches, which way is up (including *Z down* to carve the underside as a mould), and how finely to sample the detail. It can also trace the model's silhouette and add a tabbed Profile cutout to free the finished carving from the blank. Overhangs are filled in — a height field holds one Z per point — and the preview shows you where before you cut
- **Image import** — **File → Import Image…** places a photo (PNG/JPEG/…) on the canvas as a sized, movable raster for laser raster engraving or CNC relief carving (downscaled and stored greyscale), or traces its outlines into closed lines to pocket or cut out, at the real size and with clearance
- **Tool library import** — Import manufacturer and custom bit catalogs in **Autodesk Fusion 360** (`.tools` ZIP archives and `.json` files) directly in the Tool Library Manager via file picker or drag-and-drop. An interactive preview dialog provides live search, tool type filtering, auto sequential T-number allocation, and recommended feeds/speeds extraction
- **Version control** — `.rcam` is pretty-printed JSON that saves byte-identically when nothing changed, so git diffs show only real edits; a **merge driver** ([one 15 kB file, plain `node`](https://rcamhub.com/rcam-merge.mjs)) merges two people's edits by shape instead of by line, so both adding a shape is not a conflict — see **[docs/version-control.md](docs/version-control.md)**
- **Embedded G-code thumbnails** — exported `.nc` files carry a part preview that Windows Explorer (PowerToys / slicer shell handler), macOS Finder (Quick Look) and Linux file managers (Nautilus/Thunar) can show once a G-code thumbnailer is installed and associated with `.nc`

---

## Architecture

```
src/
├── app.ts              # Application shell — wires everything together
├── main.ts             # Entry point
├── style.css           # Dark-theme CSS
│
├── shell/              # Commands, clipboard, solve scheduling
├── i18n/               # Interface strings: en, de, es, fr, ja, zh
├── generators/         # Parametric generators (boxes, joints, gears, …)
│
├── core/               # Pure math utilities
│   ├── vec2.ts         # 2-D vector operations
│   ├── units.ts        # mm ↔ display-unit conversion
│   ├── expr.ts         # Variable expression evaluator
│   ├── transform.ts    # Translate / rotate / scale helpers
│   ├── fontManager.ts  # opentype.js wrapper
│   └── imageManager.ts # Imported raster images (greyscale, embedded in .rcam)
│
├── model/              # Document data model (no rendering, no DOM)
│   ├── document.ts     # CADDocument class — entities, constraints, dimensions, undo
│   ├── entities.ts     # Entity classes (Line, Circle, Arc, Polyline, …)
│   ├── constraints.ts  # Constraint definitions and residual functions
│   ├── dimensions.ts   # Dimension layout and residuals
│   ├── variables.ts    # Named variable evaluation
│   ├── patterns.ts     # PatternDef — linear & circular parametric patterns
│   └── history.ts      # Snapshot-based undo / redo
│
├── solver/             # Geometric constraint solver
│   ├── solver.ts       # Levenberg-Marquardt + DOF status computation
│   └── linalg.ts       # Gaussian elimination, RREF, matrixRank
│
├── view/               # Canvas rendering (no model mutation)
│   ├── renderer.ts     # Main draw loop — entities, dimensions, constraints
│   ├── viewport.ts     # World ↔ screen transform, zoom/pan
│   ├── colors.ts       # Central colour palette
│   ├── grid.ts         # Adaptive grid
│   ├── rotaryOverlay.ts # Rotary wrap hint (degree ruler, seams) as pure data
│   └── overlay.ts      # Transient visuals (snap, preview, selection rect)
│
├── input/              # User input
│   └── snapping.ts     # Snap engine (endpoints, midpoints, intersections, grid)
│
├── tools/              # One file per drawing/editing tool
│   ├── tool.ts         # Tool interface + ToolManager
│   ├── selectTool.ts
│   ├── lineTool.ts     # … (one file per tool)
│   └── icons.ts        # Inline SVG icons (24×24)
│
├── ui/                 # UI panels — toolbar, bars, dialogs
│   ├── toolPalette.ts
│   ├── constraintBar.ts
│   ├── camBar.ts          # Toolpath list + Add/Edit Toolpath form
│   ├── camBarHelpers.ts   # Pure CAM helpers (op matching, region seeding)
│   ├── statusBar.ts
│   └── …
│
├── cam/                # CAM operations
│   ├── types.ts        # CamOperation, ToolDef
│   ├── clearing.ts     # Contour-parallel (offset) pocket clearing
│   ├── pocket.ts       # Raster (zig-zag) pocket scanline
│   ├── loops.ts        # Closed-loop detection (lines/arcs/beziers → polygons)
│   ├── regions.ts      # Flood-fill region picking (Clipper2 booleans)
│   ├── offset.ts       # Contour offsetting (via Clipper2)
│   ├── vcarve.ts       # V-carve offset-peeling solver (variable depth)
│   ├── rasterEngrave.ts # Image → scan-line level grid (laser raster + mill relief)
│   ├── arcfit.ts       # Arc-fit profile polylines → G2/G3
│   ├── tabs.ts         # Tab/bridge insertion
│   ├── gcode.ts        # G-code builder (mill; dispatches to laser by machineKind)
│   ├── lasergcode.ts   # Laser/fixed-Z beam G-code
│   ├── laser/          # Pure laser geometry & safety linter
│   │   ├── laserGeometry.ts # Shared 2D toolpath extraction & flat preview segments
│   │   └── laserLinter.ts   # Laser pre-flight safety checks (bed bounds, power/feed)
│   ├── dsp/            # Standalone DSP binary controllers
│   │   └── ruida/      # Ruida DSP (.rd) encoder, decoder, scramble & post [EXPERIMENTAL]
│   ├── laserposts/     # Per-controller laser post-processors (GRBL M4/M3, Marlin, Smoothie, LinuxCNC, Ruida)
│   ├── klein.ts        # Rotary/4th-axis wrap (flat program → A/B degrees, G93)
│   ├── flip.ts         # Two-sided machining (mirrored side-B program, dowel pins)
│   ├── lint.ts         # Pre-flight G-code checks (gates export)
│   ├── fixtures.ts     # Fixture-layer footprints for the clamp-collision check
│   ├── stockRasterizer.ts # Height-field stock sim for the cuts in the drawing
│   ├── toolLibrary.ts
│   └── postprocessors/ # GRBL, LinuxCNC, Smoothieware
│
└── io/                 # File I/O
    ├── fileio.ts
    ├── svgImport.ts
    ├── svgExport.ts
    ├── dxfImport.ts    # ASCII DXF parser (bulges → true arcs, blocks, NURBS splines)
    ├── dxfExport.ts    # Minimal AC1015 writer (arcs, splines, text outlines)
    ├── gsender.ts      # "Send to gSender" handoff (POST to its local API)
    ├── ncsender.ts     # "Send to ncSender" handoff (POST to its local API)
    ├── geditor.ts      # "Open in GEditor" handoff (window handshake, editor.rapidcam.app)
    ├── examples.ts     # Bundled example projects (inlined from examples/)
    └── projectManager.ts
```

**Coordinate system:** All geometry is stored in millimetres with Y-up (standard mathematical convention). The renderer flips Y when converting to screen space.

**Internal units:** The solver and all constraint residuals always work in mm. Display units (mm / inch) are applied only at the UI layer.

---

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) 22 or newer
- npm (bundled with Node)

### Install and run

```bash
git clone https://github.com/jennib/rapidcam.git
cd rapidcam
npm install
npm run dev        # starts Vite dev server at http://localhost:5173
```

### Other scripts

```bash
npm run typecheck  # TypeScript type check (no emit)
npm test           # run all tests via vitest
npm run build      # type check + Vite production build → dist/
npm run preview    # serve the dist/ build locally
npm run validate   # lint + type check + tests + production build
npm run test:e2e   # Playwright browser tests (not part of validate)
npm run desktop    # build, then run it in the Electron desktop shell
```

---

## File format

Projects are saved as `.rcam` files — plain JSON, all lengths in millimetres,
Y-up. The current format is **version 3** (version-1 and version-2 files open and
are upgraded automatically). It's documented for external tooling:

- [`docs/rcam-format-v3.md`](docs/rcam-format-v3.md) — authoring guide (entity
  point-key vocabularies, constraint/dimension semantics, CAM operations, gotchas).
- [`public/schema/rcam-v3.schema.json`](public/schema/rcam-v3.schema.json) — machine-readable
  JSON Schema (draft 2020-12) for validating generated files. Published at its
  canonical URL **https://rcamhub.com/schema/rcam-v3.schema.json**.
- [`rcam-format`](https://github.com/jennib/rcamhub-rcam-format) — the public, permissively-licensed
  mirror of the format (schema, guide, and examples are CC0-1.0; the merge driver is MIT),
  published automatically from this repository on every passing build.

Both are kept honest by a drift-guard test that validates every bundled
[example](examples/) against the schema (`npm test -- rcam-schema`).

### Keeping designs in git

`.rcam` files diff and merge properly. Saving a design you have not changed
produces the same bytes, so a diff shows only what you edited — and the merge
driver reconciles two people's work by **shape rather than by line**, which git
cannot do on its own (two people each adding a shape both append to the same
lines and conflict every time, on edits that do not overlap at all).

```sh
curl -O https://rcamhub.com/rcam-merge.mjs

git config merge.rcam.name "RapidCAM .rcam merge"
git config merge.rcam.driver "node /full/path/to/rcam-merge.mjs %O %A %B"
echo "*.rcam merge=rcam" >> .gitattributes
```

One dependency-free file, run by plain `node` — no checkout of this repository
needed. It conflicts only where both sides changed the same thing, and it names
a shape that has fallen out of a toolpath, block or pattern, which would
otherwise be drawn and silently not cut.
[`docs/version-control.md`](docs/version-control.md) has the measured behaviour
of each case, and the fuller merge available with the repo checked out.

---

## AI integration

The `.rcam` format is designed so LLMs can author real, machinable designs,
and RapidCAM meets them at every level — full details, tool references, and
authoring tips in **[docs/ai-integration.md](docs/ai-integration.md)**:

- **In the app** — **AI Assistant** (top bar) copies a self-contained prompt
  (your machine, stock, tool library, and the full format guide) into any AI
  chat, then checks the pasted result end-to-end — schema, loader, references,
  constraint solve, work-area bounds, and a G-code dry-run that catches
  operations that would cut nothing and runs the pre-flight lint
  (out-of-bounds toolpaths, over-deep cuts, fast plunges, missing tool-change
  pauses) on the real machine program(s), reported as warnings. Failures
  become a one-click **error report** you paste back so the AI fixes its own
  file; a successful import is undoable (Ctrl+Z). Files opened from disk
  (**File ▸ Open**) get the same review — issues appear in a dialog with the
  same copyable report.
- **For web-connected AIs** — hand any agent the single URL
  [`https://rcamhub.com/llms.txt`](public/llms.txt): it indexes the format
  guide, schema, examples, and AI guide at stable URLs. (The app homepage's
  HTML also points AI readers there, so agents find it on their own.)
- **Headless CLI** — `npm run cli -- validate|post|render|open|decode`
  runs the same pipeline from a script or agent, including PNG rendering via
  headless Chromium, `open`, which delivers a validated design straight
  into the user's browser via a share link, and `decode`, which turns a
  copied share link back into `.rcam` JSON so an agent can read and modify
  the user's current design.
- **MCP server** — `claude mcp add rapidcam -- npx tsx mcp/server.ts` gives
  MCP clients (Claude Code, Claude Desktop, …) the full author → validate →
  post → *look at a render* → *open in the user's browser* loop as tools.

---

## Privacy & analytics

RapidCAM collects usage analytics and crash reports (via PostHog) to help guide development. They are **on by default**, with no banner, and can be turned off:

- Turn them off at any time from **Help → Privacy & Analytics**; it takes effect immediately and is stored locally (`rcam:analytics-consent` = `denied`).
- Browsers with **Do Not Track** enabled are never tracked.
- Analytics records coarse interaction events (e.g. "tool activated", "g-code generated") and crash reports. Your G-code and project files never leave the browser.
- On a later visit after an export, RapidCAM may ask whether the part came out right. The answer is sent with the analytics, along with the kinds of toolpath and machine, never the drawing or its name. With analytics off it does not ask.
- **Session replay is a separate, opt-in-only choice**, off unless you tick it in **Help → Privacy & Analytics**. Because the drawing lives in a `<canvas>`, replay captures the **pixels of your on-screen drawing** (throttled, low-quality) so geometry is visible in replays. It's stored separately (`rcam:analytics-replay-consent`) and is never on just because analytics is.

The full policy is at [rapidcam.app/privacy.html](https://rapidcam.app/privacy.html).

A local development build collects nothing unless a PostHog key is configured.

---

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and code conventions.

---

## License

RapidCAM is **proprietary software**. Copyright (c) 2026 Tutti Studios, all rights reserved.

Access to this source code does not grant a licence to use, copy, modify, redistribute, or host it. Use of the hosted app at [rapidcam.app](https://rapidcam.app) is governed by that service's terms.

Licensing enquiries are welcome — contact the author.

See [LICENSE](LICENSE) for the full text.
