/**
 * Measure tool: click two points to read the distance between them, plus the
 * X/Y deltas and the angle. Purely transient — it never mutates the document.
 *
 * Click 1 sets the anchor; moving shows a live readout; click 2 freezes it.
 * A further click starts a fresh measurement. Esc clears. Points honour object
 * snapping (the event's `world` is already snapped), so you can measure between
 * vertices, midpoints, centres, intersections, etc.
 */

import { type Vec2, dist } from "../core/vec2";
import { type Unit, formatLength, formatLengthWithUnit } from "../core/units";
import type { Tool, ToolContext, ToolPointerEvent, ToolOverlay } from "./tool";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import {
  extractAlignmentTargets,
  resolvePointAlignment,
  type AlignmentGuide,
} from "../core/alignmentGuides";

export class MeasureTool implements Tool {
  readonly id = "measure";
  readonly label = "Measure";
  readonly icon = ICONS.measure;

  private first: Vec2 | null = null;
  private cursor: Vec2 = { x: 0, y: 0 };
  private locked = false; // second point placed → readout frozen
  private unit: Unit = "mm";
  private alignmentGuides: AlignmentGuide[] = [];

  onActivate(ctx: ToolContext): void {
    this.unit = ctx.doc.displayUnit;
    this.reset();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    this.unit = ctx.doc.displayUnit;
    const extraPoints = this.first && !this.locked ? [this.first] : undefined;
    const targets = extractAlignmentTargets(ctx.doc, undefined, extraPoints);
    const align = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
    this.alignmentGuides = [];
    if (!this.first || this.locked) {
      this.first = align.pos; // start (or restart) a measurement
      this.cursor = align.pos;
      this.locked = false;
    } else {
      this.cursor = align.pos; // drop the second point and freeze
      this.locked = true;
    }
    ctx.requestRender();
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const extraPoints = this.first && !this.locked ? [this.first] : undefined;
    const targets = extractAlignmentTargets(ctx.doc, undefined, extraPoints);
    const align = resolvePointAlignment(e.worldRaw, e.world, e.snap, targets, ctx.view, e.ctrlKey);
    this.alignmentGuides = align.guides;
    if (this.first && !this.locked) {
      this.cursor = align.pos;
    }
    ctx.requestRender();
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Escape") this.cancel(ctx);
  }

  cancel(ctx: ToolContext): void {
    this.reset();
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    if (!this.first) {
      return { previews: [], selectionRect: null, alignmentGuides: this.alignmentGuides };
    }
    const a = this.first,
      b = this.cursor;
    const previews: PreviewShape[] = [{ kind: "point", pos: a }];

    const d = dist(a, b);
    if (d > 1e-9) {
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const text = formatLengthWithUnit(d, this.unit);
      const detail =
        `Δx ${formatLength(dx, this.unit)}  Δy ${formatLength(dy, this.unit)}  ∠ ${angleDeg.toFixed(1)}°`;
      previews.push(
        { kind: "line", a, b },
        { kind: "point", pos: b },
        { kind: "text", pos: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, text, detail, dx: 12, dy: -18 },
      );
    }
    return { previews, selectionRect: null, alignmentGuides: this.alignmentGuides };
  }

  private reset(): void {
    this.first = null;
    this.locked = false;
    this.alignmentGuides = [];
  }
}
