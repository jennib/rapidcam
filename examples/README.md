# Example projects

Sample `.rcam` projects to help you learn RapidCAM. Open one from the **Examples**
section of the welcome screen, or via **File → Examples** (or drag a file onto the
canvas), then try editing the dimensions. They're arranged as a progression — start
at the top and work down.

> Writing `.rcam` files by hand or with tooling? These files are the canonical,
> schema-tested references for the v2 format. See the
> [format authoring guide](../docs/rcam-format-v3.md) and
> [JSON Schema](../public/schema/rcam-v3.schema.json).

### Tier 1 — first contact (drawing + dimensions)

| File | What it shows |
|------|---------------|
| [keychain-tag.rcam](keychain-tag.rcam) | The smallest complete part: a tag body, a keyring hole, and editable **text**. Double-click the text to type a name; double-click the **Ø6** to resize the hole. Introduces the text tool and driving dimensions. |
| [mounting-plate.rcam](mounting-plate.rcam) | A fully-constrained 120 × 80 mm plate with four Ø8 corner holes. Double-click the **120** / **80** dimension and the holes track their corners; double-click the **Ø8** and all four holes resize together. |

### Tier 2 — constraints, variables & patterns

| File | What it shows |
|------|---------------|
| [bracket.rcam](bracket.rcam) | An L-shaped profile driven entirely to **"Fully constrained"** with per-segment horizontal/vertical constraints and four dimensions. Edit any dimension and the whole outline reflows while staying square. |
| [bolt-circle.rcam](bolt-circle.rcam) | A 6-hole bolt flange driven by **variables**. The Variables panel defines `pcd` (pitch-circle diameter) and `holeDia`; the source hole's position and size reference them. The other five holes are a **circular pattern**. Change `pcd` in the Variables panel and the bolt circle re-spreads automatically (the pattern follows its variable-driven source). The green hole is the parametric master; the blue ones are pattern copies (regenerated geometry, not constraint-solved — so they read as under-defined, which is expected). |

| [parametric-box.rcam](parametric-box.rcam) | A flat-pack box's three panels, resized together by **variables**. Shows the three parametric channels and how they differ: a **dimension with an `expr`** drives a measurement that is not a scalar DOF (a rectangle's width and height are exactly that); a **`ScalarBinding`** drives a true scalar DOF and draws nothing on the canvas, so one `cornerR` variable rounds all three panels at once; and **`stock`** is a built-in rather than a declared variable, so the end panel's `boxD - 2 * stock` follows the material thickness set in Settings, and the profile's depth (`-(stock + 0.5)`, a `paramExprs` binding) follows it too, so the cut still goes all the way through. Butt-jointed, not finger-jointed, on purpose — fingers cannot be parametric in a static file (the count changes the vertex count), and the panels are stacked in a column so raising `boxW` grows them into empty space instead of into each other. |

### Bonus — the RapidCAM mark

| File | What it shows |
|------|---------------|
| [rcam-logo.rcam](rcam-logo.rcam) | The app's own logo, drawn as a real sketch: a ring with crosshair centrelines, a bezier "tool arc" ending in a node, a centre hub, and a dashed **construction** inner ring. Fully constrained — the rings are pinned concentric and driven by three **diameter** dimensions; double-click **Ø120** and the whole mark scales. A small tour of beziers, construction geometry, and `concentric` / `fixed` constraints. |

### Tier 3 — full CAM pipeline (draw → G-code)

