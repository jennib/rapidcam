/**
 * Where the end of a line goes, for every tool that draws one straight line after
 * another: level or upright when it is nearly so, and attached to what it ends on.
 *
 * Nearly is a few pixels, as for every other alignment, and never an angle: over a
 * long line one degree is many pixels, and that is a taper someone meant. The
 * preview shows a mark on the line (`straightMark`), and Ctrl turns it off.
 */

import {
  type AlignmentGuide,
  type AlignmentTarget,
  extractAlignmentTargets,
  findAlignmentGuidesForPoint,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { intersectionsNear } from "../core/intersect";
import { dist, distSq, type Vec2 } from "../core/vec2";
import { orthoConstraintFor, orthoSnap } from "../input/snapping";
import { STOCK_ENTITY_ID } from "../model/document";
import { LineEntity, RectEntity, type SnapPoint } from "../model/entities";
import type { PreviewShape } from "../view/overlay";
import type { ToolContext, ToolPointerEvent } from "./tool";

export interface LineEnd {
  pos: Vec2;
  /** What the end is attached to there. */
  snap: SnapPoint | null;
  guides: AlignmentGuide[];
}

/** The point `e` is at, as the end of a line from `from` (null before there is one). */
export function lineEnd(
  e: ToolPointerEvent,
  ctx: ToolContext,
  from: Vec2 | null,
  /** The corners drawn before `from`. */
  earlier: Vec2[] = [],
): LineEnd {
  const targets = extractAlignmentTargets(ctx.doc, undefined, earlier);
  const near = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
  if (!from) return { ...near, snap: e.snap };

  if (e.shiftKey) {
    const pos = orthoSnap(from, near.pos);
    if (!e.snap) return { pos, snap: null, guides: near.guides };
    const kept = resolveShiftedSnap(e.snap, pos);
    if (kept) return { pos, snap: kept, guides: near.guides };
    return whereItMeets(e.snap, from, pos, pos, ctx) ?? { pos, snap: null, guides: [] };
  }
  if (e.ctrlKey) return { pos: e.world, snap: e.snap, guides: [] };

  // The line's own start comes before anything else it could line up with: a few
  // pixels off another shape's edge is no reason for a crooked line.
  const own = findAlignmentGuidesForPoint(e.worldRaw, [pointTarget(from)], ctx.view).guides[0];
  if (!own) return { ...near, snap: e.snap };
  const level = own.axis === "y";
  if (!e.snap) {
    const pos = level ? { x: near.pos.x, y: from.y } : { x: from.x, y: near.pos.y };
    return { pos, snap: null, guides: [own, ...near.guides.filter((g) => g.axis !== own.axis)] };
  }
  const along = level ? { x: e.worldRaw.x, y: from.y } : { x: from.x, y: e.worldRaw.y };
  return whereItMeets(e.snap, from, along, e.snap.pos, ctx) ?? { ...near, snap: e.snap };
}

/** The level or upright line from `from` through `along`, where it meets what `snap` is on. */
function whereItMeets(
  snap: SnapPoint,
  from: Vec2,
  along: Vec2,
  near: Vec2,
  ctx: ToolContext,
): LineEnd | null {
  // Only a place somewhere along an edge or a rim can give way. A corner is a corner.
  if (snap.kind !== "pointOnLine" && snap.kind !== "nearest") return null;
  const reach = ctx.view.toWorldLen(ctx.snap.pixelTolerance);
  const length = dist(from, along);
  if (length < 1e-9) return null;
  const on = snap.entityId === STOCK_ENTITY_ID ? stockShape(ctx) : ctx.doc.entities.find((x) => x.id === snap.entityId);
  if (!on) return null;
  const k = 1 + (2 * reach) / length;
  const line = new LineEntity(from, {
    x: from.x + (along.x - from.x) * k,
    y: from.y + (along.y - from.y) * k,
  });
  const hits = intersectionsNear([on, line], near, reach)
    .map((h) => h.pos)
    .filter((p) => dist(p, from) > reach / 2)
    .sort((p, q) => dist(p, near) - dist(q, near));
  if (hits.length === 0) return null;
  // To the last digit, or the line would not count as level.
  const pos = along.y === from.y ? { x: hits[0].x, y: from.y } : { x: from.x, y: hits[0].y };
  const guides = findAlignmentGuidesForPoint(pos, [pointTarget(from)], ctx.view).guides;
  return { pos, snap: { ...snap, pos }, guides };
}

/** What `snap` was on, if the end is still there once Shift has made the line straight. */
export function resolveShiftedSnap(snap: SnapPoint | null, world: Vec2): SnapPoint | null {
  if (!snap) return null;
  return distSq(snap.pos, world) <= 1e-4 ? snap : null;
}

function pointTarget(p: Vec2): AlignmentTarget {
  return { kind: "entity", bounds: { min: { ...p }, max: { ...p } }, xLines: [p.x], yLines: [p.y] };
}

function stockShape(ctx: ToolContext): RectEntity | null {
  const r = ctx.doc.stockRect;
  return r ? new RectEntity({ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y + r.height }) : null;
}

/** The mark on a line being drawn that will be kept level or upright. */
export function straightMark(a: Vec2, b: Vec2): PreviewShape[] {
  const kept = dist(a, b) > 1e-6 ? orthoConstraintFor(a, b) : null;
  if (!kept) return [];
  return [{ kind: "constraint", pos: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, constraint: kept }];
}
