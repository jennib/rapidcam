/**
 * The Thread toolpath: a toolpath's fields turned into threads (cam/thread.ts), and
 * what the job around it has made ready for them.
 *
 * The circle picked IS the hole. The hole is made by its own toolpath first (Drill, or
 * Profile inside), as in Vectric and Fusion: a thread mill is a tooth on a thin neck
 * and cannot cut a hole for itself.
 */

import { formatLength, type Unit } from "../core/units";
import type { CADDocument } from "../model/document";
import { CircleEntity } from "../model/entities";
import { machinableEntityMap } from "./machinable";
import { expandOpPatternTargets } from "./patternExpand";
import { n } from "./postprocessors/base";
import {
  planThread,
  THREAD_SIZES,
  type ThreadCut,
  type ThreadCutter,
  type ThreadPlan,
  type ThreadProblem,
  type ThreadSize,
  threadMoves,
} from "./thread";
import { orderDrillPoints } from "./traverseOptimize";
import { type CAMOperation, DEFAULTS, opTargetEntityIds, resolveOpTool, type ToolDef } from "./types";

/**
 * The thread mill a Thread toolpath starts with when the library has none. An example,
 * not a product: it cuts M5, M6, M8, 1/4-20 and 5/16-18, slowly. A neck that is really thicker
 * than this rubs and breaks the tool, so pre-flight asks for the real numbers for as
 * long as a toolpath runs on it ({@link isStarter}).
 */
export const STARTER_THREAD_MILL: ToolDef = {
  id: "starter-thread-mill",
  name: "Example 4mm Thread Mill",
  unit: "mm",
  toolType: "thread-mill",
  diameter: 4,
  tipFlat: 0,
  neckDiameter: 2.2,
  reach: 14,
  feedrate: 250,
  plungeRate: 200,
  spindleSpeed: 12000,
  safeZ: 5,
};

/** Still the example, untouched. Any edit in the toolpath unlinks it from this id. */
export function isStarter(raw: CAMOperation, op: CAMOperation): boolean {
  return (
    raw.toolId === STARTER_THREAD_MILL.id &&
    (["diameter", "neckDiameter", "reach", "tipFlat"] as const).every((k) => op[k] === STARTER_THREAD_MILL[k])
  );
}

/** "M6 x 1", or the diameter and pitch of any other size. */
export function threadName(op: Pick<CAMOperation, "threadDiameter" | "threadPitch">, unit: Unit): string {
  const d = op.threadDiameter ?? DEFAULTS.threadDiameter;
  const p = op.threadPitch ?? DEFAULTS.threadPitch;
  return knownSize(d, p)?.label ?? `${formatLength(d, unit)} x ${formatLength(p, unit)} ${unit}`;
}

/** The table's thread of this diameter and pitch, if it is one. */
export function knownSize(diameter: number, pitch: number): ThreadSize | undefined {
  return THREAD_SIZES.find((s) => Math.abs(s.diameter - diameter) < 0.01 && Math.abs(s.pitch - pitch) < 0.001);
}

/**
 * The cutter of a toolpath already resolved against the job's tools. A neck or a reach
 * nobody gave stays "not a number" and the plan refuses it: guessing either breaks
 * the bit. A tip nobody gave counts as sharp, which can only make a thread loose.
 */
export function threadCutter(op: CAMOperation): ThreadCutter {
  return {
    diameter: op.diameter,
    tipFlat: op.tipFlat ?? DEFAULTS.tipFlat,
    neckDiameter: op.neckDiameter ?? Number.NaN,
    reach: op.reach ?? Number.NaN,
  };
}

/** The thread a toolpath asks for, in a hole this wide (mm across). */
export function threadCut(op: CAMOperation, hole: number): ThreadCut {
  return {
    diameter: op.threadDiameter ?? DEFAULTS.threadDiameter,
    pitch: op.threadPitch ?? DEFAULTS.threadPitch,
    hand: op.threadHand === "left" ? "left" : "right",
    hole,
    depth: Math.abs(op.depth),
    larger: op.threadLarger ?? DEFAULTS.threadLarger,
    passes: op.threadPasses ?? DEFAULTS.threadPasses,
    springPass: op.threadSpringPass !== false,
  };
}

/** The hole to make before cutting this thread, mm: the tap drill, or one pitch under for any other size. */
export function threadHoleSize(diameter: number, pitch: number): number {
  return knownSize(diameter, pitch)?.hole ?? diameter - pitch;
}

