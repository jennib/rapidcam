/**
 * Turn a sketch's {@link OpSuggestion}s into real CAM operations at insert
 * time — the bridge that carries a generator's CAM intent ("these grooves are
 * pockets at t/2") into the document instead of dropping it on the floor.
 *
 * Mirrors cam/materialTest.ts's programmatic-op precedent: build `CAMOperation`
 * literals from `DEFAULTS` (no tool assigned — inline fields are authoritative,
 * see cam/types.ts `resolveOpTool`), and let the caller commit geometry + ops
 * in one history step. Machine-kind aware: on a laser document, profile kinds
 * become beam profile cuts (no spindle/diameter, laser power/passes) and pocket
 * suggestions are skipped entirely (no laser pocket op exists); "mill-rotary"
 * behaves like "mill" (the rotary wrap is applied at export).
 *
 * Suggested ops are created ONCE, on insert. After that they are the user's:
 * regeneration keeps their entityIds valid (id-stable reconcile) and never
 * re-creates them. It carries over a new suggested DEPTH, and
 * only onto an op still holding exactly the old suggestion (see
 * `followSuggestedOps` in ./index.ts) — a depth someone set is left alone. And an
 * edit that brings a cut the part did not have (a drawer changed to rabbets) can
 * ask for that one's op (`newCuts` in ./index.ts).
 */

import { insertIndexForNewOp } from "../cam/lint";
import type { Unit } from "../core/units";
import type { CADDocument } from "../model/document";
import type { Bounds } from "../model/entities";
import {
  type CAMOperation,
  cutterKey,
  DEFAULTS,
  resolveOpTool,
  seversOutline,
  type ToolDef,
  type ToolType,
} from "../cam/types";
import {
  adoptTool,
  DRILL_MAX_MM,
  firstToolOfType,
  libraryInJob,
  linkOpToTool,
  pickLibraryTool,
  toolNumberInJob,
} from "../cam/toolPick";
import { loopsAreWholeRegions, refsFromSeeds, seedsFromEntityIds } from "../cam/regions";
import { tabWidthFor } from "../cam/tabs";
import { planThread } from "../cam/thread";
import { STARTER_THREAD_MILL, threadCut, threadCutter } from "../cam/threadOp";
import { uniqueId } from "../model/ids";
import type { OpSuggestion, Sketch } from "./sketch";

/** Depth in mm: explicit value, or "through" = the full stock thickness (the
 *  same `-doc.stockThickness` convention as the cam bar's "⊥ stock" button). */
function resolveDepth(doc: CADDocument, depth: number | "through"): number {
  return depth === "through" ? -doc.stockThickness : depth;
}

/**
 * The formula that KEEPS a "through" depth through the full stock, rather than
 * freezing whatever the blank happened to be at the moment the generator ran.
 *
 * `resolveDepth` above answers "how deep, right now"; on its own that is all the
 * operation ever remembers. Generate a finger box on 6mm ply, change the blank
 * to 12mm, and the cutout is still 6mm deep: the part is never cut free, the
 * hold-down tabs the generator added are holding something that was never
 * loose, and every generator did this. The intent — cut through the material —
 * was known at build time and thrown away.
 *
 * `paramExprs` is the mechanism that already exists for this: every numeric CAM
 * field can be driven by an expression over the document's variables, `stock`
 * among them, re-evaluated on each solve. So the generators do not need a
 * regeneration hook, only to record what they meant.
 *
 * Nothing changes on the day the generator runs — "-stock" evaluates to exactly
 * the literal it replaces — so the initial job is byte-identical and only a
 * LATER change to the blank behaves differently.
 *
 * The minus sign is for READERS, not for the arithmetic: `OP_PARAMS` clamps
 * depth with `-Math.abs(v)`, so "stock" would drive it identically. Spelled to
 * match the sign the field actually stores.
 */
export const THROUGH_DEPTH_EXPR = "-stock";

