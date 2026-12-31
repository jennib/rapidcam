import type { Unit } from "../core/units";
import type { Vec2 } from "../core/vec2";
import type { EntityId } from "../model/entities";
import type { DitherMode } from "./dither";

export type CAMOpType =
  | "profile"
  | "engrave"
  | "drill"
  | "pocket"
  | "chamfer"
  | "vcarve"
  | "inlay"
  | "relief-rough"
  | "score"
  | "face"
  | "tuft-line"
  | "tuft-fill"
  | "drag-knife"
  | "thread";

/**
 * Where a profile's cutter runs: outside the line, inside it, or centred on it.
 * Widening this from two values to three was a silent migration for every
 * `side === "outside" ? … : …` written when there were two — each one read
 * "on" as "inside". They were all re-read when "on" arrived; see
 * test/profileOnLine.test.ts for the ones that would cut wrong.
 */
export type ProfileSide = "outside" | "inside" | "on";

/** Which side of the contour a chamfer's bevel sits on ("on" = centred on the edge). */
export type ChamferSide = "on" | "outside" | "inside";

export type ToolType =
  | "end-mill"
  | "ball-nose"
  | "v-bit"
  | "drill"
  | "tapered-ball-nose"
  | "thread-mill";

/** Coolant mode emitted around an operation: off (none), mist (M7), or flood (M8). M9 turns it off. */
export type CoolantMode = "off" | "mist" | "flood";

/**
 * A cutting tool. Geometry fields vary by `toolType`; the V-bit is the one
 * worth a picture, because `diameter` and `tipDiameter` measure OPPOSITE ends
 * and are easy to confuse:
 *
 *        diameter Ø  (cutting/major diameter — the WIDEST part, at the
 *        |<------->|  top of the flutes; this is the conventional "size")
 *   ─────┴─────────┴─────   top of cutting flutes
 *         \       /
 *          \ vAngle (the INCLUDED angle across the point, e.g. 60° — not
 *           \  ↕  /   the half-angle; code halves it as vAngle/2)
 *            \   /
 *           ┌─┴─┐
 *           tipDiameter  (the small flat at the POINT; 0 = perfectly sharp)
 *
 * end-mill: flat, `diameter` only. ball-nose: round tip, radius = `diameter`/2.
 * drill: `diameter` + `tipAngle` (conical point, e.g. 118°). tapered-ball-nose:
 * a cone (half of `vAngle`) with a SPHERICAL tip of `tipDiameter` — the
 * CompositeCutter shape opencamlib models, where the narrow end is a ball, not a flat.
 * thread-mill: one 60° tooth, `diameter` across, on a thinner neck. See cam/thread.ts.
 */
export interface ToolDef {
  id: string;
  name: string;
  /**
   * The T-number this tool is loaded as. It is the T-word the post emits, which
   * on GRBL, LinuxCNC and Mach3 indexes the controller's TOOL TABLE (length and
   * diameter offsets); on an ATC machine that same index also picks the pocket.
   * So it is a property of the physical cutter, not of any one job — which is
   * why it lives here and not only on the operation.
   *
   * Optional, and deliberately not defaulted: a bit you own but have not
   * assigned a slot to is a real state, and a number nobody chose is worse than
   * none, because the post emits a tool change only where the number CHANGES.
   * Two tools sharing one is the failure `checkToolNumberCollision` exists to
   * catch; `duplicateToolNumbers` catches it a step earlier, in the library.
   *
   * Seeds `CAMOperation.toolNumber` when the tool is loaded into an operation.
   * The operation owns it from there — {@link resolveOpTool} pointedly does not
   * override it — so a `toolNumber` bound to an expression through `OP_PARAMS`
   * keeps its binding.
   *
   * A seed, not a link, and that holds in BOTH directions: renumbering a job
   * never edits the library, and renumbering here never renumbers an operation
   * that already uses this tool. What a saved file posts is fixed at the moment
   * the tool was loaded, which is the intended behaviour and is driven by a test
   * (`test/toolNumbers.test.ts`) rather than only asserted here.
   */
  number?: number;
  toolType: ToolType;
  diameter: number; // mm — cutting/major diameter (widest part; see diagram above)
  vAngle?: number; // V-bit included angle (total, not half), degrees
  tipDiameter?: number; // V-bit flat tip / tapered ball-nose ball tip diameter, mm (0 = sharp); the narrow end, ≠ diameter
  tipAngle?: number; // Drill tip angle, degrees
  /** Thread mill: width of the flat at the tooth's tip, mm (0 = comes to a point). */
  tipFlat?: number;
  /** Thread mill: the thinner neck behind the tooth, mm across. */
  neckDiameter?: number;
  /** Thread mill: how deep its end can go before the shank reaches the surface, mm. */
  reach?: number;
  feedrate: number; // mm/min
  plungeRate: number; // mm/min
  spindleSpeed: number; // rpm
  safeZ: number; // mm
  /**
   * Pass depth for this cutter, mm, or absent. A SEED, like `number`: loading
   * the tool into an operation sets that operation's `stepdown` (unless it is
   * bound to a formula), and the operation owns it from there —
   * {@link resolveOpTool} does not override it. Absent leaves the operation's
   * step down as it was.
   */
  stepdown?: number;
  /**
   * How many cutting edges the bit has, or absent when nobody has said. Read by
   * the published-numbers lookup (`cam/materials.ts`), which gives an end mill
   * its material's numbers only when this is known: a single-flute bit on the
   * two-flute row takes twice the chip it was tested at.
   */
  flutes?: number;
  /**
   * The unit this tool is conventionally entered and displayed in ("mm" or
   * "in") — a 1/4" end mill is "in", a 3mm ball nose is "mm". Display/entry
   * hint ONLY: every numeric field above is always stored in millimetres.
   */
  unit?: Unit;
}

export type LeadType = "none" | "linear" | "arc";

export interface LeadDef {
  type: LeadType;
  length: number; // mm
}

export interface TabDef {
  enabled: boolean;
  /**
   * How tab quantity is set. "count" (default) places `count` tabs evenly;
   * "spacing" places one roughly every `spacing` mm of perimeter (so a longer
   * contour automatically gets more tabs).
   */
  strategy?: "count" | "spacing";
  count: number; // tabs distributed evenly around the path ("count" strategy)
  spacing?: number; // mm between tabs along the perimeter ("spacing" strategy)
  /**
   * mm — arc-length of the SPAN the toolpath rides over at tab height, which is
   * not the tab you get: the cutter sweeps its radius into each end of the span,
   * so `width - diameter` survives. Must be wider than the tool or nothing is
   * left standing at all. See {@link ../cam/tabs.standingTabWidth}, which owns
   * that correction, and `tabWidthFor`, which is the only way to pick a default.
   */
  width: number;
  height: number; // mm — material left standing above the cut floor
  /**
   * Cut the tabs off on the machine: after the laps that leave them, one more
   * lap at full depth runs round the outline without lifting, and cuts through
   * each tab as it reaches it, in slices no deeper than `stepdown`. With a
   * finishing pass on, the finishing lap is that lap. The tabs hold the part
   * through every pass that needs them; the part comes free on this last one,
   * so it has to be held some other way (screws, tape, a vacuum table).
   * Omitted/false = the tabs stay, as before.
   */
  removePass?: boolean;
}

