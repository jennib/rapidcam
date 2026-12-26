/**
 * Mirror tool: click two points to define a mirror axis; creates reflected copies
 * of all currently selected entities across that axis.
 *
 * Arcs are reflected correctly (centre + direction reversal).
 *
 * A RectEntity stays a RectEntity when the axis is vertical or horizontal, and
 * becomes a closed PolylineEntity otherwise. This used to convert every time,
 * explained as "the result is not axis-aligned" — true of a slanted axis and
 * false of the common one. Mirroring a part about its own centreline is what
 * this tool is mostly for, and that result is still axis-aligned, so converting
 * it threw away the rectangle's W/H fields, its resize handles and its indexed
 * corner treatments for nothing. `flipSelectionH/V` already kept rectangles
 * rectangular through exactly this reflection; the two agree now.
 */

import { type Vec2, dot, sub } from "../core/vec2";
import {
  type Entity,
  EllipseEntity,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  CircleEntity,
  ArcEntity,
  PolylineEntity,
  BezierEntity,
  RectEntity,
  TextEntity,
  RasterImageEntity,
  carryPartTags,
} from "../model/entities";
import { reverseNodes } from "../model/polyBezier";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";
import { ICONS } from "./icons";

// ---------------------------------------------------------------------------
// Reflection math

function reflectPt(P: Vec2, A: Vec2, d: Vec2): Vec2 {
  const v = sub(P, A);
  const proj2 = 2 * dot(v, d);
  return { x: P.x + proj2 * d.x - 2 * v.x, y: P.y + proj2 * d.y - 2 * v.y };
}

function reflectAngle(theta: number, axisAngle: number): number {
  return 2 * axisAngle - theta;
}

/** Reflected copy of `ent` across the A→B axis, or null if unsupported. Exported for tests. */
export function mirrorEntity(ent: Entity, A: Vec2, B: Vec2): Entity | null {
  const e = reflected(ent, A, B);
  if (e) {
    carryPartTags(ent, e);
    e.layerId = ent.layerId;
    if (ent.fixtureHeight !== undefined) e.fixtureHeight = ent.fixtureHeight;
  }
  return e;
}

function reflected(ent: Entity, A: Vec2, B: Vec2): Entity | null {
  const rx = B.x - A.x,
    ry = B.y - A.y;
  const len = Math.sqrt(rx * rx + ry * ry);
  if (len < 1e-9) return null;
  const d: Vec2 = { x: rx / len, y: ry / len };
  const axisAngle = Math.atan2(ry, rx);
  const r = (p: Vec2) => reflectPt(p, A, d);

  if (ent instanceof LineEntity) {
    const e = new LineEntity(r(ent.a), r(ent.b));
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof CircleEntity) {
    const e = new CircleEntity(r(ent.center), ent.radius);
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof ArcEntity) {
    // Reflect centre; swap + reflect angles to reverse arc direction.
    const e = new ArcEntity(
      r(ent.center),
      ent.radius,
      reflectAngle(ent.endAngle, axisAngle),
      reflectAngle(ent.startAngle, axisAngle),
    );
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof PolylineEntity) {
    // Reverse winding so orientation is consistent after reflection.
    const pts = [...ent.points].reverse().map(r);
    // With its rounded and cut corners, which are kept by vertex id.
    const e = new PolylineEntity(pts, ent.closed, undefined, [...ent.vertexIds].reverse());
    e.cornerRadii = new Map(ent.cornerRadii);
    e.cornerTypes = new Map(ent.cornerTypes);
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof BezierEntity) {
    const e = new BezierEntity(r(ent.p0), r(ent.p1), r(ent.p2), r(ent.p3));
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof PointEntity) {
    const e = new PointEntity(r(ent.pos));
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof EllipseEntity) {
    // An ellipse is symmetric about both its own axes, so the semi-axes are
    // unchanged and only its orientation moves: reflecting about an axis at
    // angle phi takes a direction theta to 2*phi - theta. The same rule the
    // image branch below uses, and what `applyFlipH` does for the special case
    // of a vertical axis.
    const e = new EllipseEntity(r(ent.center), ent.rx, ent.ry, reflectAngle(ent.angle, axisAngle));
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof PolyBezierEntity) {
    // Reflect every point, then reverse — the same winding correction the
    // polyline branch makes, for the same reason. Reversing a chain swaps each
    // node's two handles with it (`reverseNodes`), which is why that is not
    // just an array reverse.
    //
    // `liveNodes`, not `nodes` — but for a fitted curve the two are currently
    // equivalent, and the comment that first stood here claimed otherwise.
    //
    // The claim was that a raw read would mirror the polygon through the knots,
    // because a fitted curve derives its handles lazily. It is false: the copy
    // carries `fit` across and re-derives its own handles from the reflected
    // knots, and reflection is a similarity, so fit-then-reflect equals
    // reflect-then-fit. Swapping this call for `ent.nodes` reddens nothing in
    // either suite, and no test can be written that it would — there is no
    // behavioural difference to observe.
    //
    // Kept because it costs nothing and stops being free the moment anything
    // here yields an UNfitted copy: that copy keeps the handles it is handed,
    // and a curve that has never been drawn hands over a polygon.
    const nodes = ent.liveNodes().map((n) => ({
      id: n.id,
      pos: r(n.pos),
      inH: r(n.inH),
      outH: r(n.outH),
      smooth: n.smooth,
      symmetric: n.symmetric,
    }));
    reverseNodes(nodes);
    const e = new PolyBezierEntity(nodes, ent.closed, undefined, ent.fit);
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof RectEntity) {
    // An axis-aligned mirror keeps it a rectangle. Reflecting `p0`/`p1` can swap
    // which is the min and which the max, but the constructor normalises that
    // itself — core/transform's flip has to re-sort only because it MUTATES an
    // existing rect in place rather than building one.
    //
    // The corner treatments do need work: they are INDEXED (bl, br, tr, tl), so
    // they must be permuted to follow where each corner lands, or a rounded
    // corner reappears on the wrong side and the copy is not a mirror image.
    const vertical = Math.abs(d.x) < 1e-9;
    const horizontal = Math.abs(d.y) < 1e-9;
    if (vertical || horizontal) {
      const e = new RectEntity(r(ent.p0), r(ent.p1));
      e.cornerRadii = [...ent.cornerRadii];
      e.cornerTypes = [...ent.cornerTypes];
      if (vertical) e.mirrorCornersX();
      else e.mirrorCornersY();
      e.isConstruction = ent.isConstruction;
      return e;
    }
    // Any other axis leans the rectangle, which RectEntity cannot hold.
    // outlinePoints, not corners: a mirrored rounded rectangle must come back
    // rounded, not squared off.
    const pts = [...ent.outlinePoints()].reverse().map(r);
    const e = new PolylineEntity(pts, true);
    e.isConstruction = ent.isConstruction;
    return e;
  }
  if (ent instanceof TextEntity) {
    // AutoCAD MIRRTEXT=0 convention: the copy stays readable (glyphs are never
    // mirrored in the editor); its footprint centre is reflected across the axis.
    const b = ent.bounds();
    const c = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
    const rc = r(c);
    const e = ent.duplicate();
    e.translate({ x: rc.x - c.x, y: rc.y - c.y });
    return e;
  }
  if (ent instanceof RasterImageEntity) {
    // The mirrored image occupies the reflection of the original footprint.
    // With angle′ = 2φ − θ the local x-axis lands on the reflected direction,
    // and — reflection reversing handedness — the reflected TOP-left corner
    // becomes the new bottom-left anchor while the content flips vertically.
    const e = ent.duplicate();
    const p = r(ent.corners()[3]);
    e.position = { x: p.x, y: p.y };
    e.angle = 2 * axisAngle - ent.angle;
    e.flipY = !e.flipY;
    return e;
  }
  return null;
}

