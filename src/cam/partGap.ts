/**
 * Room for the cutter between parts, while they are dragged.
 *
 * Object snap knows edges. Two parts that are cut out must not share one: the
 * cutter runs beside each part and takes its own width, so parts snapped edge to
 * edge cut into each other. That is what happened to someone rearranging a nested
 * cabinet sheet by hand. So a part that a profile cuts out snaps ONE CUT away from
 * its neighbour instead (there both share a single cut line), and the snaps that
 * would put it closer are left out.
 *
 * Judged on the parts' boxes, which is what a rectangle is and never too close for
 * any other shape. What a drag leaves too close all the same is marked on the
 * drawing from the real outlines: `profileCutInto` in cam/lint.ts, the export
 * check's own answer.
 */

import type { AlignmentGuide } from "../core/alignmentGuides";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import type { Bounds, EntityId } from "../model/entities";
import { finishAllowance } from "./finishAllowance";
import { nominalSets } from "./machinability";
import { scanParts } from "./nest/nestDoc";
import { resolveOpTool } from "./types";

interface PartBox {
  box: Bounds;
  /** How far past the outline the widest cut round it reaches, mm. 0 = not cut out. */
  reach: number;
}

export interface PartGapRule {
  moving: PartBox[];
  still: PartBox[];
}

/** The export check calls a cut this far into a neighbour a graze, not a collision. */
const GRAZE = 0.02;
/** Parts lying over each other by more than this are not side by side at all. */
const OVER = 0.01;

/**
 * The rule for dragging `moving`, or null when it has nothing to say: no part cut
 * out by a profile is being dragged past another, or the job is not milled flat.
 * Finds every part in the drawing, so ask once per drag.
 */
export function partGapRule(
  doc: CADDocument,
  moving: ReadonlySet<EntityId>,
): PartGapRule | null {
  if (doc.isLaser || doc.isRotary || doc.isTufting) return null;
  const reachOf = new Map<EntityId, number>();
  for (const raw of doc.operations) {
    if (raw.type !== "profile" || raw.side === "inside") continue;
    const op = resolveOpTool(raw, doc.tools);
    if (!(op.diameter > 0)) continue;
    const reach = op.side === "on" ? op.diameter / 2 : op.diameter + finishAllowance(op);
    for (const set of nominalSets(doc, raw))
      for (const id of set.ids) reachOf.set(id, Math.max(reach, reachOf.get(id) ?? 0));
  }
  if (reachOf.size === 0) return null;

  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const rule: PartGapRule = { moving: [], still: [] };
  for (const part of scanParts(doc).parts) {
    const moved = part.outlineIds.filter((id) => moving.has(id)).length;
    // Half an outline dragged is a shape being changed, not a part being moved.
    if (moved > 0 && moved < part.outlineIds.length) continue;
    const boxes = part.outlineIds.flatMap((id) => byId.get(id)?.bounds() ?? []);
    if (boxes.length === 0) continue;
    (moved > 0 ? rule.moving : rule.still).push({
      box: {
        min: {
          x: Math.min(...boxes.map((b) => b.min.x)),
          y: Math.min(...boxes.map((b) => b.min.y)),
        },
        max: {
          x: Math.max(...boxes.map((b) => b.max.x)),
          y: Math.max(...boxes.map((b) => b.max.y)),
        },
      },
      reach: Math.max(0, ...part.outlineIds.map((id) => reachOf.get(id) ?? 0)),
    });
  }
  const cut = (p: PartBox): boolean => p.reach > 0;
  const speaks = rule.moving.some(cut)
    ? rule.still.length > 0
    : rule.moving.length > 0 && rule.still.some(cut);
  return speaks ? rule : null;
}

type Axis = "x" | "y";
const other = (k: Axis): Axis => (k === "x" ? "y" : "x");

/** Clear space between the two along `k`, negative when they overlap there. */
const apart = (a: Bounds, b: Bounds, k: Axis, d: Vec2): number =>
  Math.max(b.min[k] - (a.max[k] + d[k]), a.min[k] + d[k] - b.max[k]);

/** Whether the drag `d` leaves two parts side by side with less than a cut between them. */
export function crowds(rule: PartGapRule, d: Vec2): boolean {
  return rule.moving.some((a) =>
    rule.still.some((b) => {
      const gap = Math.max(a.reach, b.reach);
      const dx = apart(a.box, b.box, "x", d);
      const dy = apart(a.box, b.box, "y", d);
      if (gap <= 0 || Math.max(dx, dy) < -OVER) return false;
      return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) < gap - GRAZE;
    }),
  );
}

export interface GapSnap {
  delta: Vec2;
  /** The gap held along each axis, mm. Null where the drag is free. */
  gap: { x: number | null; y: number | null };
  /** The line the cutter goes down between the parts, one for each axis held. */
  guides: AlignmentGuide[];
}

/**
 * Move the drag so that parts within `tol` mm of being one cut apart are exactly
 * that. A part already closer than a cut is held there the whole way in, until it
 * lies over its neighbour by more than `tol`: then it is being taken past.
 */
export function snapToGap(rule: PartGapRule, d: Vec2, tol: number): GapSnap {
  interface Hit {
    to: number;
    gap: number;
    a: Bounds;
    b: Bounds;
  }
  const near = (k: Axis, at: Vec2): Hit | null => {
    let best: Hit | null = null;
    for (const a of rule.moving)
      for (const b of rule.still) {
        const gap = Math.max(a.reach, b.reach);
        // Only parts that face each other along this axis can get in each other's way.
        if (gap <= 0 || apart(a.box, b.box, other(k), at) >= gap - GRAZE) continue;
        const reach = apart(a.box, b.box, k, at) < gap ? gap + tol : tol;
        for (const to of [b.box.max[k] + gap - a.box.min[k], b.box.min[k] - gap - a.box.max[k]]) {
          const off = Math.abs(to - at[k]);
          if (off <= reach && (!best || off < Math.abs(best.to - at[k])))
            best = { to, gap, a: a.box, b: b.box };
        }
      }
    return best;
  };
  const out: GapSnap = { delta: { ...d }, gap: { x: null, y: null }, guides: [] };
  const x = near("x", d);
  const y = near("y", d);
  if (!x && !y) return out;
  // The smaller step first. It can be all that was needed: then the parts no longer
  // face each other along the other axis, and it stays free.
  const first: Axis = !y || (x && Math.abs(x.to - d.x) <= Math.abs(y.to - d.y)) ? "x" : "y";
  const held: { k: Axis; hit: Hit }[] = [];
  for (const k of [first, other(first)]) {
    const hit = near(k, out.delta);
    if (!hit) continue;
    out.delta[k] = hit.to;
    out.gap[k] = hit.gap;
    held.push({ k, hit });
  }
  for (const { k, hit } of held) {
    const o = other(k);
    const before = hit.a.max[k] + out.delta[k] <= hit.b.min[k];
    out.guides.push({
      axis: k,
      coord: before ? hit.b.min[k] - hit.gap / 2 : hit.b.max[k] + hit.gap / 2,
      from: Math.min(hit.a.min[o] + out.delta[o], hit.b.min[o]),
      to: Math.max(hit.a.max[o] + out.delta[o], hit.b.max[o]),
    });
  }
  return out;
}