/**
 * Laser profile (cut) only: leave short beam-off gaps along the cut instead of
 * severing it continuously — dashed/perforated lines for a tear-away sheet, or
 * small uncut bridges holding a freed piece in place until it's snapped out.
 *
 * The same idea as {@link TabDef} — evenly-spaced or per-spacing regions around
 * a closed path — but a beam has no Z to lift over a bridge the way a mill tool
 * does, so the region is simply never cut. That also means it needs none of
 * `TabDef.width`'s cutter-radius correction: a beam has no radius to sweep into
 * the gap, so the `gapWidth` asked for is the gap (and the bridge) actually
 * left, unlike a mill tab's `width` (see {@link ../cam/tabs.standingTabWidth}).
 */
export interface PerforateDef {
  enabled: boolean;
  /** Same meaning as {@link TabDef.strategy}. */
  strategy?: "count" | "spacing";
  count: number; // gaps distributed evenly around the path ("count" strategy)
  spacing?: number; // mm between gaps along the perimeter ("spacing" strategy)
  gapWidth: number; // mm — arc-length of each beam-off gap
}

/**
 * A parametric reference to one enclosed region (pocket face), resolved against
 * live geometry at toolpath time so it survives constraint-driven reflow.
 *
 * A face in the planar arrangement of closed loops is uniquely identified by the
 * set of loops that *contain* it (it lies inside exactly these, outside all
 * others). We store each containing loop by the entity ids whose geometry forms
 * it — ids are stable across reflow, coordinates are not. At toolpath time the
 * loops are rebuilt from current geometry, matched back by id-set, and the face
 * (with any enclosed loops as islands) is recomputed fresh. If a referenced loop
 * no longer exists, the reference fails loudly rather than cutting the wrong area.
 */
export interface RegionRef {
  /**
   * Entity-id sets of the loops enclosing the region; one inner array per loop.
   *
   * An entity that forms SEVERAL disjoint loops — text, whose every letter and
   * counter comes from one TextEntity — names one of them with an `"ent7#2"`
   * suffix (see {@link regionRefSubId}); a bare id is the whole entity's single
   * loop, as before.
   */
  containingLoops: EntityId[][];
}

/**
 * Name one loop of an entity that forms several (a text glyph contour). The
 * suffix lives only inside a {@link RegionRef}: `RegionLoop.ids` stays real
 * entity ids, so everything that looks an entity up by loop id is unaffected.
 *
 * `sub` is the contour's own geometry (see `loops.ts` `contourKey`), never an
 * ordinal — an ordinal shifts when an earlier character changes and the shifted
 * ref still matches, moving the cut to a different letter without saying so.
 */
export const regionRefSubId = (id: EntityId, sub: string): string => `${id}#${sub}`;

/**
 * The entity a region-ref id names, with any {@link regionRefSubId} suffix
 * removed. Ids loaded from a file are arbitrary strings, so one could itself
 * end in "#3"; callers must therefore try the id EXACTLY first and fall back to
 * this, never decode blind. Resolution never decodes at all — it compares
 * encoded keys — so a collision can at worst miss an association, never resolve
 * the wrong loop.
 */