/** The circles a toolpath cuts, a followed pattern's copies included. */
export function holesOf(op: CAMOperation, doc: CADDocument): CircleEntity[] {
  const entities = machinableEntityMap(doc);
  return [...new Set(expandOpPatternTargets(op, doc).entityIds)]
    .map((id) => entities.get(id))
    .filter((e): e is CircleEntity => e instanceof CircleEntity && !e.isConstruction);
}

const WHY: Record<ThreadProblem, string> = {
  "bad-size": "the thread or the cutter has a size missing or that cannot be right",
  "cutter-too-wide": "the cutter does not go down the hole",
  "tip-too-wide": "the cutter's tooth is too blunt for this pitch",
  "neck-rubs": "the cutter's neck would rub on the hole",
  "too-deep": "the thread is deeper than the cutter reaches",
  "hole-too-wide": "the hole is too wide for this thread",
};

/** `op` resolved and pattern-expanded, as the program writer hands every toolpath on. */
export function threadGcode(
  op: CAMOperation,
  circles: CircleEntity[],
  isRotary: boolean,
  ox: number,
  oy: number,
  zOff: number,
): string[] {
  if (isRotary) return ["; NOTE: thread milling needs flat stock, not a cylinder - skipped"];
  if (op.toolType !== "thread-mill") return ["; NOTE: a thread needs a thread mill - skipped"];
  if (circles.length === 0) return ["; NOTE: a thread needs a circle, the hole it goes in - skipped"];
  const cutter = threadCutter(op);
  const size = threadCut(op, 0);
  const lines = [
    `; Thread: ${n(size.diameter)} x ${n(size.pitch)}mm ${size.hand}-hand, in a hole that is already there`,
    `; Feeds are for the middle of the tool: its edge goes at ${n(op.feedrate)} mm/min`,
  ];
  for (const c of orderDrillPoints(circles, (e) => e.center, { x: ox, y: oy })) {
    const cut = threadCut(op, c.radius * 2);
    const plan = planThread(cut, cutter);
    if ("problem" in plan) {
      lines.push(`; NOTE: hole at X${n(c.center.x - ox)} Y${n(c.center.y - oy)} skipped - ${WHY[plan.problem]}`);
      continue;
    }
    lines.push(...threadMoves(c.center.x, c.center.y, cut, cutter, plan, op, ox, oy, zOff));
  }
  return lines;
}

/** How deep a toolpath leaves a hole at its full width, mm, or null when it does not make holes. */
export function holeDepth(op: CAMOperation): number | null {
  if (op.type === "drill") {
    const point =
      op.toolType === "drill"
        ? op.diameter / 2 / Math.tan(((op.tipAngle ?? DEFAULTS.tipAngle) * Math.PI) / 360)
        : 0;
    return Math.abs(op.depth) - point;
  }
  if (op.type === "pocket" || (op.type === "profile" && op.side === "inside")) return Math.abs(op.depth);
  return null;
}

export interface ThreadHole {
  id: string;
  /** mm across, as drawn. */
  hole: number;
  cut: ThreadCut;
  plan: ThreadPlan | { problem: ThreadProblem };
  /** The deepest an earlier toolpath makes this hole, mm; null when none does. */
  made: number | null;
}

/** Every hole of a Thread toolpath with its plan and what an earlier toolpath made there. */
export function threadHoles(doc: CADDocument, raw: CAMOperation): ThreadHole[] {
  const op = resolveOpTool(raw, doc.tools);
  const cutter = threadCutter(op);
  const at = doc.operations.findIndex((o) => o.id === raw.id);
  const before = doc.operations
    .slice(0, at < 0 ? undefined : at)
    .filter((o) => (o.face ?? "top") === (raw.face ?? "top"))
    .map((o) => {
      const r = resolveOpTool(o, doc.tools);
      return { depth: holeDepth(r), ids: new Set(opTargetEntityIds(expandOpPatternTargets(r, doc))) };
    });
  return holesOf(op, doc).map((c) => {
    const cut = threadCut(op, c.radius * 2);
    const depths = before.flatMap((b) => (b.depth !== null && b.ids.has(c.id) ? [b.depth] : []));
    return {
      id: c.id,
      hole: cut.hole,
      cut,
      plan: planThread(cut, cutter),
      made: depths.length > 0 ? Math.max(...depths) : null,
    };
  });
}