| File | What it shows |
|------|---------------|
| [mounting-plate-cam.rcam](mounting-plate-cam.rcam) | The mounting plate with two ready-to-run toolpaths — drill the holes, profile-cut the outline with tabs. |
| [enclosure-lid.rcam](enclosure-lid.rcam) | A pocketed lid: a **contour-parallel pocket** (`pocketStrategy: "offset"`) clears a recess around a central boss, which the pocket treats as an **island** and goes around rather than cutting. Then a tabbed profile takes the outline out. The pocket names its face by the loops that ENCLOSE it rather than by coordinates, so it survives a reflow: edit the **120** and the recess grows with the lid, keeping its 15 mm wall, and the toolpath follows. |
| [round-bar-center-finder.rcam](round-bar-center-finder.rcam) | A **round-bar center finder**, after the printed ones: a plate with a 90° corner and a **lip** along each of the two edges that meet there. The plate lies on the end of the bar and the lips hang down and hug its side. A circle tangent to both faces of a right-angle corner has its center on the corner's bisector, so a slot cut along the bisector shows a scribe where a line through the center runs; move the tool round the bar, scribe again, and the two lines cross at the center. Cut from sheet, the lips are a second part, an L-shaped **fence** glued under the plate, so there are two outlines on the sheet. **Two variables, `barMax` and `barMin`, size everything**: the slot starts at the smallest bar's center and ends past the largest bar's far side, the lips run past the largest bar's contact point, and the derived variables follow in dependency order. Every 45° offset is a pair of equal horizontal and vertical dimensions, which are linear; a `perpendicular` constraint failed to converge on some edits. The fence is placed from the plate, so raising `barMax` grows both parts into empty sheet. Four ⌀1.5 **pin holes** register the two parts for gluing: one in each lip of the fence and the matching spot in the plate, each placed from its own part's corner by the same two variables (`pinX`, `pinY`), so they coincide when the fence is flush; pin them with wire or brads while the glue sets. A ⌀1.5 drill takes them first, then a ⌀1.5 cutter clears the slot, which is a pocket named by the loop that encloses it, then a ⌀3 cutter profiles the plate and the fence, outlines last because an outline frees a part. Keep `barMax` at 20 or more, or the tail's length formula goes negative, and `lipW` at 3 or more so the pin holes stay inside the lip. |
| [clamped-toolplate.rcam](clamped-toolplate.rcam) | A 25 mm plate **held down by two clamps** while a deep pocket is cleared. Four things live only here. The blank is a positioned **`stockRect`** inside a larger work area, so there is bed outside the material for the clamps to sit on. The clamps are a real **generator feature** (`runGenerator` with the `clamp` generator, the same call the Insert dialog makes), so the file carries a `FeatureInstance`, a `GroupDef` and a `keyIds` map — select one and the app offers to edit it. They land on a layer flagged **`fixture: true`**, which makes pre-flight treat them as keep-outs rather than as things to cut; drag one over the pocket and `machined-fixture` reports an error. And the pocket is the only bundled use of **`pocketStrategy: "adaptive"`** — 14 mm deep with a ⌀6 cutter is exactly where contour-parallel loading spikes, so the trochoidal path earns the extra travel. Note `safeZ` is 25, not 5: it has to clear the **fixtures**, not the stock. The plate is never cut free — it stays clamped, which is why there is no profile and no tab. |
| [nested-sheet.rcam](nested-sheet.rcam) | **Six parts nested on one sheet**, and the file about ORDER. Every hole is bored while its part is still attached — cut the outline first and the bore is located against something floating on its tabs, which `cut-free-before-finish` reports as an error. All six outlines are profiled LAST in one operation: one tool change instead of six, and the sheet stays rigid as long as possible. Every part keeps four tabs, sized from the material (2 mm of a 12 mm sheet), not from a constant. The nest comes from a row/column layout rather than twelve typed coordinates, so the 8 mm **gap is a parameter** — it has to clear the ⌀3 cutter, and tightening it fires `profile-collision`. Deliberately not common-line cut: RapidCAM has no such mode, and an example must not imply a feature that does not exist. |
| [flip-spacer-block.rcam](flip-spacer-block.rcam) | The only example machined on **both faces** — two setups, and `generateFlipPrograms` posts **two programs**. `doc.flip` sets the mirror axis; every op carries `face: "top"` or `"bottom"`, and bottom ops are mirrored through the axis so features line up through the part. **Registration pins** bore through the stock into the spoilboard at the end of the first program; the operator drops dowels in and flips the blank onto them. The pin set must be **invariant under the mirror** or the holes miss the dowels — `validateFlip` refuses an asymmetric set, and these come from the app's own `defaultPins`, with the inset set to 6 mm so the holes stay in the waste: the default 15 mm would put them inside this part, which leaves only 12 mm of blank round it. The outline is cut last, from the second setup: a part released in setup one cannot be flipped and relocated. Note the part is smaller than the blank, because an outside profile walks a tool radius beyond the outline. |
| [block-hole-pattern.rcam](block-hole-pattern.rcam) | One **block definition placed four times**. A block is not a copy: the four mounting feet are instances naming one `BlockDefinition`, so editing the definition changes all four — the reason CAD has blocks at all. **`rigid: true`** is a solver property, not styling: the degrees of freedom belong to the block as a whole (to the outermost frozen ancestor), so an instance is positioned by a single constraint on its origin rather than by constraining every member. Each foot carries an anti-rotation dowel offset from its bore, so the block is **not rotationally symmetric** and the `angle` on each instance does visible work — every dowel points in toward the plate centre. Two drill ops, one per hole size, because a drill cuts the hole it is. |
| [finger-joint-drawer.rcam](finger-joint-drawer.rcam) | A **kitchen drawer box** for a 24 in base cabinet at counter depth behind a 6 in front: 21½ × 21 × 5 in, five panels cut from a 48 × 24 half sheet of ½ in ply. The joints are made with the **Finger Joint** tool and stay **live**: eight `fingerJoints` join every wall to the bottom (walls fingered, bottom slotted) and each wall to the next round the box. `boxW`, `boxD` and `boxH` drive the panels, and the walls are chained off the bottom `partGap` apart, so a new size re-cuts every joint and slides the walls clear. The depth follows the sheet thickness (`depthFromSheet`): measure the ply, enter it, and the fingers fit. Dog-bone relief is sized for the ¼ in cutter, and border + gap (1¼ in) is over the stock thickness so the fingers of two joints never meet at a corner. `test/fingerJointDrawerExample.test.ts` folds the shipped panels into the box and checks that they close. |
| [box-joint-tab-slot.rcam](box-joint-tab-slot.rcam) | A **box-joint (finger-joint) panel**: a single closed polyline whose top edge alternates tabs and slots, with a tabbed profile cut ready to run. Shows how interlocking tab/slot geometry is represented — the fingers are explicit polyline vertices (a `.rcam` file is a static snapshot, so the count is fixed; to vary it, draw one finger and use the **Linear Pattern** tool, or edit the points). For joints that stay live between two panels, use the **Finger Joint** tool: see `finger-joint-drawer.rcam`. |
| [vcarve-sign.rcam](vcarve-sign.rcam) | A carved wooden sign: **V-carve** lettering (offset-peeled with a 60° v-bit), a v-bit **chamfer** around the board edge, and a tabbed profile cut. The v-carve and chamfer ops share one v-bit through the file's **tool library** (`tools` + `toolId`), so retuning the bit's feeds in one place updates both. |
| [inlay-coaster.rcam](inlay-coaster.rcam) | A **V-carve inlay**: one toolpath, two boards. "OAK" is cut as a V-pocket in board A, and again in board B with the field around it cleared so the letters stand proud on V-flanks — saw the plug off, flip it, glue it in. Export posts **both programs as two files in a zip**. The three numbers that make it seat are the point: **glue gap** 0.25mm narrows the plug at every depth so there is somewhere for the glue to go, **saw allowance** 1.5mm deepens the *male only* so there is stock to plane flush, and **inlay margin** 10mm sets how much field the male clears. The "O" is deliberate — its counter has to survive on the male as standing material. |
| [relief-medallion.rcam](relief-medallion.rcam) | A **3-D relief** carved from a **height map** — the same path an imported STL takes, since an STL is rasterised to exactly this. Stored as **one job in two operations**: a ⌀6 end mill roughs the 12mm of relief in flat Z-levels down to a 0.4mm finish allowance, then a ⌀6 ball nose skims the surface on 0.6mm rows (10% of the cutter, the spacing the toolpath dialog itself seeds), with **Contour the steep areas** on to cut the vertical outer wall a raster pass would smear. The cabochon is generated, not scanned (see `scripts/build-relief-medallion.ts`), so the shape is eight numbers you can edit rather than a blob. |
| [surfaced-sign-blank.rcam](surfaced-sign-blank.rcam) | **Facing**, in the workflow it belongs to: a rough-sawn 200 × 120 board is skimmed flat, then a 160 × 90 sign blank is cut out of it. Facing is the one operation that selects **nothing** — it takes its extent from the **blank** (`stockRect`, drawn inside the sheet), so there is no geometry to pick and picking some would not change where it cuts. Note the profile's **Start depth** of 1mm: both depths are measured from the *original* top, so the cut has to be told the first millimetre is already gone. Without it, pre-flight reports `air-cut` and the cutter plunges through the air the skim removed. |