export const regionRefBaseId = (id: string): EntityId => id.replace(/#[0-9d.:-]+$/, "");

export interface CAMOperation {
  id: string;
  name: string;
  type: CAMOpType;
  entityIds: EntityId[];
  /**
   * Profile only: where the cutter runs relative to the line. `"outside"` and
   * `"inside"` offset the tool centre by its radius so the part (or the hole)
   * keeps the drawn size; `"on"` runs the tool centre ON the line, so the cut is
   * one tool diameter wide, centred on it — and, unlike the other two, follows
   * OPEN lines as well as closed shapes. Every other op type ignores this.
   */
  side: ProfileSide;
  /**
   * When the op's geometry belongs to a pattern, the toolpath covers copies of
   * each targeted source entity and follows its count (resolved at toolpath time). Set false to opt
   * out and cut only the literal `entityIds`. Default (undefined) = follow.
   */
  followPattern?: boolean;
  /**
   * Double-sided machining: which face of the stock this op cuts. `"bottom"`
   * ops are machined in a second setup after the stock is flipped, with their
   * geometry mirrored about the flip axis so features line up through the part
   * (see {@link ../model/document.FlipSettings} and cam/flip.ts). Absent/`"top"`
   * (the default) = the first setup, cut as drawn. Ignored unless the document
   * has `flip` enabled.
   */
  face?: "top" | "bottom";
  // tool
  /**
   * Optional reference into the document's `tools` library. When set and it
   * resolves to a tool, that tool's geometry/feeds (toolType, diameter, vAngle,
   * tipAngle, feedrate, plungeRate, spindleSpeed, safeZ) drive the operation and
   * the inline fields below act only as a fallback for unresolved ids. Editing a
   * tool field in the UI clears `toolId` (the op forks to a one-off). Old files
   * have no `toolId`, so their inline fields are always authoritative.
   */
  toolId?: string;
  toolType: ToolType;
  toolNumber: number; // T-number for tool changer (1-based)
  diameter: number; // mm
  vAngle?: number; // V-bit included angle, degrees (default 60)
  tipDiameter?: number; // V-bit flat tip / tapered ball-nose ball tip, mm (default 0)
  tipAngle?: number; // Drill tip angle, degrees (default 118)
  feedrate: number; // mm/min
  plungeRate: number; // mm/min
  spindleSpeed: number; // rpm
  safeZ: number; // mm above work surface
  // cut
  depth: number; // mm below surface (negative)
  /**
   * Where the cut BEGINS, mm below the stock surface (negative, default 0).
   *
   * `depth` and `startDepth` are BOTH measured from the stock top, so the op
   * removes the slab between them: a `startDepth` of −3 with a `depth` of −6
   * cuts from 3mm down to 6mm down and leaves the first 3mm alone. This is the
   * Carbide Create / Fusion convention. (Vectric is the odd one out — there
   * "Cut Depth" is measured FROM the start depth, so its two fields sum. Ours
   * do not, and the reason is that `depth` already meant "below the surface"
   * everywhere else in this file: making it relative would silently change what
   * every saved file cuts, and would break the through-cut test in `cam/flip.ts`
   * that reads `depth <= -stockThickness`.)
   *
   * It exists for machining into stock a PRECEDING op already removed — text on
   * a pocket floor being the case that motivates it. Nothing verifies that the
   * material is actually gone; `cam/stockFloor.ts` measures what the earlier ops
   * left and `cam/lint.ts` warns both ways (cutting air, or plunging the full
   * start depth through solid stock).
   *
   * Honoured only by {@link opHonoursStartDepth} — see the note there.
   */
  startDepth?: number;
  stepdown: number; // mm per depth pass (ignored for drill)
  /**
   * Drill only: peck increment in mm. When > 0, the hole is drilled in steps of
   * this depth, fully retracting to safe Z between pecks to clear chips
   * (G83-style). Omitted/0 = a single full-depth plunge.
   */
  peckDepth?: number;
  /**
   * Drill with a drill bit: `depth` is how deep the hole is at its full width, and the
   * drill's point goes below that (Fusion's "Drill tip through bottom"). Omitted/false
   * = the point stops at `depth`, so a hole through the stock is narrower at the
   * underside. See cam/drillTip.ts.
   */
  drillTipThrough?: boolean;
  /**
   * Coolant for this operation: off | mist (M7) | flood (M8). Default off.
   * Only emitted when the machine is flagged as having coolant (a machine-wide
   * capability, see core/prefs); otherwise suppressed regardless of this value.
   */
  coolant?: CoolantMode;
  /**
   * Profile/pocket: when true, leave a thin radial skin during stepdown roughing
   * and remove it in a final full-depth wall pass — cleaning the ridges left
   * between depth levels. Default false.
   */
  finishPass?: boolean;
  /**
   * A toolpath with nothing left to cut: the part (`FeatureInstance.id`) that drew the last
   * of its shapes. It waits for that part to draw them again and for no other, so one
   * drawer's bit and feeds do not go to the next. Absent while it has shapes, and in files
   * from before it was written.
   */
  emptiedFrom?: string;
  /**
   * Outside profile on a mill: don't cut the stretches of each lap where the
   * cutter would be entirely in air beside the stock — a side of the part flush
   * with the board's edge. Each remaining run starts and ends just clear of the
   * board and plunges there. Gives up the pass that trims that edge true, so the
   * X/Y zero must be exact. Default false. See cam/stockEdgeSkip.ts.
   */
  skipStockEdges?: boolean;
  /**
   * Entry ramp angle (degrees off horizontal) for ops that descend into the cut
   * gradually instead of plunging straight down — the helical/linear pocket entry,
   * the profile's ramp along its own outline, and the relief-roughing ramp. Lower = gentler on the cutter but a longer
   * entry; higher = steeper. Unset uses each mechanism's built-in default
   * (≈10° helix, 3° linear ramp, 20° relief rough); a set value overrides them
   * all and is clamped to 0.5–45°.
   */
  rampAngle?: number;
  /**
   * Cut direction for a profile contour, relative to the standard M3 (clockwise)
   * spindle. `"climb"` (tool travels CW on an outside profile / CCW on an inside
   * one) gives a better finish on rigid machines; `"conventional"` (the reverse)
   * pulls less on loose/manual machines. Unset leaves the raw offset winding
   * untouched (back-compat with pre-toggle files). Profile ops only.
   */
  cutDirection?: "climb" | "conventional";
  /**
   * Corner relief for female corners. A round tool leaves a fillet in every
   * concave corner of the material (e.g. inside corners of a pocket, or where tabs
   * meet the body on an outside profile), so a mating square part won't
   * seat. `"dogbone"` adds a diagonal overcut at each such corner so the tool
   * reaches the true corner. `"tbone"` adds a parallel overcut extending the longer
   * wall. `"none"` (default) leaves the fillets.
   */
  cornerStyle?: "none" | "dogbone" | "tbone";
  /**
   * Radial stock (mm) left on the walls during roughing and removed by the
   * finishing pass. Only used when `finishPass` is true; default 0.2. Clamped
   * below the tool radius so the finish lap still enters through cleared stock.
   */
  finishAllowance?: number;
  /**
   * Chamfer only: the horizontal width (mm) of the bevel face. The plunge depth
   * is derived from this and the V-bit angle (`depth = width / tan(½·vAngle)`).
   */
  chamferWidth?: number;
  /** Chamfer only: which side of the contour the bevel sits on. Default "on". */
  chamferSide?: ChamferSide;
  /**
   * V-carve only: radial inset (mm) between successive offset-peel passes — the
   * pitch that sets how smooth the sloped/flat floor is. Smaller = finer finish,
   * more passes. Default 0.4. The carve uses the V-bit `vAngle` for the slope and
   * `|depth|` as the maximum depth (wide areas bottom out flat at that depth).
   */
  vStep?: number;
  /**
   * V-carve only: clearance height (mm above the stock surface) for the rapid
   * hops between a region's contours. When set > 0 the bit hops at this low
   * height instead of fully retracting to `safeZ` between every nested peel ring
   * — much less air time on text/concentric carves. Leave unset/0 (the default)
   * to retract to `safeZ`, which is the safe choice: a low hop assumes nothing —
   * no hold-down clamp or fixture — stands above the stock within the carve's
   * footprint, since the rapid travels over the stock below `safeZ`.
   */
  vHopClearance?: number;
  /**
   * Chamfer only: lift the V-bit tip up into each sharp (convex) corner so the
   * bevel comes to a crisp point instead of a rounded fillet. Default false.
   */
  sharpenCorners?: boolean;
  /**
   * V-carve inlay only: the female pocket's flat floor depth, mm (positive).
   * The male plug runs this deep plus `sawAllowance`.
   */
  pocketDepth?: number;
  /**
   * V-carve inlay only: clearance for glue, mm (positive). Sinks the male's V
   * profile by this depth, shrinking the plug by `glueGap · tan(½·vAngle)` at
   * every depth — the void at the apex is where the glue goes.
   */
  glueGap?: number;
  /**
   * V-carve inlay only: extra depth on the MALE (mm), so the plug stands proud
   * of the pocket floor and there is stock to saw and plane flush after gluing.
   */
  sawAllowance?: number;
  /**
   * V-carve inlay only: margin (mm) around the design for the male's generated
   * boundary rectangle. Ignored when the design already encloses itself.
   */
  inlayMargin?: number;
  tabs?: TabDef; // profile only
  // pocket
  stepover: number; // fraction of tool diameter (default 0.4)
  /**
   * Pocket clearing strategy. Undefined is treated as "offset".
   *
   * - "offset"   — contour-parallel concentric loops (default; wraps islands
   *                with no lifting). Fast, but the cutter's load follows the
   *                shape of the wall: full immersion on the first loop and in
   *                any neck, and about 1.5× the straight-wall load at a corner.
   * - "adaptive" — the same loops, with trochoidal circles wherever that load
   *                would exceed a straight wall step. Gentle on the cutter, and
   *                several times further to travel.
   * - "raster"   — zig-zag rows.
   */
  pocketStrategy?: "offset" | "adaptive" | "raster";
  /**
   * Pocket only. Rest machining: the diameter (mm) of the tool that already
   * roughed this pocket. When set and larger than this operation's own tool, the
   * pocket clears ONLY what that tool could not reach — the corner radii it left
   * standing — instead of cutting the whole area again.
   *
   * Stated rather than inferred from the other operations in the job: which
   * earlier operation counts as "the roughing pass" is a judgement about intent
   * that the file cannot make, and guessing it wrong means either cutting air or
   * driving a small cutter into stock it was told wasn't there.
   */
  restToolDiameter?: number;
  /**
   * Facing only. What gets skimmed: the blank ("stock", the default), the
   * machine's spoilboard ("bed"), or a shape drawn round one area of the work
   * ("region", named by `regions`) — bringing a proud section down level with
   * the rest. A region pass is zeroed like any other op, on the work.
   *
   * They are not variations of one job. Facing the stock runs with the
   * workpiece clamped down and Z zeroed on its top. Surfacing the bed runs with
   * the workpiece OFF the machine and Z zeroed on the spoilboard — a different
   * datum, so the two must not share a program.
   */
  faceTarget?: "stock" | "bed" | "region";
  /**
   * Facing a drawn shape only (`faceTarget: "region"`): how far the material
   * to flatten stands ABOVE Z0, mm (>= 0, default 0).
   *
   * This is what lets the job be zeroed on the surrounding work, which is where
   * someone flattening a proud section naturally zeroes: the rest of the work is
   * the level they want to finish at. The passes step down from `+faceTop` to
   * `depth`, so `depth` here is the FINISH level (0 = level with zero) rather
   * than a skim below the top. Zeroed on the high spot instead, leave this at 0
   * and set `depth` to how much it stands proud — the same cut, the other datum.
   *
   * `startDepth` is not used by a region facing pass: `faceTop` is its start.
   * Safe Z must clear it; the emitter refuses a pass whose safe Z does not.
   */
  faceTop?: number;
  /**
   * Facing a drawn shape only: keep the cutter's EDGE inside the shape (the
   * tool centre is held a radius in, like a pocket) instead of running the
   * centre to the line so the edge hangs a radius past it. For when something
   * taller stands right beside the area being flattened.
   */
  faceStayInside?: boolean;
  /**
   * Facing only. Extra distance (mm) the tool centre runs beyond the target's
   * edge, on top of the tool radius it already overhangs by. 0 is usually
   * right; raise it when the blank's true size is uncertain.
   */
  faceOverhang?: number;
  /** Facing only. Which way the rows run. Defaults to "x". */
  faceDirection?: "x" | "y";
  islandIds?: EntityId[]; // pocket only (legacy): entities to treat as islands (excluded from fill)
  /**
   * Pocket, v-carve and v-carve inlay: the enclosed regions to clear,
   * identified *parametrically* so they reflow with the model. Each region
   * records the loops that enclose it (by the entity ids whose live geometry
   * forms each loop); the actual fill is recomputed from current geometry at
   * toolpath time — see {@link RegionRef}. When present, these define the
   * region instead of entityIds/islandIds.
   */
  regions?: RegionRef[];
  // lead-in / lead-out (profile only)
  leadIn?: LeadDef;
  leadOut?: LeadDef;
  // --- laser (machineKind === "laser") -------------------------------------
  /**
   * Laser/jet beam power as a percentage (0–100) of the machine's maximum. The
   * generator scales it to an `S` word against the controller's max power
   * (GRBL `$30`). Ignored when the document's machine is a mill.
   */
  laserPower?: number;
  /**
   * Number of times the beam re-traces each path (laser/jet). >1 cuts through
   * thicker stock in repeated passes — the fixed-Z analogue of milling
   * stepdown. Default 1.
   */
  laserPasses?: number;
  /**
   * Kerf width (mm) of the beam, used to compensate closed profiles: the path is
   * offset outward ("outside") or inward ("inside") by half this. 0 = cut on the
   * line (no compensation). Engrave ignores it (always centreline).
   */
  kerfWidth?: number;
  /**
   * Laser profile (cut) only: perforate the cut with short beam-off gaps
   * instead of severing it continuously. See {@link PerforateDef}. Absent/
   * disabled = an ordinary continuous cut.
   */
  perforate?: PerforateDef;
  /**
   * Laser engrave only: fill the interior of closed shapes with parallel scan
   * lines (area/solid engraving) in addition to outlining them, instead of
   * tracing the centreline only. Closed contours are grouped even–odd so letter
   * counters (the hole in "O") stay unfilled. Default false.
   */
  laserFill?: boolean;
  /** Laser fill only: spacing (mm) between scan lines — roughly the beam/line width. Default 0.2. */
  laserFillSpacing?: number;
  /**
   * Laser fill only: overscan distance (mm) — how far the head runs past each
   * scan line's ends with the beam off, so it's already at full speed when the
   * beam fires (and decelerates after it stops). Avoids darker over-burned edges,
   * especially at constant power. 0 = off. Default 0.
   */
  laserOverscan?: number;
  /**
   * Laser only: turn on air assist for this operation (the post's air command,
   * `M8`/`M9` by default) — kept on across consecutive ops that request it and
   * switched off when an op doesn't, or at program end. Default false.
   */
  airAssist?: boolean;
  /**
   * Raster engrave only (an Engrave op targeting an image entity): vertical pitch
   * (mm) between scan rows — the line interval / vertical resolution. Default 0.1.
   */
  rasterLineInterval?: number;
  /**
   * Raster engrave only: horizontal pitch (mm) between dots within a row. Defaults
   * to `rasterLineInterval` (square dots) when unset.
   */
  rasterDotPitch?: number;
  /**
   * Raster engrave only: beam power (%) for the lightest engraved dot; `laserPower`
   * is the power for a fully black dot. Default 0.
   */
  rasterMinPower?: number;
  /** Raster engrave only: engrave the light areas instead of the dark (photo negative). Default false. */
  rasterInvert?: boolean;
  /**
   * Laser raster engrave only: reproduce tone with a 1-bit dot pattern instead of
   * per-dot power modulation. When set (and not `"none"`), every fired dot burns at
   * `laserPower` and tone comes from dot density — `rasterMinPower` no longer applies.
   * Default `"none"` (greyscale power). Ignored on the mill-relief path.
   */
  rasterDither?: DitherMode;
  /**
   * Mill relief only: tone curve on the carved depth — `depth ∝ darkness ^ gamma`.
   * 1 = linear (default). >1 lifts the mid-tones (flatter/shallower background),
   * <1 deepens them; a photo usually needs this tuned to not read flat.
   */
  reliefGamma?: number;
  /**
   * Mill relief only, V-bit only: reproduce the image as a halftone SCREEN of
   * parallel V-grooves whose width carries the tone (the "PhotoVCarve" look)
   * rather than as a carved surface. Row spacing is then DERIVED from the bit's
   * angle and the cut depth so the darkest grooves just meet — `rasterLineInterval`
   * is ignored — and the along-row pitch stays fine so the grooves keep the
   * photograph's detail. See `cam/halftone.ts`. Default false.
   */
  halftone?: boolean;
  /**
   * V-carve halftone only: surface left standing between grooves in the BLACKEST
   * area, mm. 0 (default) makes the darkest tone solid; a positive value trades
   * peak blackness for a visible line texture and a shorter cut. Never negative —
   * overlapping the darkest grooves saturates the tone before full depth.
   */
  halftoneLand?: number;
  /**
   * Mill relief FINISH only: add constant-Z contouring passes on the steep areas
   * and leave them out of the raster, instead of rastering the whole relief.
   *
   * A raster stepping `s` across a near-vertical wall leaves ridges spaced by how
   * far the wall climbs in that `s`, so a stepover chosen for a fine cusp does
   * not deliver one there. Where the wall is steep, contours at constant Z land
   * closer together than the rows do and finish it properly.
   *
   * There is nothing to size: the contour spacing and the split angle are both
   * derived from the stepover (see `cam/steep.ts`), so this is a plain on/off.
   * Default false, and off the emitted program is byte-identical.
   */
  reliefSteepPass?: boolean;
  /**
   * Mill relief only (a photo/greyscale image, not an STL heightfield): greyscale
   * value at/above which a dot is treated as background and left at the surface
   * (level 0). 0..1, default 0.96 — the raster path's photo default. An STL
   * heightfield ignores this and keeps the height-map threshold (see
   * reliefEncoding.HEIGHTFIELD_WHITE_THRESHOLD), because a tone threshold on
   * real heights would flatten the top of the model.
   */
  reliefWhiteThreshold?: number;
  /**
   * Mill relief only: entity ids of closed loops enclosing the carve region.
   * When present, the relief raster (rough and finish) is clipped to inside
   * these loops — cells outside are left uncut. Absent/empty = the whole image
   * rectangle, exactly as before. The Vectric "machining boundary".
   */
  reliefBoundaryIds?: EntityId[];
  /**
   * Mill relief only: distance (mm) to expand the boundary outward before
   * clipping, so the tool's flank reaches the drawn edge. Positive = carve
   * slightly past the loop; negative = inset. Default 0. Ignored without
   * reliefBoundaryIds.
   */
  reliefBoundaryOffset?: number;
  /**
   * Laser only: cut this operation with its own inline beam settings, ignoring
   * any recipe on the layer its geometry sits on (see {@link LaserRecipe} and
   * {@link resolveOpLaser}). Set when the user edits a beam field on an op that
   * was following its layer — the op forks to a one-off, exactly as editing a
   * tool field clears {@link CAMOperation.toolId}. Absent/false = follow the
   * layer when it has a recipe.
   */
  laserOverride?: boolean;
  // --- tufting (machineKind === "tufting") ----------------------------------
  //
  // A tufting toolpath is one yarn. Its stitch speed is `feedrate`; how far the
  // needle goes in, how the gun turns and how it is switched are the MACHINE's
  // (Machine Settings → cam/tufting/tuftMachine.ts), not the design's.
  /**
   * Tuft fill only: distance between neighbouring rows of yarn, mm — the
   * gauge. Also the width a row is drawn at in the preview. Default 4.
   */
  tuftRowSpacing?: number;
  /**
   * Tuft fill only: the direction the rows run, degrees in the design as drawn
   * (90 = rows run up the frame, 0 = across). Default 0: across is the one
   * direction a gun whose Y only climbs can run back and forth without lifting.
   */
  tuftFillAngle?: number;
  /**
   * Tuft fill only: tuft each shape's outline before filling it, for a crisp
   * edge. Absent = true; stored only as `false`.
   */
  tuftOutline?: boolean;
  /**
   * Tufting only: stop the program before this toolpath so the operator can
   * change yarn (M0). Never emitted before the first toolpath, whose yarn is
   * loaded before the program starts. Absent = true; stored only as `false`.
   */
  tuftPause?: boolean;
  // --- drag knife (mill) -----------------------------------------------------
  //
  // A swivel knife in the collet, spindle off, cutting at `depth` and fed at
  // `feedrate` — see cam/dragKnife.ts for how the holder path is built.
  /**
   * Drag knife only: how far the blade tip trails the holder's axis, mm — the
   * blade offset the knife's maker quotes. 0 = follow the line uncompensated.
   * Default 0.25.
   */
  dragKnifeOffset?: number;
  /**
   * Drag knife only: the tolerance angle, degrees. A turn at least this sharp
   * gets a swivel (the blade turned about the corner before the next cut);
   * gentler ones are followed. Default 10.
   */
  dragKnifeAngle?: number;
  /**
   * Drag knife only: the depth the knife is raised to for a swivel, mm below
   * the surface (negative, like `depth`) — still in the material so the blade
   * can turn, but shallower than the cut so the turn does not score it. Never
   * deeper than `depth`. Default −0.1.
   */
  dragKnifeSwivelDepth?: number;
  // --- thread (mill) ---------------------------------------------------------
  //
  // An inside screw thread cut with a thread mill, in a hole another toolpath
  // makes first: the circles in `entityIds` are those holes, at their own size.
  // Full thread runs from the surface down to `depth`. See cam/threadOp.ts.
  /** Thread mill's tooth and neck, as on {@link ToolDef}. */
  tipFlat?: number;
  neckDiameter?: number;
  reach?: number;
  /** Thread only: the size the screw is called by (6 for M6), mm. */
  threadDiameter?: number;
  /** Thread only: distance from one turn to the next, mm. */
  threadPitch?: number;
  /** Thread only. Absent = "right", the ordinary kind; stored only as "left". */
  threadHand?: "right" | "left";
  /** Thread only: cut this much larger on the diameter, mm, for a screw that is too tight. */
  threadLarger?: number;
  /** Thread only: how many steps out to the full thread. */
  threadPasses?: number;
  /** Thread only: go round once more at full size. Absent = true; stored only as `false`. */
  threadSpringPass?: boolean;
  /**
   * Raw formula expressions (e.g. `"-stock"`, `"toolDia * 0.5"`) driving numeric
   * CAM fields parametrically. Evaluated against active document variables and stock.
   */
  paramExprs?: Record<string, string>;
}

/**
 * Beam settings attached to a layer — "everything on this layer cuts at 100% and
 * 300mm/min". The laser workflow is colour-driven: cut on black, score on red,
 * engrave on blue. Without this, those numbers live only on individual
 * operations, so re-tuning a power after a test cut means editing every one.
 *
 * A layer recipe is the source of truth for the ops it covers, resolved at
 * toolpath time by {@link resolveOpLaser} — the same shape as `toolId` +
 * {@link resolveOpTool} on the mill side, so there is one idea to learn rather
 * than two. The fields deliberately match {@link ../cam/laserPresets.LaserPreset}
 * so a saved material recipe drops straight onto a layer.
 *
 * Unlike a preset (personal, localStorage, copied by value), a recipe lives IN
 * the document: it describes how this design's layers are meant to be cut, and
 * travels with the file the way operation feeds already do.
 */
export interface LaserRecipe {
  /** mm/min. */
  feedrate: number;
  /** 0–100 % of machine maximum. */
  laserPower: number;
  laserPasses: number;
  /** mm. Omitted = leave each operation's own kerf alone. */
  kerfWidth?: number;
  /** Omitted = leave each operation's own air-assist setting alone. */
  airAssist?: boolean;
  /**
   * What the geometry on this layer is FOR — read when operations are built
   * from the layers (cam/laserJob.ts), NOT applied live the way the numbers
   * above are.
   *
   * The asymmetry is deliberate. Power and speed are parameters: changing one
   * changes how hard the same move is cut, so applying it live is safe and is
   * the point. The kind is structure — a cut is a kerf-compensated closed
   * contour, an engrave is a centreline, a fill floods the interior — so
   * retyping somebody's operation at export time would silently emit different
   * geometry than the preview they approved. Change the kind and rebuild.
   *
   * Absent = the layer tunes the operations that cut it but is not itself a job.
   */
  kind?: LaserJobKind;
  /** `kind: "cut"` only: which side of the contour the kerf is taken from. Default outside. */
  side?: "outside" | "inside";
}

/**
 * What a layer's geometry is for. The laser subset of {@link CAMOpType}, named
 * the way a laser user talks: cut through it, score a fold line, engrave a
 * centreline, or flood the interior.
 */
export type LaserJobKind = "cut" | "score" | "engrave" | "fill";

export const DEFAULTS = {
  toolType: "end-mill" as ToolType,
  toolNumber: 1,
  diameter: 6,
  vAngle: 60,
  tipDiameter: 0,
  tipAngle: 118,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  startDepth: 0,
  stepdown: 1.5,
  stepover: 0.4,
  coolant: "off" as CoolantMode,
  peckDepth: 0,
  finishAllowance: 0.2,
  chamferWidth: 3,
  chamferSide: "on" as ChamferSide,
  vStep: 0.4,
  pocketDepth: 3,
  glueGap: 0.25,
  sawAllowance: 1.5,
  inlayMargin: 10,
  laserPower: 80,
  laserPasses: 1,
  kerfWidth: 0,
  laserFillSpacing: 0.2,
  laserOverscan: 0,
  rasterLineInterval: 0.1,
  rasterMinPower: 0,
  halftoneLand: 0,
  tuftRowSpacing: 4,
  tuftFillAngle: 0,
  dragKnifeOffset: 0.25,
  dragKnifeAngle: 10,
  dragKnifeSwivelDepth: -0.1,
  tipFlat: 0,
  threadDiameter: 6,
  threadPitch: 1,
  threadLarger: 0,
  threadPasses: 3,
} as const;

/**
 * What the Add Toolpath dialog seeds a NEW operation with, in the unit the
 * project is working in.
 *
 * {@link DEFAULTS} stays unit-independent and must: it is also the fallback for
 * a field a saved `.rcam` omits, so making IT depend on the display unit would
 * make a file's meaning depend on a setting the file does not carry. Only the
 * dialog's seeding varies, which is why this is a separate table.
 *
 * The inch column is not the metric one converted. Converted, it reads
 * 0.236in diameter, 39.4 in/min, 0.197in safe Z, 0.118in depth, 0.059in
 * stepdown — every one a measurement of something rather than a choice anybody
 * made, and no shop stocks a 0.236in end mill. These are the nearest ordinary
 * inch-shop values: a 1/4in cutter, 40 and 12 in/min, 0.2in clearance, 1/8in
 * depth, 1/16in stepdown, 0.010in left for the finisher.
 *
 * Only the fields a shop picks by convention are here. The fineness settings —
 * v-carve pitch, raster line interval — are quality parameters derived from the
 * tool and the material, not round numbers anyone chooses, so converting them
 * would invent a convention rather than follow one; they stay as conversions.
 */
const INCH_SEED_MM = {
  diameter: 6.35, // 1/4"
  feedrate: 1016, // 40 in/min
  plungeRate: 304.8, // 12 in/min
  safeZ: 5.08, // 0.2"
  depth: -3.175, // 1/8"
  // 0.050in, not 1/16in. A round default has to SURVIVE being displayed, and
  // inches show to three decimals: 1/16 is 0.0625, which renders "0.063" and is
  // no longer a number anybody chose. 0.050 renders exactly, is an ordinary
  // conservative stepdown for a 1/4in cutter, and keeps roughly the metric
  // column's fraction of the diameter (20% against 25%).
  stepdown: 1.27,
  finishAllowance: 0.254, // 0.010"
  chamferWidth: 3.175, // 1/8"
  pocketDepth: 3.175, // 1/8"
} as const;

/**
 * {@link DEFAULTS} with its number literals widened. `DEFAULTS` is `as const`,
 * so `diameter` is typed `6` rather than `number` and no other value fits it.
 * The union-typed fields (tool type, coolant, chamfer side) keep their types.
 */
export type OpSeedDefaults = {
  [K in keyof typeof DEFAULTS]: (typeof DEFAULTS)[K] extends number ? number : (typeof DEFAULTS)[K];
};

/** {@link DEFAULTS}, with the shop-convention lengths in `unit`'s round numbers. */
export function opSeedDefaults(unit: Unit): OpSeedDefaults {
  return unit === "in" ? { ...DEFAULTS, ...INCH_SEED_MM } : DEFAULTS;
}

/**
 * Which op types honour {@link CAMOperation.startDepth}.
 *
 * Total over `CAMOpType`, so adding an op type is a type error here rather than
 * a silently-ignored field on the new type. Read by the pass ladder
 * ({@link ./postprocessors/base}.depthPasses), the v-carve params, the dialog
 * row's visibility and the lint — one list, four surfaces, no re-spelling.
 *
 * The three `false`s are each a real reason, not an oversight:
 *
 * - **inlay** — `VCarveParams.startDepth` is ALREADY TAKEN there. `inlayParams`
 *   in `cam/inlay.ts` writes the glue gap into that same field and spreads
 *   `...base` over it, so an op-level start depth would be silently dropped on
 *   the female and silently replaced on the male. An inlay is cut into fresh
 *   stock by definition anyway.
 * - **relief-rough** (and a relief/halftone `engrave` on an image) — `|depth|`
 *   there is the heightfield's MODULATION RANGE, tangled with `toolContactField`
 *   and `steepSplit`, not a pass floor. Sinking a relief onto a pocket floor is
 *   a coherent feature and a different one.
 *
 * `face` is `true`: `faceSurface` already walks `depthPasses`, so a second skim
 * starting below the first costs nothing. Note that facing the SPOILBOARD is
 * zeroed on the board rather than the stock — the datum `checkSpoilboardMixed`
 * exists to keep separate — so a start depth on a `faceTarget: "bed"` pass is
 * measured from the board, not from any workpiece.
 */
/**
 * Whether an op that removed NO material is worth telling the user about.
 *
 * The 3-D preview names toolpaths that left the stock untouched, because an op
 * that silently cuts nothing is one of the ways a program passes every check and
 * still makes the wrong part. Two types would be named every single time:
 *
 * - **score** — a score pass marks a fold line WITHOUT cutting through. Removing
 *   no material is not a symptom, it is the entire operation.
 * - **face** — binds to no geometry and legitimately skims nothing when the
 *   blank is already flat.
 *
 * Both are `false`, for the reason the notice exists at all: a warning that
 * fires on every correct job trains people to ignore it, and then it is not
 * there for the pocket whose bit really cannot reach.
 *
 * The two tufting types are `false` too: a tufting gun adds yarn and removes
 * nothing, so "left the stock untouched" is every tufting job's correct result.
 *
 * A drag knife is `true`: its slit has no width, but the preview cuts it one
 * cell wide at the knife's depth, so a knife toolpath that shows nothing has
 * found nothing to cut.
 *
 * A thread is `false`: the preview keeps one height for each spot, and a groove
 * under a ridge has two, so it cannot draw one and says so instead (app.ts).
 *
 * Total over `CAMOpType` on purpose — a new op type is a decision here, not a
 * silent inheritance of whatever the last branch happened to be.
 */
export const OP_EXPECTED_TO_CUT: Readonly<Record<CAMOpType, boolean>> = {
  profile: true,
  engrave: true,
  drill: true,
  pocket: true,
  chamfer: true,
  vcarve: true,
  inlay: true,
  "relief-rough": true,
  score: false,
  face: false,
  "tuft-line": false,
  "tuft-fill": false,
  "drag-knife": true,
  thread: false,
};

/**
 * Whether this version knows a toolpath's type. A file can hold one it does not: written by an
 * assistant ("facing" for "face"), or saved by a newer RapidCAM. Nothing may cut or draw it.
 */
export const isKnownOpType = (type: string): type is CAMOpType =>
  Object.hasOwn(OP_EXPECTED_TO_CUT, type);

export const OP_HONOURS_START_DEPTH: Readonly<Record<CAMOpType, boolean>> = {
  profile: true,
  engrave: true,
  drill: true,
  pocket: true,
  chamfer: true,
  vcarve: true,
  score: true,
  face: true,
  inlay: false,
  "relief-rough": false,
  // The needle goes to the machine's working Z, never a depth of the op's own.
  "tuft-line": false,
  "tuft-fill": false,
  // One pass at the knife's depth: a blade does not step down.
  "drag-knife": false,
  // A screw goes in from the top, so the thread starts there.
  thread: false,
};

/**
 * The op's effective start depth: 0 unless the type honours it, always ≤ 0, and
 * never at or past `depth` (which would leave nothing to cut — `cam/lint.ts`
 * reports that as an error rather than letting it emit a zero-pass program).
 *
 * A laser document is not consulted: a beam has no Z, the cut section is hidden
 * on laser jobs so the field is unreachable there, and a `startDepth` that
 * arrived on a laser op from a hand-authored file is caught by the lint.
 */
export function startDepthOf(op: CAMOperation): number {
  if (!OP_HONOURS_START_DEPTH[op.type]) return 0;
  const s = op.startDepth ?? 0;
  if (!(s < 0)) return 0; // 0, positive, or NaN — all mean "from the surface"
  return s <= op.depth ? 0 : s;
}

export const TOOL_TYPE_LABELS: Record<ToolType, string> = {
  "end-mill": "End Mill",
  "ball-nose": "Ball Nose",
  "v-bit": "V-Bit",
  drill: "Drill",
  "tapered-ball-nose": "Tapered Ball Nose",
  "thread-mill": "Thread Mill",
};

/**
 * Resolve an operation's effective tool. If `op.toolId` references a tool in
 * `tools`, return a shallow copy of the op with that tool's geometry/feeds
 * applied (so a single library tool can drive many ops — edit it once, every
 * referencing op updates). Otherwise the op is returned unchanged, so the inline
 * fields stay authoritative. `toolNumber`/`depth`/`stepdown`/`stepover` and other
 * per-op cut settings are never overridden — they belong to the operation.
 */
/**
 * Plunge depth (negative, mm) for a V-bit chamfer of the given face width: the
 * bit's flank reaches `chamferWidth` horizontally at `depth = width / tan(½·vAngle)`.
 * Shared by the G-code generator and the preview rasterizer so they agree.
 *
 *   stock top (Z=0) ──────┬──────────────
 *                         │\
 *        chamferWidth     │ \   ← bevel face; slope set by vAngle
 *        |<-------->|     │  \
 *                  depth ─┴───● ← V tip plunged to here
 *
 * Assumes a sharp tip (tipDiameter is intentionally not folded in). The face
 * can't be wider than the bit's cutting radius (`diameter`/2); the G-code
 * generator warns when `chamferWidth` exceeds it.
 */
export function chamferDepth(op: CAMOperation): number {
  const halfTan = Math.tan(((op.vAngle ?? 60) / 2) * (Math.PI / 180));
  const w = op.chamferWidth ?? 0;
  return halfTan > 1e-6 ? -w / halfTan : 0;
}

/** A point on a chamfer toolpath; `lift` = ramp the tip up to the surface here. */
export interface ChamferPathPt {
  x: number;
  y: number;
  lift: boolean;
}

/**
 * Expand a closed CCW contour into a chamfer toolpath that sharpens its inside
 * corners. At each sharp (convex) corner the bevel tapers to the surface right
 * *at the corner vertex* — the V-bit tip is pulled up into the corner so the two
 * bevel faces meet at a crisp point instead of a rounded fillet. The taper runs
 * over `width` of travel on each side of the vertex; other vertices are emitted
 * at full depth. Concave corners are left as-is (a V-bit can't sharpen them).
 */
export function chamferSharpSequence(ccw: Vec2[], width: number): ChamferPathPt[] {
  const N = ccw.length;
  if (N < 3) return ccw.map((v) => ({ x: v.x, y: v.y, lift: false }));
  const seq: ChamferPathPt[] = [];
  for (let i = 0; i < N; i++) {
    const prev = ccw[(i - 1 + N) % N],
      v = ccw[i],
      next = ccw[(i + 1) % N];
    const il = Math.hypot(v.x - prev.x, v.y - prev.y) || 1;
    const dinx = (v.x - prev.x) / il,
      diny = (v.y - prev.y) / il;
    const ol = Math.hypot(next.x - v.x, next.y - v.y) || 1;
    const doutx = (next.x - v.x) / ol,
      douty = (next.y - v.y) / ol;
    // cross = sin(deflection); > 0 = convex (inside corner) for a CCW contour.
    // Only sharpen corners turning more than ~30°.
    const cross = dinx * douty - diny * doutx;
    if (width <= 0 || cross <= 0.5) {
      seq.push({ x: v.x, y: v.y, lift: false });
      continue;
    }
    const lin = Math.min(width, il * 0.45),
      lout = Math.min(width, ol * 0.45);
    seq.push({ x: v.x - dinx * lin, y: v.y - diny * lin, lift: false }); // ramp up
    seq.push({ x: v.x, y: v.y, lift: true }); // tip at the corner
    seq.push({ x: v.x + doutx * lout, y: v.y + douty * lout, lift: false }); // ramp down
  }
  return seq;
}

/**
 * The operations selected for a combined export, in **document order** (so the
 * single file runs them top-to-bottom regardless of the order they were ticked).
 */
export function selectedOpsInOrder(
  operations: CAMOperation[],
  ids: ReadonlySet<string> | Set<string>,
): CAMOperation[] {
  return operations.filter((op) => ids.has(op.id));
}

/**
 * What makes two operations the SAME cutter, by geometry alone.
 *
 * Two things read this and must not disagree: Apollo's `tool-number-collision`
 * check, which refuses a program where one T-number covers two cutters, and
 * `generators/suggestOps`, which hands out the numbers in the first place. They
 * were one hand-written key and one `DEFAULTS.toolNumber` for every op, so
 * three generators shipped jobs the app's own pre-flight rejected.
 *
 * Geometry only — library identity is a second tier the collision check applies
 * on top (two ⌀6 end mills from the library are not one tool), and it has no
 * meaning for an op that never referenced the library. Call it on a RESOLVED op
 * ({@link resolveOpTool}) wherever a `toolId` may be in play.
 */
/**
 * Does this operation sever the material all the way round a shape, freeing
 * whatever lies inside it?
 *
 * BOTH sides of a profile do. An outside profile runs the cutter outside the
 * loop and frees the piece within it; an inside profile runs it inside and frees
 * that same piece as a slug. They differ over which side keeps the drawn
 * dimension, not over what comes loose.
 *
 * Two things read this and must not disagree: Apollo's `cut-free-before-finish`
 * check, which refuses a program that machines a part after freeing it, and
 * `generators/suggestOps`, which decides what order to emit a generator's
 * operations in. One of them believing a pocket-then-cutout job was fine while
 * the other flagged it is exactly how a generator came to ship a job the app's
 * own pre-flight warns about.
 *
 * Takes the two facts it needs rather than the document, so `cam/types` stays
 * free of a `model/document` import.
 */
export function seversOutline(
  op: CAMOperation,
  stock: { thickness: number; isLaser: boolean },
): boolean {
  if (op.type !== "profile") return false;
  // A beam cut is through by definition; `score` and `engrave` are the laser op
  // types that are not, and neither of those is a profile.
  if (stock.isLaser) return true;
  return Math.abs(op.depth) >= stock.thickness - 1e-6;
}

/** A copy that shares nothing with `op`: no list, and no tabs, lead or perforation settings. */
export function cloneOperation(op: CAMOperation): CAMOperation {
  const copy = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(copy);
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
  };
  return copy(op) as CAMOperation;
}

