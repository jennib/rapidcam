/**
 * Rectangle tool: click one corner, click the opposite — or press and drag from
 * one corner to the other (see dragDraw.ts).
 *
 * Emits a single {@link RectEntity} — one whole-shape object with editable
 * Width/Height (both formula-drivable) in the properties panel, so "draw a
 * rectangle and resize it to exactly 400×300, or drive it from a variable" is
 * the default path a new user meets. This is deliberately the simple-by-default
 * primitive; when you need a rotated rectangle, a skew, or per-edge/per-corner
 * constraints, `Explode` (Edit menu) UNLOCKS it into four lines wired with the
 * full rectangle constraint set — the exact flexible rectangle this tool used to
 * emit up front, so no capability is lost, you just unlock it on demand.
 *
 * A snapped corner still lands exactly on its target (the click coordinate is
 * already the snapped point); we don't add a coincident constraint to a corner,
 * because a RectEntity is a rigid axis-aligned body and pinning corners can
 * over-constrain it. To pin a corner to other geometry, Explode (the corners
 * become line endpoints you can constrain freely).
 */

/**
 * The status-bar hints, named because each was written out four and one times
 * respectively — the same sentence duplicated across `onActivate`, `cancel` and
 * both commit paths, with nothing keeping the copies in agreement. Adding the
 * Ctrl modifier to only three of the four is exactly how they would drift.
 *
 * `Alt` is this tool's own modifier (from centre); `Ctrl` suppresses snapping
 * app-wide and is resolved in `App.toolEvent`, not here.
 */
const HINT_START = (): string => t("toolMsgs.rectStart");
const HINT_SECOND = (): string => t("toolMsgs.rectSecond");