/**
 * Conservative small-tool derating heuristic — NOT physics. At the shared
 * default spindle speed, chipload roughly scales with diameter, so a tool
 * much narrower than the default needs a proportionally slower feed or it's
 * asked for the same chipload as a tool 3x its size; a 0.4 floor keeps very
 * small tools from being derated into uselessness. Stepdown is capped at half
 * the diameter (the common small-endmill rule of thumb — deeper passes on a
 * skinny tool flex and snap it). Plunge rate is scaled too: it's the likeliest
 * way to snap a ⌀2mm tool, since generators don't otherwise touch it.
 */
function applySmallToolScaling(op: CAMOperation): void {
  const ratio = op.diameter / DEFAULTS.diameter;
  if (ratio >= 1) return;
  op.stepdown = Math.min(op.stepdown, 0.5 * op.diameter);
  const f = Math.max(0.4, ratio);
  op.feedrate = Math.round(DEFAULTS.feedrate * f);
  op.plungeRate = Math.round(DEFAULTS.plungeRate * f);
}

/**
 * An {@link OpSuggestion} minus the generator's `Handle`s — everything that
 * decides what the operation IS, separated from which entities it cuts.
 *
 * A generator names its targets as handles it has just emitted; a caller working
 * on geometry already committed to the document has ids and nothing else. Both
 * want the identical operation — the same tab rule, the same laser handling, the
 * same small-tool derating — so the ids are a parameter rather than part of the
 * spec, and there is one construction path instead of two that can drift.
 */
export type OpSpec = Omit<OpSuggestion, "targets">;

function baseOp(doc: CADDocument, spec: OpSpec, entityIds: string[]): CAMOperation {
  return {
    id: uniqueId("cam"),
    name: spec.name,
    type: "profile",
    entityIds,
    side: spec.kind === "profile-inside" ? "inside" : "outside",
    toolType: DEFAULTS.toolType,
    toolNumber: DEFAULTS.toolNumber,
    diameter: spec.toolDiameter ?? DEFAULTS.diameter,
    feedrate: DEFAULTS.feedrate,
    plungeRate: DEFAULTS.plungeRate,
    spindleSpeed: DEFAULTS.spindleSpeed,
    safeZ: DEFAULTS.safeZ,
    depth: resolveDepth(doc, spec.depth),
    ...(spec.depth === "through" ? { paramExprs: { depth: THROUGH_DEPTH_EXPR } } : {}),
    ...(spec.startDepth && !doc.isLaser ? { startDepth: spec.startDepth } : {}),
    stepdown: spec.stepdown ?? DEFAULTS.stepdown,
    stepover: DEFAULTS.stepover,
  };
}

/** The areas drawn by `ids`, as a pocket stores them; undefined when they have to go by their shapes. */
export function wholeRegions(doc: CADDocument, ids: readonly string[]): CAMOperation["regions"] {
  const set = new Set(ids);
  if (!loopsAreWholeRegions(doc, set)) return undefined;
  return refsFromSeeds(doc, seedsFromEntityIds(doc, set, new Set()));
}

/** How {@link buildOp} chooses the cutter. All optional: absent, it cuts with the tool `spec` describes. */
export interface BuildOpOptions {
  /**
   * The user's tool library. Given, the operation runs the library tool that
   * fits the cut (cam/toolPick.ts), linked and embedded in the document, and the
   * cutter `spec` describes is only what it is chosen against. Absent (the CLI,
   * a worker, most tests) or with nothing that fits, the operation keeps that
   * cutter, as every operation did before the library was consulted.
   */
  library?: readonly ToolDef[];
  /** A test only the caller can make, e.g. whether a cutter that wide gets into a hole at all. */
  fits?: (diameter: number) => boolean;
  /**
   * On a laser: how wide the beam cuts, in mm. A cut follows its outline half of
   * this to the waste side, so the part comes out the size it was drawn.
   */
  kerfWidth?: number;
  /** Cut with this type of tool rather than the one `spec.kind` implies: lettering is V-carved. */
  toolType?: ToolType;
}

/**
 * The library tool for this operation, or undefined. A V-bit is sized by its
 * angle, not by the drawing, so it is the first one the user numbered; anything
 * else is chosen by size against the spec's own cutter.
 */
