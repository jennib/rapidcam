/**
 * Spline tool — a curve that passes THROUGH the points you click (#262).
 *
 *   click                → a point the curve must pass through
 *   click the first one  → close and finish
 *   Enter / double-click → finish open
 *   Backspace            → drop the last point
 *   Escape               → cancel
 *
 * The other half of the Pen tool, and the difference is who decides the bend.
 * Pen gives you handles and you shape the curve by eye. This takes the points
 * and works the bend out — which is what someone with real coordinates needs:
 * measured off a part, read from a table of offsets, traced from a scan. With
 * the Pen you cannot say *go through here*; you nudge handles until it looks
 * close.
 *
 * Both build the same object. `PolyBezierEntity` carries a `fit` flag, and with
 * it set the handles are computed from the knots on every read — so moving a
 * point re-fits the curve rather than dragging one end of a shape that has
 * stopped passing through anything.
 *
 * ## Typed input is X/Y here, and only here
 *
 * Every other drawing tool offers Length and Angle, because you are describing
 * a shape relative to where you are. This tool exists for people who already
 * have the numbers, and a table of offsets is a table of COORDINATES — making
 * someone convert each row into a length and a bearing from the previous point
 * is arithmetic the tool should be doing. So the fields are absolute X and Y,
 * the same pair the Point tool offers, and for the same reason.
 *
 * Pasting a whole list of coordinates at once is the natural next step and is
 * deliberately not here yet; the entry path is shaped so it can be added
 * without moving anything.
 */