export function cutterKey(op: CAMOperation): string {
  const um = (mm: number | undefined) => Math.round((mm ?? 0) * 1000);
  // Two thread mills the same width across are different cutters when the tooth or the neck is.
  const tooth =
    op.toolType === "thread-mill" ? `|${um(op.tipFlat)}|${um(op.neckDiameter)}|${um(op.reach)}` : "";
  // A drill's point sets how deep it has to go to be through (see drillTip.ts).
  const point =
    op.toolType === "drill" ? `|${Math.round((op.tipAngle || DEFAULTS.tipAngle) * 100)}` : "";
  return `${op.toolType}|${um(op.diameter)}|${Math.round((op.vAngle ?? 0) * 100)}|${um(op.tipDiameter)}${tooth}${point}`;
}

export function resolveOpTool(op: CAMOperation, tools?: ToolDef[]): CAMOperation {
  if (!op.toolId || !tools || tools.length === 0) return op;
  const t = tools.find((td) => td.id === op.toolId);
  if (!t) return op;
  return {
    ...op,
    toolType: t.toolType,
    diameter: t.diameter,
    vAngle: t.vAngle ?? op.vAngle,
    tipDiameter: t.tipDiameter ?? op.tipDiameter,
    tipAngle: t.tipAngle ?? op.tipAngle,
    tipFlat: t.tipFlat ?? op.tipFlat,
    neckDiameter: t.neckDiameter ?? op.neckDiameter,
    reach: t.reach ?? op.reach,
    feedrate: t.feedrate,
    plungeRate: t.plungeRate,
    spindleSpeed: t.spindleSpeed,
    safeZ: t.safeZ,
  };
}