function libraryToolFor(spec: OpSpec, op: CAMOperation, opts: BuildOpOptions, unit: Unit): ToolDef | undefined {
  const library = opts.library;
  if (!library || library.length === 0) return undefined;
  if (op.toolType === "v-bit") return firstToolOfType(library, "v-bit", unit);
  return pickLibraryTool(library, {
    toolType: op.toolType,
    preferred: op.diameter,
    unit,
    // A spec with no diameter of its own (an STL cutout, Suggest Toolpaths'
    // outlines) has no limit to break; one that names a diameter is held to it
    // unless it also says how wide the cut can really go.
    max: spec.maxToolDiameter ?? (spec.toolDiameter === undefined ? Number.POSITIVE_INFINITY : op.diameter),
    fits: opts.fits,
  });
}

/**
 * Build ONE operation from a spec and the ids it cuts, honouring the document's
 * machine kind. `null` when this machine has no such operation — a laser has no
 * pocket, and the geometry is left for the user rather than cut wrongly.
 *
 * Must run AFTER the entities are committed to `doc` — pocket regions are seeded
 * against the live document geometry.
 */
export function buildOp(
  doc: CADDocument,
  spec: OpSpec,
  entityIds: string[],
  opts: BuildOpOptions = {},
): CAMOperation | null {
  // Picked from the library as this job has it (`libraryInJob`): a tool the job
  // already carries keeps the job's copy, feeds and all.
  const inJob: BuildOpOptions = opts.library ? { ...opts, library: libraryInJob(opts.library, doc.tools, doc.material) } : opts;
  // A generator's operations are cuts; a tufting gun has none to offer, so the
  // geometry is left for the user to tuft.
  if (doc.isTufting) return null;
  if (doc.isLaser) {
    // Beam machines: profiles cut with the laser fields set (materialTest
    // precedent — toolType is required but meaningless); pockets have no
    // laser equivalent and are skipped, leaving the geometry for the user. Drills
    // are skipped too: a hole on a beam is a profile, and the caller asks for one.
    if (spec.kind === "pocket" || spec.kind === "drill") return null;
    return {
      ...baseOp(doc, spec, entityIds),
      type: spec.kind === "engrave" ? "engrave" : "profile",
      diameter: 0,
      spindleSpeed: 0,
      laserPower: DEFAULTS.laserPower,
      laserPasses: DEFAULTS.laserPasses,
      ...(opts.kerfWidth && spec.kind !== "engrave" ? { kerfWidth: opts.kerfWidth } : {}),
    };
  }

  if (spec.kind === "thread") {
    if (!spec.thread || doc.isRotary) return null;
    const op = baseOp(doc, spec, entityIds);
    op.type = "thread";
    op.threadDiameter = spec.thread.diameter;
    op.threadPitch = spec.thread.pitch;
    if (spec.thread.larger) op.threadLarger = spec.thread.larger;
    const mill = threadMillFor(op, spec.thread.hole, inJob.library ?? [], doc.displayUnit);
    linkOpToTool(op, adoptTool(doc.tools, mill, doc.material));
    return op;
  }

  if (spec.kind === "drill") {
    // A hole is made by a drill bit whose diameter IS the hole, so the narrow
    // end-mill derating below does not apply to it.
    const drill = baseOp(doc, spec, entityIds);
    drill.type = "drill";
    drill.toolType = "drill";
    drill.tipAngle = DEFAULTS.tipAngle;
    // Through the board means full width at the underside: a screw has to pass.
    if (spec.depth === "through") drill.drillTipThrough = true;
    const bit = libraryToolFor(spec, drill, inJob, doc.displayUnit);
    if (bit) linkOpToTool(drill, adoptTool(doc.tools, bit, doc.material));
    return drill;
  }

  const op = baseOp(doc, spec, entityIds);
  if (opts.toolType) op.toolType = opts.toolType;
  const tool = libraryToolFor(spec, op, inJob, doc.displayUnit);
  if (tool) {
    linkOpToTool(op, adoptTool(doc.tools, tool, doc.material));
    // The tool's own feeds stand: it is the user's, and `resolveOpTool` would
    // put them back anyway. A pass depth the spec names is the cut's own and
    // beats the tool's default; then the tool's, if it has one; if neither, the
    // small-cutter cap below is the one part of the derating that still applies.
    if (spec.stepdown !== undefined) op.stepdown = spec.stepdown;
    else if (!(typeof tool.stepdown === "number" && tool.stepdown > 0)) {
      if (op.diameter < DEFAULTS.diameter) op.stepdown = Math.min(op.stepdown, 0.5 * op.diameter);
    }
  } else {
    applySmallToolScaling(op);
  }
  switch (spec.kind) {
    case "pocket": {
      op.type = "pocket";
      // Seed a parametric region inside each target loop (matches how the
      // cam bar stores pockets); entityIds are kept alongside as the legacy
      // fallback and for highlighting.
      // Not when a target runs out through another outline (a T-track slot past
      // the board's edge): a region would stop at that edge.
      const regions = wholeRegions(doc, op.entityIds);
      if (regions) op.regions = regions;
      break;
    }
    case "engrave":
      op.type = "engrave";
      break;
    default:
      op.type = "profile";
  }
  if (spec.cornerStyle && (op.type === "profile" || op.type === "pocket")) {
    op.cornerStyle = spec.cornerStyle;
  }
  // A through-cut outside profile comes free on its last pass with nothing
  // holding it to the stock and can be thrown by the cutter — auto-add
  // hold-down tabs unless the caller opted out (e.g. a vacuum-table
  // setup that doesn't need them). Inside profiles are excluded: the
  // falling slug of a small bore is accepted for now. "spacing" strategy
  // auto-scales tab count with perimeter via resolveTabCount (cam/tabs.ts);
  // `count` is set only because TabDef.count is required even under
  // "spacing". Height is capped at half the stock so tabs don't dominate
  // thin material.
  if (
    op.type === "profile" &&
    op.side === "outside" &&
    spec.depth === "through" &&
    spec.tabs !== false
  ) {
    op.tabs = {
      enabled: true,
      strategy: "spacing",
      count: 4,
      spacing: 40,
      // Sized against THIS op's cutter (after applySmallToolScaling), not a
      // constant — the tool machines its own diameter out of every tab, so a
      // fixed width leaves nothing standing for any tool at or above it. See
      // cam/tabs.tabWidthFor.
      width: tabWidthFor(op.diameter),
      height: Math.min(2, doc.stockThickness / 2),
    };
  }
  return op;
}

