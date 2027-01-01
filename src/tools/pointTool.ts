import { typedLength } from "../core/inchFormula";
import { PointEntity } from "../model/entities";
import { ICONS } from "./icons";
import { autoJoin } from "./lineTool";
import type { Tool, ToolContext, ToolPointerEvent, ToolOverlay } from "./tool";
import {
  extractAlignmentTargets,
  resolvePointAlignment,
  type AlignmentGuide,
} from "../core/alignmentGuides";

/**
 * Point tool — place a single reference point per click.
 *
 * `PointEntity` was a fully supported type with no way for a user to make one
 * (#246): it has a schema entry, a properties section, snap points, DXF import
 * and a generator call, and the only routes in were a DXF `POINT` or a plugin.
 * Drill centres are the case that wants it — mark the holes, then hang
 * dimensions and constraints off them.
 *
 * Every CAD app this one takes its conventions from has this: AutoCAD's POINT,
 * Fusion's sketch Point. One click, one point, tool stays armed so a row of
 * hole centres is a row of clicks rather than a row of re-selections — which is
 * also AutoCAD's behaviour (POINT repeats until you escape).
 *
 * The click SNAPS like every other tool, and auto-constrains through the same
 * `autoJoin` the drawing tools use, so a point dropped on a line's body or a
 * circle's rim is held there rather than merely landing on it.
 */
export class PointTool implements Tool {
  readonly id = "point";
  readonly label = "Point";
  readonly icon = ICONS.point;

  /** Where the last point went, so the field re-opens beside it. */
  private lastPlaced: { x: number; y: number } | null = null;
  private alignmentGuides: AlignmentGuide[] = [];

  onActivate(ctx: ToolContext): void {
    this.lastPlaced = null;
    this.armTyping(ctx);
  }

  cancel(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.alignmentGuides = [];
    ctx.requestRender();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    const targets = extractAlignmentTargets(ctx.doc);
    const aligned = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
    this.place(ctx, aligned.pos.x, aligned.pos.y, e);
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const targets = extractAlignmentTargets(ctx.doc);
    const aligned = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
    this.alignmentGuides = aligned.guides;
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    return {
      previews: [],
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  /**
   * The X/Y field, re-armed after every placement.
   *
   * A point IS a coordinate, so typing one is the whole gesture rather than a
   * refinement of a drag — which is why this opens on activation instead of
   * mid-gesture like the other Type to Draw tools.
   */
  private armTyping(ctx: ToolContext): void {
    const u = ctx.doc.displayUnit;
    ctx.openTypeToDraw(
      this.fieldAnchor(ctx),
      [{ placeholder: `X (${u})` }, { placeholder: `Y (${u})` }],
      {
        onCommit: (raws) => {
          const x = typedLength((raws[0] ?? "").trim(), u);
          const y = typedLength((raws[1] ?? "").trim(), u);
          if (x === null || y === null) return false;
          this.place(ctx, x, y, null);
        },
        onCancel: () => this.cancel(ctx),
      },
    );
  }

  /**
   * Where to put the floating X/Y field.
   *
   * `App.openTypeToDraw` positions the box by `worldToScreen(worldPos)` and
   * does NOT clamp it to the viewport. Every other tool passes the cursor
   * position, which is on-screen by construction; this tool arms on ACTIVATION,
   * before there is a cursor. The first version passed the world origin, and
   * panning away from it put the field off-screen with no way to reach it —
   * found by driving the app, not by any test.
   *
   * So: beside the last point placed, or the centre of what is on screen.
   */
  private fieldAnchor(ctx: ToolContext): { x: number; y: number } {
    if (this.lastPlaced) return this.lastPlaced;
    const b = ctx.view.visibleWorldBounds();
    return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
  }

  /** Add one point, constrain it to whatever it landed on, and stay armed. */
  private place(ctx: ToolContext, x: number, y: number, e: ToolPointerEvent | null): void {
    ctx.pushHistory();
    const ent = new PointEntity({ x, y });
    ctx.doc.add(ent, true);
    // `key` is "p" — the single DOF this entity has. A typed coordinate has no
    // snap to inherit, so nothing is constrained on that path.
    if (e?.snap) autoJoin(ctx, ent.id, "p", e.snap);
    this.lastPlaced = { x, y };
    ctx.doc.emitChange();
    ctx.solve();
    // Stays armed for the next one: a bolt circle is a run of clicks. Escape
    // leaves, as it does from every other tool.
    this.armTyping(ctx);
  }
}