/** The minimum an entity must expose to be filed under a layer. */
interface LayerPlaced {
  id: EntityId;
  layerId?: string;
}

/** The minimum a layer must expose to carry a beam recipe. */
interface RecipeBearing {
  id: string;
  laser?: LaserRecipe;
}

/**
 * The single layer ALL of an operation's target geometry sits on, or null when
 * it spans several layers, targets nothing, or references geometry that no
 * longer exists.
 *
 * Null is the honest answer for a mixed op, not a reason to pick one layer: an
 * operation cutting a shape from the "cut" layer and one from "score" has no
 * single correct power, so it keeps its own and says so in the UI.
 */
export function opLayerId(
  entityIds: readonly EntityId[] | undefined,
  entities: readonly LayerPlaced[],
): string | null {
  if (!entityIds || entityIds.length === 0) return null;
  let found: string | null = null;
  for (const id of entityIds) {
    const ent = entities.find((e) => e.id === id);
    if (!ent) return null; // unknown geometry — don't guess
    const layerId = ent.layerId;
    if (layerId === undefined) return null;
    if (found === null) found = layerId;
    else if (found !== layerId) return null; // spans layers
  }
  return found;
}

/**
 * Apply the layer's beam recipe to an operation, so every downstream read of
 * `op.laserPower`/`feedrate`/etc. sees the layer's numbers. The mirror of
 * {@link resolveOpTool}: the shared definition wins, the op's inline fields are
 * the fallback, and an op that has forked ({@link CAMOperation.laserOverride})
 * is left alone.
 *
 * Call this BEFORE pattern expansion — the layer is a property of the authored
 * geometry, and expansion mints target ids that aren't in the document.
 */