/**
 * The thread mill for `op`: the user's own that can cut it, else their first one, and
 * pre-flight says why that cannot. With none at all, the example, which pre-flight
 * asks to have replaced by the real one's numbers.
 */
function threadMillFor(op: CAMOperation, hole: number, library: readonly ToolDef[], unit: Unit): ToolDef {
  const able = library.filter(
    (t) => t.toolType === "thread-mill" && !("problem" in planThread(threadCut(op, hole), threadCutter({ ...op, ...t }))),
  );
  return (
    firstToolOfType(able, "thread-mill", unit) ??
    firstToolOfType(library, "thread-mill", unit) ??
    STARTER_THREAD_MILL
  );
}

/** `spec` as a drill toolpath, when it is for round holes and the library has the drill for them. */
function drilledIfHeld(
  doc: CADDocument,
  spec: OpSuggestion,
  library: readonly ToolDef[] | undefined,
): OpSuggestion {
  const d = spec.drillDiameter;
  if (!library || doc.isLaser || d === undefined || d > DRILL_MAX_MM) return spec;
  const drill = pickLibraryTool(libraryInJob(library, doc.tools, doc.material), {
    toolType: "drill",
    preferred: d,
  });
  return drill ? { ...spec, kind: "drill", toolDiameter: d, maxToolDiameter: undefined } : spec;
}

/**
 * Build the operations for every suggestion in `sketch`, honouring the
 * document's machine kind. Must run AFTER the sketch's entities are committed
 * to `doc` — pocket regions are seeded against the live document geometry.
 */
export function buildSuggestedOps(
  doc: CADDocument,
  sketch: Sketch,
  library?: readonly ToolDef[],
  kerfWidth?: number,
  suggestions: readonly OpSuggestion[] = sketch.opSuggestions,
): CAMOperation[] {
  const ops: CAMOperation[] = [];
  for (const asked of suggestions) {
    const spec = drilledIfHeld(doc, asked, library);
    const op = buildOp(
      doc,
      spec,
      spec.targets.map((t) => t.id),
      { library, kerfWidth },
    );
    if (op) ops.push(op);
  }
  orderInsideOut(ops, doc);
  assignToolNumbers(doc, ops, library);
  return ops;
}

