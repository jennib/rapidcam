/**
 * Polygon tool: click centre → drag or type radius to place a regular n-gon.
 * [ / ] keys change the number of sides (min 3, max 64).
 */

import {
  type AlignmentGuide,
  extractAlignmentTargets,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { regularPolygonPoints } from "../core/geom";
import { typedLength } from "../core/inchFormula";
import { dist, sub, type Vec2, angle as vecAngle } from "../core/vec2";
import { t } from "../i18n";
import { PolylineEntity } from "../model/entities";
import { isDragRelease } from "./dragDraw";
import { ICONS } from "./icons";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

type Phase = "center" | "radius";

export class PolygonTool implements Tool {
  readonly id = "polygon";
  readonly label = "Polygon";
  readonly icon = ICONS.polygon;

  private phase: Phase = "center";
  private center: Vec2 | null = null;
  private sides = 6;
  private cursor: Vec2 = { x: 0, y: 0 };
  private alignmentGuides: AlignmentGuide[] = [];

  /** Where the centre was pressed, for press-drag-release (see dragDraw.ts). */
  private anchorScreen: Vec2 | null = null;

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;

    if (this.phase === "center") {
      const targets = extractAlignmentTargets(ctx.doc);
      const aligned = resolvePointAlignment(
        e.worldRaw,
        e.world,
        e.snap,
        targets,
        ctx.view,
        e.ctrlKey,
      );
      this.center = aligned.pos;
      this.anchorScreen = e.screen;
      this.alignmentGuides = [];
      this.phase = "radius";
      ctx.openTypeToDraw(
        aligned.pos,
        [
          { placeholder: t("toolMsgs.sides"), initial: this.sides.toString() },
          { placeholder: `Ø (${ctx.doc.displayUnit})` },
        ],
        {
          onCommit: (raws) => this.commitByText(raws, ctx),
          onCancel: () => this.cancel(ctx),
          onChange: (raws) => {
            const n = parseInt(raws[0].trim(), 10);
            if (Number.isFinite(n) && n >= 3 && n <= 64) {
              this.sides = n;
              ctx.requestRender();
            }
          },
        },
      );
    } else {
      ctx.closeTypeToDraw();
      const extra = this.center ? [this.center] : undefined;
      const targets = extractAlignmentTargets(ctx.doc, undefined, extra);
      const aligned = resolvePointAlignment(
        e.worldRaw,
        e.world,
        e.snap,
        targets,
        ctx.view,
        e.ctrlKey,
      );
      const pos = aligned.pos;
      const r = dist(this.center!, pos);
      if (r < 1e-6) {
        // Snapping can pull the second point onto the first. Refusing silently
        // reads as "my drag did nothing" — say why (see ToolContext.notify).
        ctx.notify(t("toolMsgs.radiusZero"));
        return;
      }
      this.commit(r, vecAngle(sub(pos, this.center!)), ctx);
    }
  }

  /** Release far enough from the centre = a drag; the radius is where you let go. */
  onPointerUp(e: ToolPointerEvent, ctx: ToolContext): void {
    if (!isDragRelease(this.anchorScreen, e)) return;
    this.onPointerDown(e, ctx);
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const extra = this.center ? [this.center] : undefined;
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
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    const hint = `${this.sides} sides  ([ / ] or type N×Ø)`;

    if (this.phase === "center") {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }

    const center = this.center!;
    const r = dist(center, this.cursor);
    if (r < 1e-6) {
      return {
        previews: [{ kind: "point", pos: center }],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }

    const startAngle = vecAngle(sub(this.cursor, center));
    const pts = regularPolygonPoints(center, r, this.sides, startAngle);

    return {
      previews: [
        { kind: "polyline", points: pts, closed: true },
        { kind: "point", pos: center },
        { kind: "text", pos: this.cursor, text: hint },
      ],
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Escape") {
      this.cancel(ctx);
    } else if (e.key === "[") {
      this.sides = Math.max(3, this.sides - 1);
      ctx.requestRender();
    } else if (e.key === "]") {
      this.sides = Math.min(64, this.sides + 1);
      ctx.requestRender();
    }
  }

  cancel(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.reset();
    ctx.requestRender();
  }

  /**
   * Parse the multi-value editor. Receives [sidesStr, diaStr].
   * Diameter is across-flats (inscribed-circle Ø), the machinist convention, so
   * the circumradius is (D/2) / cos(π/n).
   */
  private commitByText(raws: string[], ctx: ToolContext): boolean {
    if (raws.length !== 2) return false;

    const sidesStr = raws[0].trim();
    const diaStr = raws[1].trim();

    if (!diaStr) return false;

    if (sidesStr) {
      const n = parseInt(sidesStr, 10);
      if (!Number.isFinite(n) || n < 3 || n > 64) return false;
      this.sides = n;
    }

    const d = typedLength(diaStr, ctx.doc.displayUnit);
    if (!d || d <= 0) return false;
    const r = d / 2 / Math.cos(Math.PI / this.sides);

    const startAngle =
      this.center && dist(this.center, this.cursor) > 1e-6
        ? vecAngle(sub(this.cursor, this.center))
        : 0;
    this.commit(r, startAngle, ctx);
    return true;
  }

  private commit(r: number, startAngle: number, ctx: ToolContext): void {
    const center = this.center!;
    const pts = regularPolygonPoints(center, r, this.sides, startAngle);
    ctx.pushHistory();
    const ent = new PolylineEntity(pts, true);
    ent.isConstruction = ctx.doc.isConstructionMode;
    // Remember the construction params so the polygon stays editable by
    // sides / across-flats Ø until a vertex is hand-edited (see propertiesBar).
    ent.polygon = { sides: this.sides, center: { ...center }, radius: r, rotation: startAngle };
    ctx.doc.addSelected(ent);
    ctx.solve();
    this.reset();
  }

  private reset(): void {
    this.phase = "center";
    this.center = null;
    this.anchorScreen = null;
    this.alignmentGuides = [];
  }
}