### Tier 4 — other machine kinds (laser, rotary & tufting)

| File | What it shows |
|------|---------------|
| [laser-coaster.rcam](laser-coaster.rcam) | A drink coaster for a **laser** (`machineKind: "laser"`): two decorative rings traced as outline engraves, **area-fill** lettering (`laserFill` with overscan so edges don't over-burn), and a final through-cut with **kerf compensation** and air assist. Engraves run before the cut so the part can't shift mid-job. |
| [round-bar-center-finder-laser.rcam](round-bar-center-finder-laser.rcam) | The same two parts for a **laser**. A document has one machine kind, so the mill and laser versions are two files built from one sketch (`scripts/build-round-bar-center-finder.ts`) and cannot drift into different parts. One `cut` layer carries the beam recipe, and its 0.2 mm kerf puts the path half a kerf outside each outline and half a kerf inside the slot, so the lips' faces and the slot land on the drawn lines. The pin holes and the slot are cut first and the outlines last, because a severed part is loose on the bed. |
| [fold-tray.rcam](fold-tray.rcam) | A **score/fold** job: the net of a 80 × 60 × 25 mm tray in 1.5 mm card. The four base edges are **scored** — a fast, low-power pass (22%) that marks a bend line without cutting through — and the 12-vertex outline is then **cut** at 95%. Same machine, same file, two powers, and the part is useless without both. The score runs **first**: once the outline is severed the net is loose on the bed, and scoring a part that has already shifted is scrap. |
| [rotary-spiral-dowel.rcam](rotary-spiral-dowel.rcam) | A Ø30 × 150 mm dowel on a **rotary 4th axis** (`machineKind: "mill-rotary"`). The canvas is the *unrolled* cylinder surface (150 × π·30 mm): the two straight lines spanning the full wrapped height become **rings** around the dowel, the diagonals become one-turn **helical flutes**, and the text engraves along the axis. At export the flat program wraps — Y is posted as A-axis degrees. Touch Z off the **top of the cylinder**. |
| [tumbler-wrap.rcam](tumbler-wrap.rcam) | A Ø80 × 120 mm tumbler on a **rotary laser** (`machineKind: "laser-rotary"`) — the beam head on cylinder stock. Same unrolled canvas as the dowel (120 × π·80 mm), but the wrapped axis is **substituted, not wrapped**: it posts as ordinary `Y` in *surface millimetres* and the program's banner states what one revolution must measure, because GRBL (which drives most laser rotaries) has no 4th axis. The two lines spanning the full wrapped height are **rings**; twelve ticks sit every 30° of rotation (spacing = circumference ÷ 12); the name is rotated a quarter turn so it reads **around** the tumbler, and is **fill-engraved**. Built by [`scripts/build-tumbler-wrap.ts`](../scripts/build-tumbler-wrap.ts) so the canvas lock and the lettering's centring come from the real geometry and font metrics. |
| [tufted-door-mat.rcam](tufted-door-mat.rcam) | A HELLO door mat for a **tufting gun** (`machineKind: "tufting"`). Each yarn is one toolpath on its own layer: the yellow lettering is a **Tuft fill**, the blue background is a Tuft fill that names the mat *and* the lettering so the letters stay open, and a grey **Tuft line** tufts the border — the background's own outline is switched off so that edge is not tufted twice. The program stops to change yarn before the second and third toolpaths, and is posted **mirrored**, because a rug is tufted from its back. Built by [`scripts/build-tufted-door-mat.ts`](../scripts/build-tufted-door-mat.ts). |

## mounting-plate.rcam — guided tour

A first-contact example for the parametric workflow:

- **Rectangle** plate, pinned at its bottom-left corner and sized by a horizontal
  (120 mm) and vertical (80 mm) **driving dimension**.
- **Construction centrelines** (dashed) held at the plate centre by midpoint
  constraints, so they re-centre whenever the plate is resized.
- **Four corner holes**, all kept equal in size by `equal` constraints and mirrored
  across the centrelines by `symmetric` constraints. Only one hole is positioned
  directly (15 mm in from the bottom-left corner); the other three follow.
- A **diameter dimension** (Ø8) drives every hole through the equal constraints.

The sketch reports **"Fully constrained"** in the status bar — every entity is
green. Try double-clicking any dimension value: the geometry reflows instantly
while the design intent (centred pattern, equal holes, fixed corner inset) is
preserved.

## mounting-plate-cam.rcam — adding toolpaths

This is the same sketch as above, plus two ready-to-run operations so you can
take it all the way to G-code:

1. **Drill holes** (T1, Ø8 drill) — plunges at each of the four hole centres.
2. **Profile outline** (T2, Ø6 end mill) — contours the outside of the plate in
   multiple depth passes, with an arc lead-in/out and four **tabs** so the part
   stays attached to the stock until you're done.

The outline cuts to Z−11 — 1 mm past the 10 mm stock for clean breakthrough into the
spoilboard, which is the overcut the pre-flight check allows before it warns. The holes
have **Drill tip through bottom** on: they are full width right through the stock, and
the drill's point goes 2.4 mm into the spoilboard. The plate sits inside a 170 × 130 mm stock so the outside profile has
room to run. Edit the geometry and the toolpaths follow it; hit **Generate
G-code** to export. The post-processor is NOT part of the file — it is a machine
setting of yours (Settings › Machine), which is why the same design runs on
whatever controller you own.

> **⚠️ Feeds & speeds are example values, not a recipe.** They're set as
> conservative starting points for **plywood or MDF on a small hobby router**
> (Ø6 end mill: 900 mm/min, 250 mm/min plunge, 2 mm per pass, 18 000 rpm;
> Ø8 drill: 120 mm/min plunge, 6 000 rpm). **Always tune them for your own
> material, tooling, and machine before cutting** — and check that Z−11 into the
> spoilboard, the chosen WCS origin, and the manual tool change all match your
> setup.