/**
 * Order a generator's operations INSIDE-OUT: anything that works within a shape
 * runs before the cut that frees that shape.
 *
 * Cutting an outline severs the part from the sheet, so every hole, pocket and
 * engraving inside it has to happen first. Generators declared it the other way
 * round, and Apollo's `cut-free-before-finish` check reported them — the app
 * warning about jobs the app itself had just written. The finger box pocketed
 * grooves into five panels it had already cut loose; the spur gear bored its
 * centre after freeing the gear.
 *
 * Containment, not category, is the rule, and the gear is why: BOTH of its ops
 * are through profiles, so a simple "cutouts last" partition leaves them exactly
 * as they were. What decides the order is that the bore sits inside the body.
 *
 * Containment is judged on bounds — enough for generator output, which nests
 * plain shapes, and cheap. Where it could disagree with the linter's polygon
 * test, the guard is `test/generatorOps.test.ts`, which asserts the linter is
 * SILENT for every generator rather than asserting this function's own opinion.
 *
 * A stable topological order: ops with nothing inside them keep their declared
 * sequence, so a generator that cares about the order among its inner passes
 * still gets it.
 */
export function orderInsideOut(ops: CAMOperation[], doc: CADDocument): void {
  if (ops.length < 2) return;
  const stock = { thickness: doc.stockThickness, isLaser: doc.isLaser };
  const boundsOf = (op: CAMOperation): Bounds | null => {
    let b: Bounds | null = null;
    for (const id of op.entityIds) {
      const e = doc.entities.find((x) => x.id === id);
      if (!e) continue;
      const q = e.bounds();
      b = b
        ? {
            min: { x: Math.min(b.min.x, q.min.x), y: Math.min(b.min.y, q.min.y) },
            max: { x: Math.max(b.max.x, q.max.x), y: Math.max(b.max.y, q.max.y) },
          }
        : q;
    }
    return b;
  };
  const bounds = new Map(ops.map((op) => [op.id, boundsOf(op)]));
  const contains = (outer: Bounds | null | undefined, inner: Bounds | null | undefined): boolean =>
    !!outer &&
    !!inner &&
    outer.min.x <= inner.min.x + 1e-9 &&
    outer.min.y <= inner.min.y + 1e-9 &&
    outer.max.x >= inner.max.x - 1e-9 &&
    outer.max.y >= inner.max.y - 1e-9 &&
    // Strictly bigger somewhere, or an op would be held back by its own twin.
    (outer.max.x - outer.min.x > inner.max.x - inner.min.x + 1e-9 ||
      outer.max.y - outer.min.y > inner.max.y - inner.min.y + 1e-9);

  // A row of holes is wider than the thread in one of them, and comes before it all the same.
  const threadsHoleOf = (thread: CAMOperation, op: CAMOperation): boolean =>
    thread.type === "thread" && thread.entityIds.some((id) => op.entityIds.includes(id));

  /** Ops that must run before `op`: everything sitting inside what it frees. */
  const waitsFor = (op: CAMOperation): CAMOperation[] =>
    seversOutline(op, stock)
      ? ops.filter(
          (other) => other !== op && !threadsHoleOf(other, op) && contains(bounds.get(op.id), bounds.get(other.id)),
        )
      : [];

  const done = new Set<CAMOperation>();
  const order: CAMOperation[] = [];
  // Small n (a generator emits two or three), so a plain ready-scan is clearer
  // than a graph. A cycle cannot starve it: the fallback emits the first op left.
  while (order.length < ops.length) {
    const next =
      ops.find((op) => !done.has(op) && waitsFor(op).every((d) => done.has(d))) ??
      ops.find((op) => !done.has(op))!;
    done.add(next);
    order.push(next);
  }
  ops.length = 0;
  ops.push(...order);
}