import {
  type AlignmentGuide,
  extractAlignmentTargets,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { typedLength } from "../core/inchFormula";
import type { Vec2 } from "../core/vec2";
import { t } from "../i18n";
import { RectEntity } from "../model/entities";
import { isDragRelease } from "./dragDraw";
import { ICONS } from "./icons";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

export class RectTool implements Tool {
  readonly id = "rect";
  readonly label = "Rectangle";
  readonly icon = ICONS.rect;

  private start: Vec2 | null = null;
  /** Where the first corner was pressed, for press-drag-release (see dragDraw.ts). */
  private anchorScreen: Vec2 | null = null;
  private cursor: Vec2 = { x: 0, y: 0 };
  private typedW: number | null = null;
  private typedH: number | null = null;
  private isCenter: boolean = false;
  private alignmentGuides: AlignmentGuide[] = [];

  onActivate(ctx: ToolContext): void {
    ctx.setHint(HINT_START());
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    this.isCenter = e.altKey;
    if (!this.start) {
      const targets = extractAlignmentTargets(ctx.doc);
      const aligned = resolvePointAlignment(
        e.worldRaw,
        e.world,
        e.snap,
        targets,
        ctx.view,
        e.ctrlKey,
      );
      this.start = aligned.pos;
      this.anchorScreen = e.screen;
      this.alignmentGuides = [];
      ctx.setHint(HINT_SECOND());
      ctx.openTypeToDraw(
        aligned.pos,
        [
          { placeholder: `W (${ctx.doc.displayUnit})` },
          { placeholder: `H (${ctx.doc.displayUnit})` },
        ],
        {
          onCommit: (raws) => this.commitByText(raws, ctx),
          onCancel: () => this.cancel(ctx),
          onChange: (raws) => {
            const w = typedLength(raws[0].trim(), ctx.doc.displayUnit);
            const h = typedLength(raws[1].trim(), ctx.doc.displayUnit);
            this.typedW = w != null && w > 0 ? w : null;
            this.typedH = h != null && h > 0 ? h : null;
            ctx.requestRender();
          },
        },
      );
    } else {
      ctx.closeTypeToDraw();
      const extra = this.start ? [this.start] : undefined;
      const targets = extractAlignmentTargets(ctx.doc, undefined, extra);
      const aligned = resolvePointAlignment(
        e.worldRaw,
        e.world,
        e.snap,
        targets,
        ctx.view,
        e.ctrlKey,
      );
      const { p0, p1 } = this.getRectExtents(aligned.pos);
      const w = Math.abs(p1.x - p0.x);
      const h = Math.abs(p1.y - p0.y);
      if (w > 1e-6 && h > 1e-6) {
        ctx.pushHistory();
        this.commit(p0, p1, ctx);
      } else {
        // Snapping can pull the second corner onto the first row/column of the
        // grid, giving a zero-width or zero-height rectangle. Refusing silently
        // reads as "my drag did nothing" — say why (see ToolContext.notify).
        ctx.notify(t("toolMsgs.rectZero"));
      }
      this.start = null;
      this.anchorScreen = null;
      this.typedW = null;
      this.typedH = null;
      this.alignmentGuides = [];
      ctx.setHint(HINT_START());
    }
  }

  /** Release far enough from the first corner = a drag; finish the rectangle there. */
  onPointerUp(e: ToolPointerEvent, ctx: ToolContext): void {
    if (!isDragRelease(this.anchorScreen, e)) return;
    this.onPointerDown(e, ctx);
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const extra = this.start ? [this.start] : undefined;
    const targets = extractAlignmentTargets(ctx.doc, undefined, extra);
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
    this.isCenter = e.altKey;
    ctx.requestRender();
  }

  private getRectExtents(cursorWorld: Vec2): { p0: Vec2; p1: Vec2 } {
    if (!this.start) return { p0: cursorWorld, p1: cursorWorld };

    // The user's typed W and H are the total desired dimensions.
    const dx =
      this.typedW !== null
        ? this.isCenter
          ? this.typedW / 2
          : this.typedW
        : Math.abs(cursorWorld.x - this.start.x);
    const dy =
      this.typedH !== null
        ? this.isCenter
          ? this.typedH / 2
          : this.typedH
        : Math.abs(cursorWorld.y - this.start.y);

    const signX = cursorWorld.x < this.start.x ? -1 : 1;
    const signY = cursorWorld.y < this.start.y ? -1 : 1;

    let p0: { x: number; y: number }, p1: { x: number; y: number };
    if (this.isCenter) {
      p0 = { x: this.start.x - dx, y: this.start.y - dy };
      p1 = { x: this.start.x + dx, y: this.start.y + dy };
    } else {
      p0 = this.start;
      p1 = { x: this.start.x + dx * signX, y: this.start.y + dy * signY };
    }

    return { p0, p1 };
  }

  getOverlay(): ToolOverlay {
    if (!this.start) {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }

    const { p0, p1 } = this.getRectExtents(this.cursor);

    return {
      previews: [
        { kind: "rect", p0, p1 },
        { kind: "point", pos: this.start },
      ],
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Escape") this.cancel(ctx);
  }

  cancel(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.start = null;
    this.anchorScreen = null;
    this.typedW = null;
    this.typedH = null;
    this.alignmentGuides = [];
    ctx.setHint(HINT_START());
    ctx.requestRender();
  }

  private commitByText(raws: string[], ctx: ToolContext): boolean {
    if (raws.length !== 2) return false;
    const wStr = raws[0].trim();
    const hStr = raws[1].trim();

    if (!wStr || !hStr) return false;

    const w = typedLength(wStr, ctx.doc.displayUnit);
    const h = typedLength(hStr, ctx.doc.displayUnit);

    if (w == null || h == null || w <= 1e-6 || h <= 1e-6) return false;

    // Use our helper to compute the points using the current cursor/center state.
    // We already parsed `w` and `h` and set `this.typedW`/`this.typedH` inside the onChange callback,
    // but the user might have pressed Enter without the onChange firing (e.g. they pasted or fast-typed).
    // So we manually override them here before calling getRectExtents.
    this.typedW = w;
    this.typedH = h;
    const { p0, p1 } = this.getRectExtents(this.cursor);

    ctx.pushHistory();
    this.commit(p0, p1, ctx);

    this.start = null;
    this.anchorScreen = null;
    this.typedW = null;
    this.typedH = null;
    ctx.setHint(HINT_START());
    return true;
  }

  private commit(c0: Vec2, c1: Vec2, ctx: ToolContext): void {
    // RectEntity normalizes its corners to (min, max), so pass the two clicked
    // corners in any order.
    const rect = Object.assign(new RectEntity(c0, c1), {
      isConstruction: ctx.doc.isConstructionMode,
    });
    ctx.doc.clearSelection();
    ctx.doc.add(rect, true);
    rect.selected = true;
    ctx.doc.emitChange();
    ctx.solve();
  }
}
