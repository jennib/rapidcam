/**
 * Where a profile's lead-in and lead-out may go.
 *
 * A lead cuts. It is asked for as a length, and was posted at that length whatever stood
 * there: in a slot little wider than the bit its arc went into the far wall, on a round
 * hole a straight one went off along the tangent into the wall beside it, and on a sheet
 * of nested parts it reached into the next part. The emitter (`gcode.ts`) and the 3D
 * preview (`stockRasterizer.ts`) both ask here, so what is shown is what is cut.
 */
import { pointInPolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { nominalSets } from "./machinability";
import { leadInGeo, signedArea } from "./offset";
import { distToSeg } from "./tabs";
import type { CAMOperation } from "./types";

type LeadType = "none" | "arc" | "linear";
export interface Lead {
  type: LeadType;
  length: number;
}
const NONE: Lead = { type: "none", length: 0 };

/** How far (mm) a lead may stray past the lap it leads to. */
const TOL = 0.02;
/** A lead shorter than this (mm) is not worth having. */
const SHORTEST = 0.5;

/**
 * Reorient a profile toolpath loop so it travels in the requested cut direction,
 * assuming a clockwise (M3) spindle. Climb keeps the freshly-cut wall behind the
 * tool; the winding that achieves it flips with the cut side:
 *   climb → CCW inside, CW outside;   conventional → the reverse.
 * Unset leaves the loop as-is (byte-identical to pre-toggle output).
 */
export function orientForCut(loop: Vec2[], op: CAMOperation): Vec2[] {
  const wantCCW = cutsCCW(op);
  if (wantCCW === null) return loop;
  const isCCW = signedArea(loop) >= 0;
  return isCCW === wantCCW ? loop : [...loop].reverse();
}

/** Which way round the op's cut direction has a closed profile run, or null when it has none. */
export function cutsCCW(op: Pick<CAMOperation, "cutDirection" | "side">): boolean | null {
  if (op.cutDirection !== "climb" && op.cutDirection !== "conventional") return null;
  // On the line the cutter is buried full width — both flanks cut at once, one
  // climbing and one conventional — so there is no direction to choose.
  if (op.side === "on") return null;
  return op.cutDirection === "climb" ? op.side === "inside" : op.side === "outside";
}

/** True when a profile is cut with a lead in or out. On the line there is no side to come from. */
export function hasLead(op: Pick<CAMOperation, "leadIn" | "leadOut" | "side">): boolean {
  if (op.side === "on") return false;
  return (op.leadIn?.type ?? "none") !== "none" || (op.leadOut?.type ?? "none") !== "none";
}

/** The outlines an operation cuts round, which its leads have to keep clear of. */
export function leadNeighbours(doc: Pick<CADDocument, "entities">, op: CAMOperation): Vec2[][] {
  const wanted = (l: CAMOperation["leadIn"]) => (l?.type ?? "none") !== "none";
  if (op.type !== "profile" || op.side !== "outside") return [];
  if (!wanted(op.leadIn) && !wanted(op.leadOut)) return [];
  return nominalSets(doc, op).flatMap((s) => s.paths);
}

/**
 * The leads for one lap: as asked for where there is room, shorter where there is less,
 * and none where a short one does not fit either. `path` starts where the leads meet it.
 */
export function fitLeads(
  path: Vec2[],
  op: CAMOperation,
  neighbours: readonly Vec2[][],
): { in: Lead; out: Lead; shortened: boolean } {
  const asked = (l: CAMOperation["leadIn"]): Lead => {
    const type = op.side === "on" ? "none" : (l?.type ?? "none");
    return type === "none" ? NONE : { type, length: l?.length ?? 2 };
  };
  const side = op.side === "inside" ? "inside" : "outside";
  const [wantIn, wantOut] = [asked(op.leadIn), asked(op.leadOut)];
  const r = op.diameter / 2;
  // Only what the cutter could touch: a sheet can hold hundreds of parts, and measuring to
  // every edge of each took seconds. A quarter turn ends 1.42 of its radius from its start.
  const reach = 1.5 * Math.max(wantIn.length, wantOut.length) + r;
  const near = path.length < 3 ? [] : neighbours.filter((o) => o.length >= 3 && within(path[0], o, reach));
  const start = near.map((o) => clearance(path[0], o));

  const allowed = (p: Vec2): boolean => {
    const onWaste = pointInPolygon(p, path) === (side === "inside");
    if (!onWaste && !path.some((a, i) => distToSeg(p, a, path[(i + 1) % path.length]) <= TOL))
      return false;
    // Not nearer to any part than its cut goes anyway.
    return near.every((o, k) => clearance(p, o) >= Math.min(r, start[k]) - TOL);
  };
  const roomFor = (lead: Lead, end: "in" | "out"): Lead => {
    if (lead.type === "none" || !(lead.length > 0) || path.length < 3) return lead;
    for (let length = lead.length; ; length *= 0.75) {
      if (leadPoints(path, lead.type, length, end, side).every(allowed))
        return { type: lead.type, length };
      if (length * 0.75 < SHORTEST) return NONE;
    }
  };
  const [leadIn, leadOut] = [roomFor(wantIn, "in"), roomFor(wantOut, "out")];
  return {
    in: leadIn,
    out: leadOut,
    shortened: leadIn.length < wantIn.length || leadOut.length < wantOut.length,
  };
}

/** Said in the program when a lead is not as long as it was asked to be. */
export const LEAD_SHORTENED =
  "; a lead is shorter than asked for, or left out: at full length it would cut into the part or the one next to it";

/** Points along the cutter's way in or out. */
function leadPoints(
  path: Vec2[],
  type: "arc" | "linear",
  length: number,
  end: "in" | "out",
  side: "inside" | "outside",
): Vec2[] {
  const g = leadInGeo(path, length, side);
  if (!g) return [];
  const s = path[0];
  const [tx, ty] = end === "in" ? [-g.tx, -g.ty] : [g.etx, g.ety];
  const [nx, ny] = end === "in" ? [g.nx, g.ny] : [g.enx, g.eny];
  const steps = Math.max(8, Math.min(64, Math.ceil(length * 4)));
  return Array.from({ length: steps }, (_, i) => {
    const u = (i + 1) / steps;
    if (type === "linear") return { x: s.x + tx * length * u, y: s.y + ty * length * u };
    // A quarter turn about the point `length` off the lap, square to it.
    const a = (u * Math.PI) / 2;
    const along = length * Math.sin(a);
    const off = length * (1 - Math.cos(a));
    return { x: s.x + tx * along + nx * off, y: s.y + ty * along + ny * off };
  });
}

/** Whether `p` is inside the box round `outline` made `by` bigger all round. */
function within(p: Vec2, outline: readonly Vec2[], by: number): boolean {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of outline) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return p.x > x0 - by && p.x < x1 + by && p.y > y0 - by && p.y < y1 + by;
}

/** How far `p` is outside a closed outline; below zero inside it. */
function clearance(p: Vec2, outline: readonly Vec2[]): number {
  let d = Infinity;
  for (let i = 0; i < outline.length; i++)
    d = Math.min(d, distToSeg(p, outline[i], outline[(i + 1) % outline.length]));
  return pointInPolygon(p, outline as Vec2[]) ? -d : d;
}