export function resolveOpLaser(
  op: CAMOperation,
  layers: readonly RecipeBearing[],
  entities: readonly LayerPlaced[],
): CAMOperation {
  if (op.laserOverride) return op;
  const layerId = opLayerId(op.entityIds, entities);
  if (layerId === null) return op;
  const recipe = layers.find((l) => l.id === layerId)?.laser;
  if (!recipe) return op;
  return {
    ...op,
    feedrate: recipe.feedrate,
    laserPower: recipe.laserPower,
    laserPasses: recipe.laserPasses,
    kerfWidth: recipe.kerfWidth ?? op.kerfWidth,
    airAssist: recipe.airAssist ?? op.airAssist,
  };
}

/**
 * Stepover in MILLIMETRES for an operation — the distance between adjacent
 * passes, which the op stores as a fraction of the cutter.
 *
 * `Math.max(0.01, (op.stepover ?? 0.4) * op.diameter)` was written out EIGHT
 * times — six in cam/gcode.ts, two in cam/stockRasterizer.ts — with the default
 * as a bare `0.4` in every one, beside a {@link DEFAULTS}`.stepover` that is also
 * 0.4 and is what the field documents itself as. So the named default was not
 * load-bearing: changing it would have moved the dialog's initial value and
 * nothing else, and every op arriving without a stepover would have carried on
 * at the old number.
 *
 * `stepover` is typed as required, so the fallback only fires for a document
 * that did not supply one — a hand- or AI-authored `.rcam`, which the format
 * explicitly invites. That is exactly when it should mean the documented
 * default rather than a copy of what it used to be.
 *
 * The 0.01mm floor keeps a zero or negative stepover from making a pass count
 * that never terminates. Relief has its own, coarser floor and its own pitch —
 * left alone deliberately.
 *
 * A NINTH copy survives, and knowingly: `CADDocument.restore` fills a missing
 * stepover with a bare `0.4` as a document loads, which is where most of them
 * get one. It is not folded in here because `model/` imports `cam/` for TYPES
 * ONLY — there is not one runtime import in that direction — and making this the
 * first is a layering call worth taking deliberately rather than as a side
 * effect of tidying a constant.
 */
