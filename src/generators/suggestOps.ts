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
 * regeneration keeps their entityIds valid (id-stable reconcile) but never
 * re-creates or re-tunes them.
 */

import type { CADDocument } from "../model/document";
import { type CAMOperation, DEFAULTS } from "../cam/types";
import { refsFromSeeds, seedsFromEntityIds } from "../cam/regions";
import { tabWidthFor } from "../cam/tabs";
import { uniqueId } from "../model/ids";
import type { OpSuggestion, Sketch } from "./sketch";

/** Depth in mm: explicit value, or "through" = the full stock thickness (the
 *  same `-doc.stockThickness` convention as the cam bar's "⊥ stock" button). */
function resolveDepth(doc: CADDocument, depth: number | "through"): number {
  return depth === "through" ? -doc.stockThickness : depth;
}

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
    stepdown: spec.stepdown ?? DEFAULTS.stepdown,
    stepover: DEFAULTS.stepover,
  };
}

/**
 * Build ONE operation from a spec and the ids it cuts, honouring the document's
 * machine kind. `null` when this machine has no such operation — a laser has no
 * pocket, and the geometry is left for the user rather than cut wrongly.
 *
 * Must run AFTER the entities are committed to `doc` — pocket regions are seeded
 * against the live document geometry.
 */
export function buildOp(doc: CADDocument, spec: OpSpec, entityIds: string[]): CAMOperation | null {
  if (doc.isLaser) {
    // Beam machines: profiles cut with the laser fields set (materialTest
    // precedent — toolType is required but meaningless); pockets have no
    // laser equivalent and are skipped, leaving the geometry for the user.
    if (spec.kind === "pocket") return null;
    return {
      ...baseOp(doc, spec, entityIds),
      type: spec.kind === "engrave" ? "engrave" : "profile",
      diameter: 0,
      spindleSpeed: 0,
      laserPower: DEFAULTS.laserPower,
      laserPasses: DEFAULTS.laserPasses,
    };
  }

  const op = baseOp(doc, spec, entityIds);
  applySmallToolScaling(op);
  switch (spec.kind) {
    case "pocket": {
      op.type = "pocket";
      // Seed a parametric region inside each target loop (matches how the
      // cam bar stores pockets); entityIds are kept alongside as the legacy
      // fallback and for highlighting.
      const ids = new Set(op.entityIds);
      op.regions = refsFromSeeds(doc, seedsFromEntityIds(doc, ids, new Set()));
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
 * Build the operations for every suggestion in `sketch`, honouring the
 * document's machine kind. Must run AFTER the sketch's entities are committed
 * to `doc` — pocket regions are seeded against the live document geometry.
 */
export function buildSuggestedOps(doc: CADDocument, sketch: Sketch): CAMOperation[] {
  const ops: CAMOperation[] = [];
  for (const spec of sketch.opSuggestions) {
    const op = buildOp(
      doc,
      spec,
      spec.targets.map((t) => t.id),
    );
    if (op) ops.push(op);
  }
  return ops;
}