/**
 * Give each distinct cutter in `ops` its own tool number, reusing the number a
 * cutter already has in `doc` and never taking one another cutter holds.
 *
 * `buildOp` cannot do this: it sees one suggestion at a time, so every op came
 * out on `DEFAULTS.toolNumber`. A generator asking for two tools — the finger
 * box's ⌀6 profile and its groove pocket, the gear's root gap and bore, the
 * kumiko lattice and its frame — therefore produced a job Apollo refuses with
 * `tool-number-collision`, which is to say the app handed the user a program
 * its own pre-flight would not let out of the door.
 *
 * Reusing an existing number matters as much as avoiding one: inserting a
 * generator whose profile is the same ⌀6 end mill an earlier toolpath already
 * runs as T1 must stay T1, or the program pauses for a tool change that is not
 * one. Same cutter, same number; different cutter, different number.
 *
 * Mutates in place — the ops are about to be committed in one history step and
 * a second list to keep in step is the drift this file already avoids.
 */
export function assignToolNumbers(
  doc: CADDocument,
  ops: CAMOperation[],
  library: readonly ToolDef[] = [],
): void {
  // An op running a numbered library tool takes that tool's number, unless the
  // job already holds it for another cutter (`toolNumberInJob`). Placed first,
  // in order, so the rest are numbered around them.
  const placed: CAMOperation[] = [...doc.operations];
  const numbered = new Map<string, ToolDef>();
  for (const t of libraryInJob(library, doc.tools, doc.material)) if (typeof t.number === "number") numbered.set(t.id, t);
  const fromLibrary = (op: CAMOperation): boolean => op.toolId !== undefined && numbered.has(op.toolId);
  for (const op of ops) {
    if (!fromLibrary(op)) continue;
    if (op.paramExprs?.toolNumber === undefined) {
      const tool = numbered.get(op.toolId as string) as ToolDef;
      op.toolNumber = toolNumberInJob(resolveOpTool(op, doc.tools), tool.number, placed, doc.tools, library);
    }
    placed.push(op);
  }

  const byCutter = new Map<string, number>();
  const taken = new Set<number>();
  for (const existing of placed) {
    const key = cutterKey(resolveOpTool(existing, doc.tools));
    if (!byCutter.has(key)) byCutter.set(key, existing.toolNumber);
    taken.add(existing.toolNumber);
  }
  // A library tool's number belongs to that tool whether or not this job runs
  // it yet. A cutter the library does not have must not be handed it, or the
  // first toolpath that loads that tool clashes with this one.
  const reserved = new Set<number>();
  for (const t of library) if (typeof t.number === "number") reserved.add(t.number);

  let next = 1;
  for (const op of ops) {
    if (fromLibrary(op)) continue;
    const key = cutterKey(resolveOpTool(op, doc.tools));
    const known = byCutter.get(key);
    if (known !== undefined) {
      op.toolNumber = known;
      continue;
    }
    while (taken.has(next) || reserved.has(next)) next++;
    op.toolNumber = next;
    byCutter.set(key, next);
    taken.add(next);
  }
}

/**
 * Where a cut an edit brought goes among the toolpaths there are: where it would be had the
 * part been inserted so. Before the first toolpath that
 *  - cuts what the part declares after it: a recess comes before the hole in its floor;
 *  - frees the piece it is in ({@link orderInsideOut}): a rabbet runs out past the panel's
 *    edge, so it is not inside the outline, which is all pre-flight goes by;
 *  - pre-flight would report it running after.
 */
export function insertIndexForNewCut(doc: CADDocument, sketch: Sketch, op: CAMOperation): number {
  const at = sketch.opSuggestions.findIndex((s) => s.name === op.name);
  const later = new Set(sketch.opSuggestions.slice(at + 1).flatMap((s) => s.targets.map((t) => t.id)));
  for (const id of op.entityIds) later.delete(id);
  const first = doc.operations.findIndex((o) => {
    if (o.entityIds.some((id) => later.has(id))) return true;
    const pair = [o, op];
    orderInsideOut(pair, doc);
    return pair[0] === op;
  });
  const checked = insertIndexForNewOp(doc, op);
  return first < 0 ? checked : Math.min(first, checked);
}