export function stepoverMM(op: Pick<CAMOperation, "stepover" | "diameter">): number {
  return Math.max(0.01, (op.stepover ?? DEFAULTS.stepover) * op.diameter);
}

/**
 * Every entity an operation WORKS ON, from all three places one can be named.
 *
 * `entityIds` is only the direct case. A pocket picked by flood-fill carries
 * `entityIds: []` and names its target in `regions[].containingLoops`; an op
 * clearing around a boss names it in `islandIds`. {@link getAssociatedOperations}
 * has always had to look in all three — this is the same knowledge, from the
 * other direction, so a caller asking "what does this op touch?" cannot see a
 * third of the answer.
 *
 * It was `cam/lint.ts`'s order check that could: reading `entityIds` alone, it
 * was structurally blind to region-targeted ops, which is exactly the pocket
 * that must run BEFORE the outline is cut free. `enclosure-lid` ships that pair
 * and reversing them reported nothing.
 *
 * Region ids carry a `#n` loop suffix; `regionRefBaseId` strips it, and both
 * spellings are returned because callers match against either.
 */
export function opTargetEntityIds(op: CAMOperation): EntityId[] {
  const out = new Set<EntityId>(op.entityIds ?? []);
  for (const id of op.islandIds ?? []) out.add(id);
  for (const r of op.regions ?? []) {
    for (const loop of r.containingLoops) {
      for (const id of loop) {
        out.add(id);
        out.add(regionRefBaseId(id));
      }
    }
  }
  return [...out];
}

/**
 * Return all CAM operations in `operations` that reference any of the given `entityIds`
 * (as direct target entities, islands, or region loop boundaries).
 */
export function getAssociatedOperations(
  operations: CAMOperation[],
  entityIds: Iterable<EntityId>,
): CAMOperation[] {
  const targetSet = new Set(entityIds);
  if (targetSet.size === 0) return [];

  const associated: CAMOperation[] = [];
  for (const op of operations) {
    let matches = false;
    if (op.entityIds?.some((id) => targetSet.has(id))) {
      matches = true;
    } else if (op.islandIds?.some((id) => targetSet.has(id))) {
      matches = true;
    } else if (
      op.regions?.some((r) =>
        r.containingLoops.some((loop) =>
          // Exact first: an entity whose own id ends in "#3" still matches.
          loop.some((id) => targetSet.has(id) || targetSet.has(regionRefBaseId(id))),
        ),
      )
    ) {
      matches = true;
    }
    if (matches) {
      associated.push(op);
    }
  }
  return associated;
}