import {
  type AlignmentGuide,
  extractAlignmentTargets,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { typedLength } from "../core/inchFormula";
import { dist, distSq, type Vec2 } from "../core/vec2";
import { t } from "../i18n";
import { PolyBezierEntity, type SnapPoint } from "../model/entities";
import { type BezierNode, bezierNode, nodeKey } from "../model/polyBezier";
import { fitHandles } from "../model/splineFit";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import { autoJoin } from "./lineTool";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

/** Middle of what is on screen — the Point tool's anchor, same idiom. */
function centreOfView(ctx: ToolContext): Vec2 {
  const b = ctx.view.visibleWorldBounds();
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
}

export class SplineTool implements Tool {
  readonly id = "spline";
  readonly label = "Spline";
  readonly icon = ICONS.spline;

  private points: Vec2[] = [];
  private snaps: (SnapPoint | null)[] = [];
  private cursor: Vec2 = { x: 0, y: 0 };
  private nextNodeId = 1;
  /** Typed absolute coordinates, in mm. Null means "follow the cursor". */
  private typedX: number | null = null;
  private typedY: number | null = null;
  private alignmentGuides: AlignmentGuide[] = [];

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    const targets = extractAlignmentTargets(
      ctx.doc,
      undefined,
      this.points.length > 0 ? this.points : undefined,
    );
    const aligned = resolvePointAlignment(
      e.worldRaw,
      e.world,
      e.snap,
      targets,
      ctx.view,
      e.ctrlKey,
    );
    const pos = aligned.pos;

    const typed = this.typedX !== null || this.typedY !== null;
    const world = typed ? this.nextPoint(pos) : pos;
    const prev = this.points[this.points.length - 1];
    if (prev && distSq(prev, world) < 1e-9) return; // the duplicate of a double-click

    if (this.points.length >= 2 && !typed) {
      const tol = ctx.view.toWorldLen(8);
      if (dist(this.points[0], world) <= tol) {
        this.finish(ctx, true);
        return;
      }
    }
    this.addPoint(world, typed ? null : (e.snap ?? null), ctx);
    this.alignmentGuides = [];
    ctx.requestRender();
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const targets = extractAlignmentTargets(
      ctx.doc,
      undefined,
      this.points.length > 0 ? this.points : undefined,
    );
    const aligned = resolvePointAlignment(
      e.worldRaw,
      e.world,
      e.snap,
      targets,
      ctx.view,
      e.ctrlKey,
    );
    this.alignmentGuides = aligned.guides;
    this.cursor = aligned.pos;
    ctx.requestRender();
  }

  onDoubleClick(_e: ToolPointerEvent, ctx: ToolContext): void {
    this.finish(ctx, false);
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Enter") this.finish(ctx, false);
    else if (e.key === "Escape") this.cancel(ctx);
    else if (e.key === "Backspace") this.dropLast(ctx);
  }

  onActivate(ctx: ToolContext): void {
    this.armFields(ctx);
  }

  cancel(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.points = [];
    this.snaps = [];
    this.typedX = null;
    this.typedY = null;
    this.alignmentGuides = [];
    ctx.setHint(null);
    ctx.requestRender();
  }

  /**
   * The curve so far, fitted — the preview IS the result.
   *
   * Fitted against the settled points plus the one under the cursor, so the
   * whole curve re-fits as the pointer moves. That is honest about what this
   * tool does: adding a point does not only extend the curve, it re-fairs the
   * run before it, and seeing that happen is how someone learns the tool is not
   * a polyline.
   */
  getOverlay(): ToolOverlay {
    if (this.points.length === 0) {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }
    const pts = [...this.points, this.nextPoint(this.cursor)];
    const previews: PreviewShape[] = [];

    if (pts.length >= 2) {
      const H = fitHandles(pts, false);
      for (let i = 0; i < pts.length - 1; i++) {
        previews.push({
          kind: "bezier",
          p0: pts[i],
          p1: H[i].outH,
          p2: H[i + 1].inH,
          p3: pts[i + 1],
        });
      }
    }
    // The points themselves, which are the thing being placed.
    for (const p of this.points) previews.push({ kind: "point", pos: p });
    return {
      previews,
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  private addPoint(world: Vec2, snap: SnapPoint | null, ctx: ToolContext): void {
    this.points.push(world);
    this.snaps.push(snap);
    this.armFields(ctx);
  }

  /** Where the next point goes, honouring whichever coordinate was typed. */
  private nextPoint(cursorWorld: Vec2): Vec2 {
    if (this.typedX === null && this.typedY === null) return cursorWorld;
    return { x: this.typedX ?? cursorWorld.x, y: this.typedY ?? cursorWorld.y };
  }

  /**
   * A fresh, empty X/Y pair.
   *
   * Anchored at the last point placed, or at the view centre before there is
   * one — the same choice the Point tool makes, and for the same reason: the
   * field has to appear somewhere, and beside the work is better than beside
   * the origin.
   */
  private armFields(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.typedX = null;
    this.typedY = null;
    const at = this.points[this.points.length - 1] ?? centreOfView(ctx);
    ctx.setHint(this.points.length === 0 ? t("toolMsgs.splineFirst") : t("toolMsgs.splineNext"));
    ctx.openTypeToDraw(
      at,
      [
        { placeholder: `X (${ctx.doc.displayUnit})` },
        { placeholder: `Y (${ctx.doc.displayUnit})` },
      ],
      {
        onCommit: (raws) => this.commitByText(raws, ctx),
        onCancel: () => this.cancel(ctx),
        onChange: (raws) => {
          this.readTyped(raws, ctx);
          ctx.requestRender();
        },
        onEmptyBackspace: () => this.dropLast(ctx),
      },
    );
    ctx.requestRender();
  }

  private dropLast(ctx: ToolContext): void {
    this.points.pop();
    this.snaps.pop();
    if (this.points.length === 0) {
      this.cancel(ctx);
      // Still armed: the tool stays ready for a fresh curve rather than
      // needing to be re-picked, as it was on activation.
      this.armFields(ctx);
      return;
    }
    this.armFields(ctx);
  }

  private readTyped(raws: string[], ctx: ToolContext): void {
    const x = typedLength((raws[0] ?? "").trim(), ctx.doc.displayUnit);
    const y = typedLength((raws[1] ?? "").trim(), ctx.doc.displayUnit);
    this.typedX = x;
    this.typedY = y;
  }

  private commitByText(raws: string[], ctx: ToolContext): boolean {
    const xs = (raws[0] ?? "").trim();
    const ys = (raws[1] ?? "").trim();
    // Enter on empty fields finishes, which is what Enter means everywhere else
    // in this tool. Without it the fields would swallow the tool's own key.
    if (!xs && !ys) {
      this.finish(ctx, false);
      return true;
    }
    this.readTyped(raws, ctx);
    if (xs && this.typedX === null) return false;
    if (ys && this.typedY === null) return false;

    const next = this.nextPoint(this.cursor);
    const prev = this.points[this.points.length - 1];
    if (prev && distSq(prev, next) < 1e-9) return false;
    this.addPoint(next, null, ctx);
    return true;
  }

  private finish(ctx: ToolContext, closed: boolean): void {
    ctx.closeTypeToDraw();
    this.typedX = null;
    this.typedY = null;
    if (this.points.length >= 2) {
      ctx.pushHistory();
      // Handles are left on the knots: the entity fits them on its first read,
      // and will re-fit whenever a point moves. Computing them here as well
      // would be a second copy of the same decision.
      const nodes: BezierNode[] = this.points.map((p) =>
        bezierNode(String(this.nextNodeId++), p, true),
      );
      const ent = new PolyBezierEntity(nodes, closed, undefined, true);
      ent.isConstruction = ctx.doc.isConstructionMode;
      ctx.doc.addSelected(ent);
      for (let i = 0; i < this.snaps.length && i < ent.nodes.length; i++) {
        autoJoin(ctx, ent.id, nodeKey(ent.nodes[i].id), this.snaps[i]);
      }
      ctx.solve();
    }
    this.points = [];
    this.snaps = [];
    this.alignmentGuides = [];
    ctx.setHint(null);
    ctx.requestRender();
  }
}