// ---------------------------------------------------------------------------

import {
  extractAlignmentTargets,
  resolvePointAlignment,
  type AlignmentGuide,
} from "../core/alignmentGuides";

export class MirrorTool implements Tool {
  readonly id = "mirror";
  readonly label = "Mirror";
  readonly icon = ICONS.mirror;

  private axisStart: Vec2 | null = null;
  private cursor: Vec2 = { x: 0, y: 0 };
  private alignmentGuides: AlignmentGuide[] = [];

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;

    if (!this.axisStart) {
      // First try to hit an existing line to use as the mirror axis directly
      const tol = ctx.view.toWorldLen(12);
      const hit = ctx.doc.hitTest(e.worldRaw, tol);
      if (hit instanceof LineEntity) {
        if (ctx.doc.selected.length > 0) {
          ctx.pushHistory();
          let skipped = 0;
          for (const ent of ctx.doc.selected) {
            // Don't mirror the axis line itself
            if (ent.id === hit.id) continue;
            const m = mirrorEntity(ent, hit.a, hit.b);
            if (m) ctx.doc.addPiece(m);
            else skipped++;
          }
          if (skipped > 0) {
            ctx.notify(`${skipped} object${skipped === 1 ? "" : "s"} can't be mirrored — skipped`);
          }
          ctx.doc.emitChange();
        }
        this.alignmentGuides = [];
        ctx.requestRender();
        return; // Done in one click
      }

      // If no line clicked, start drawing an axis
      const targets = extractAlignmentTargets(ctx.doc);
      const aligned = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
      this.axisStart = { ...aligned.pos };
      this.alignmentGuides = [];
    } else {
      const extra = this.axisStart ? [this.axisStart] : undefined;
      const targets = extractAlignmentTargets(ctx.doc, undefined, extra);
      const aligned = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
      const A = this.axisStart;
      const B = aligned.pos;
      const dx = B.x - A.x,
        dy = B.y - A.y;
      if (dx * dx + dy * dy > 1e-10 && ctx.doc.selected.length > 0) {
        ctx.pushHistory();
        let skipped = 0;
        for (const ent of ctx.doc.selected) {
          const m = mirrorEntity(ent, A, B);
          if (m) ctx.doc.addPiece(m);
          else skipped++;
        }
        if (skipped > 0) {
          ctx.notify(`${skipped} object${skipped === 1 ? "" : "s"} can't be mirrored — skipped`);
        }
        ctx.doc.emitChange();
      }
      this.axisStart = null;
      this.alignmentGuides = [];
      ctx.requestRender();
    }
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const extra = this.axisStart ? [this.axisStart] : undefined;
    const targets = extractAlignmentTargets(ctx.doc, undefined, extra);
    const aligned = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
    this.alignmentGuides = aligned.guides;
    this.cursor = { ...aligned.pos };
    ctx.requestRender();
  }

  cancel(ctx: ToolContext): void {
    this.axisStart = null;
    this.alignmentGuides = [];
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    if (!this.axisStart) {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }
    return {
      previews: [{ kind: "line", a: this.axisStart, b: this.cursor }],
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }
}
