/**
 * Ellipse tool: click the centre, then drag or click to set both semi-axes.
 *
 * **Centre-out, not corner-to-corner.** AutoCAD's ELLIPSE offers both and
 * defaults to axis-endpoints; Fusion, Inkscape and LightBurn are all centre-out
 * for the default gesture, and so is every other centre-based tool here —
 * Circle, Polygon and Arc all start from the middle. One convention across the
 * palette beats matching one of AutoCAD's two.
 *
 * `rx` and `ry` come from the cursor's offset from the centre along each axis,
 * so a drag out to a corner gives the ellipse inscribed in that box — which is
 * what the rubber-band rectangle in the preview shows.
 *
 * Type to Draw takes the two DIAMETERS, matching Circle's `Ø` field and the
 * design-tree label. A hole is specified across, not from the middle; the
 * properties panel says Rx/Ry because that is what the stored field is, and the
 * two are labelled so neither is ambiguous.
 *
 * Both the preview and every commit path go through {@link EllipseTool.axesFor},
 * so what is on screen is what lands.
 */

import {
  type AlignmentGuide,
  extractAlignmentTargets,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { typedLength } from "../core/inchFormula";
import type { Vec2 } from "../core/vec2";
import { t } from "../i18n";
import { EllipseEntity, type SnapPoint } from "../model/entities";
import { isDragRelease } from "./dragDraw";
import { ICONS } from "./icons";
import { autoJoin } from "./lineTool";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

/** Below this, in mm, an axis has not been dragged out at all. */
const MIN_AXIS_MM = 1e-6;

export class EllipseTool implements Tool {
  readonly id = "ellipse";
  readonly label = "Ellipse";
  readonly icon = ICONS.ellipse;

  private center: Vec2 | null = null;
  private centerSnap: SnapPoint | null = null;
  /** Where the first point was pressed, for press-drag-release (see dragDraw.ts). */
  private anchorScreen: Vec2 | null = null;
  private cursor: Vec2 = { x: 0, y: 0 };
  /** Typed diameters in mm; null = that axis follows the cursor. */
  private typedDx: number | null = null;
  private typedDy: number | null = null;
  private alignmentGuides: AlignmentGuide[] = [];

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    if (!this.center) {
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
      // The WHOLE snap, not just an exact-point one — the same reasoning as
      // circleTool: a centre most often lands on a point along a line or on a
      // crossing, and filtering those out leaves the ellipse looking
      // constrained while nothing holds it.
      this.centerSnap = e.snap ?? null;
      this.anchorScreen = e.screen;
      this.cursor = aligned.pos;
      this.alignmentGuides = [];
      ctx.setHint(t("toolMsgs.ellipseAxes"));
      const u = ctx.doc.displayUnit;
      ctx.openTypeToDraw(
        aligned.pos,
        [{ placeholder: `Ø x (${u})` }, { placeholder: `Ø y (${u})` }],
        {
          onCommit: (raws) => this.commitByText(raws, ctx),
          onCancel: () => this.cancel(ctx),
          onChange: (raws) => {
            this.typedDx = this.readDia(raws[0], ctx);
            this.typedDy = this.readDia(raws[1], ctx);
            ctx.requestRender();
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
      const { rx, ry } = this.axesFor(aligned.pos);
      if (!this.commitEllipse(rx, ry, ctx)) {
        // Snapping can pull the second point back onto the centre. Saying so
        // beats a gesture that reads as having done nothing.
        ctx.notify(t("toolMsgs.ellipseZero"));
      }
      this.reset(ctx);
    }
  }

  /** Release far enough from the centre = a drag; the axes are where you let go. */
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
    if (this.center) ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    if (!this.center) {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }
    const { rx, ry } = this.axesFor(this.cursor);
    const c = this.center;
    // The ellipse itself, plus the box it is inscribed in — the box is what
    // makes "drag to a corner" legible, and it is how Inkscape and LightBurn
    // preview one.
    const ring: Vec2[] = [];
    const STEPS = 96;
    for (let i = 0; i < STEPS; i++) {
      const t = (i / STEPS) * Math.PI * 2;
      ring.push({ x: c.x + rx * Math.cos(t), y: c.y + ry * Math.sin(t) });
    }
    return {
      previews: [
        { kind: "polyline", points: ring, closed: true },
        {
          kind: "polyline",
          points: [
            { x: c.x - rx, y: c.y - ry },
            { x: c.x + rx, y: c.y - ry },
            { x: c.x + rx, y: c.y + ry },
            { x: c.x - rx, y: c.y + ry },
          ],
          closed: true,
        },
        { kind: "point", pos: c },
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
    this.reset(ctx);
    ctx.requestRender();
  }

  /**
   * The semi-axes right now — a typed diameter wins over the cursor, per axis.
   *
   * Per axis rather than all-or-nothing, so typing only `Ø x` and dragging the
   * height is a usable gesture rather than one that ignores half of what you
   * said.
   */
  private axesFor(cursorWorld: Vec2): { rx: number; ry: number } {
    const c = this.center;
    if (!c) return { rx: 0, ry: 0 };
    return {
      rx: this.typedDx !== null ? this.typedDx / 2 : Math.abs(cursorWorld.x - c.x),
      ry: this.typedDy !== null ? this.typedDy / 2 : Math.abs(cursorWorld.y - c.y),
    };
  }

  /** Parse one diameter field; blank or unusable is null (= follow the cursor). */
  private readDia(raw: string | undefined, ctx: ToolContext): number | null {
    const d = typedLength((raw ?? "").trim(), ctx.doc.displayUnit);
    return d !== null && d > MIN_AXIS_MM ? d : null;
  }

  private commitByText(raws: string[], ctx: ToolContext): boolean {
    if (!this.center) return false;
    // Re-read rather than trust what onChange cached: a paste, or Enter from a
    // fast typist, can commit before an input event has fired.
    this.typedDx = this.readDia(raws[0], ctx);
    this.typedDy = this.readDia(raws[1], ctx);
    // One field alone is a legitimate half-typed gesture, but committing with
    // BOTH blank would just be the cursor, which the click path already does.
    if (this.typedDx === null && this.typedDy === null) return false;
    const { rx, ry } = this.axesFor(this.cursor);
    if (!this.commitEllipse(rx, ry, ctx)) return false;
    this.reset(ctx);
    return true;
  }

  /** Build the ellipse and wire its centre constraint. False if either axis is nothing. */
  private commitEllipse(rx: number, ry: number, ctx: ToolContext): boolean {
    if (!this.center || rx <= MIN_AXIS_MM || ry <= MIN_AXIS_MM) return false;
    ctx.pushHistory();
    // Axis-aligned as drawn: the gesture has no way to express a rotation, and
    // guessing one from the drag direction would make an ordinary drag produce
    // a subtly tilted ellipse. Rotate it afterwards, or type an Angle.
    const ent = new EllipseEntity(this.center, rx, ry, 0);
    ent.isConstruction = ctx.doc.isConstructionMode;
    ctx.doc.addSelected(ent);
    autoJoin(ctx, ent.id, "c", this.centerSnap);
    ctx.solve();
    return true;
  }

  private reset(ctx: ToolContext): void {
    this.center = null;
    this.anchorScreen = null;
    this.centerSnap = null;
    this.typedDx = null;
    this.typedDy = null;
    this.alignmentGuides = [];
    ctx.setHint(null);
  }
}
