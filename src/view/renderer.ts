/** Canvas renderer. Draws grid, work-area, geometry, and transient overlays. */

import type { Vec2 } from "../core/vec2";
import { type Unit, formatLength } from "../core/units";
import {
  type BackplotLayer,
  type CADDocument,
  resolveOrigin,
  docGeo,
  ORIGIN_ENTITY_ID,
  annotationVisible,
  STOCK_ENTITY_ID,
} from "../model/document";
import {
  type Entity,
  type LineEntity,
  type CircleEntity,
  type EllipseEntity,
  type PolyBezierEntity,
  RectEntity,
  type PointEntity,
  PolylineEntity,
  type ArcEntity,
  type BezierEntity,
  type TextEntity,
  type RasterImageEntity,
  type Bounds,
} from "../model/entities";
import { getFont, layoutTextLines, textPathData } from "../core/fontManager";
import { getImageCanvas, heightfieldMeta } from "../core/imageManager";
import {
  constraintAnchors,
  CONSTRAINT_GLYPH,
  type ConstraintType,
  type Geo,
  constraintEntityIds,
  lineRefEntityId,
} from "../model/constraints";
import { dimensionLayout, setDimLabelMeasurer } from "../model/dimensions";
import type { CutMark } from "./cutMarks";
import type { JointMark } from "./jointMarks";
import { NOTE_FONT, noteMoved, type PartNote, placeNote } from "./partNotes";
import type { Viewport } from "./viewport";
import { computeGrid, gridTicks } from "./grid";
import { COLORS } from "./colors";
import type {
  Overlay,
  PreviewShape,
  DiagnosticMarker,
  StitchPreview,
  FlipPreview,
  AlignmentGuide,
} from "./overlay";
import { SNAP_GLYPHS } from "../input/snapping";
import { blockSubtreeEntityIds } from "../model/blockTree";
import { cloudRadiusPx, cloudsWorthDrawing, needsCloud, type DiffView } from "./diffView";

/** Alpha for geometry outside the block being edited (Edit Block context). */
const DIMMED_OUT_OF_CONTEXT = 0.25;

/**
 * Squared screen distance below which a backplot point is skipped — 0.75px.
 *
 * Sub-pixel, so the drawn path cannot move by as much as a pixel: a skipped run
 * lies inside a disc of this radius around the last point that WAS drawn. That
 * bound is the reason for the value, and it also bounds what the filter can
 * buy — at an ordinary zoom a backplot's 0.4mm arc chords are already more than
 * a pixel apart and nothing is dropped at all. It earns its keep zoomed out to
 * a whole sheet, where most of a path's points are the same pixel. See
 * `strokeBackplotLayer`, and `camBackplotManager.ts` for the frame times.
 */
const BACKPLOT_MIN_STEP_SQ = 0.75 * 0.75;

/** Minimum ring radius (px) of a drill-hole marker, so a small bit stays visible zoomed out. */
const DRILL_RING_MIN_PX = 3;
/** Centre-dot radius (px) inside the drill-hole marker ring. */
const DRILL_DOT_PX = 1.6;
/** Unfocused drill-marker opacity — stronger than a path (0.28) so holes still read. */
const DRILL_MARKER_ALPHA_UNFOCUSED = 0.55;
/** Unfocused relief-raster opacity — fainter than a path (0.28) so a dense scan wash doesn't bury the image it carves. */
const RELIEF_UNFOCUSED_ALPHA = 0.15;
/** Cut-direction chevrons: spacing (px), size, and how many to draw before giving up on a dense path. */
const CHEVRON_SPACING_PX = 48;
const CHEVRON_SIZE_PX = 5;
const CHEVRON_MAX = 64;

/**
 * A revision cloud: a ring of outward bumps, drawn in screen px.
 *
 * Scalloped rather than a plain circle for one reason — on a canvas full of
 * circles, a circle is geometry. Nothing in a design looks like this, so the
 * cloud can never be mistaken for part of the drawing.
 */
function revisionCloud(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  const n = 11; // bumps
  const bump = r * Math.sin(Math.PI / n);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    // Each bump is the OUTWARD half of a small circle centred on the ring, with
    // a little overshoot at both ends so neighbours overlap and leave no seam.
    ctx.arc(
      cx + r * Math.cos(t),
      cy + r * Math.sin(t),
      bump,
      t - Math.PI / 2 - 0.18,
      t + Math.PI / 2 + 0.18,
    );
    ctx.stroke();
    ctx.beginPath();
  }
}
import type { EntityStatusMap } from "../solver/solver";
import { rotaryWrapHint, tickLabel } from "./rotaryOverlay";
import { sheetRects } from "../cam/nest/nestSheets";
import { sheetName } from "../ui/boardNames";

/** The one font dimension labels are drawn AND measured in — see setDimLabelMeasurer. */
const DIM_LABEL_FONT = "11px ui-monospace, monospace";
/** The live value a tool shows while you draw or measure: read at arm's length, over wood. */
const PREVIEW_TEXT_PX = 15;
/** The same, when it is the headline over a detail line (Measure). */
const PREVIEW_HEADLINE_PX = 20;
/** The gap a live value keeps from the edge of the canvas. */
const PREVIEW_TEXT_EDGE_PX = 4;

/** Move a label of `size` starting at `at` back inside `room`. One that cannot fit keeps its start visible. */
function keepInside(at: number, size: number, room: number): number {
  return Math.max(PREVIEW_TEXT_EDGE_PX, Math.min(at, room - size - PREVIEW_TEXT_EDGE_PX));
}

/** The font grid-rail labels are drawn AND measured in, with its size. */
const GRID_LABEL_PX = 10;
const GRID_LABEL_FONT = `${GRID_LABEL_PX}px ui-monospace, monospace`;
/** Inset of the grid-label rails from the canvas edge, in screen px. */
const LABEL_INSET = 4;
/** Clear space kept around the corner unit tag. */
const LABEL_GAP = 4;

/**
 * Reached only if some `EntityType` has no branch in `drawEntity`.
 *
 * The `never` parameter is the guard: TypeScript checks this call against the
 * types the switch did not consume, so adding an entity type without teaching
 * the renderer to draw it is a COMPILE error rather than geometry that quietly
 * is not on screen.
 */
function assertEveryEntityIsDrawn(_t: never): void {
  /* unreachable; the compile error above is the point */
}

/**
 * Lines over cuts read well with the material shown up to this much. From here on they
 * give way, so that the end of the slider is the finished part and nothing else.
 */
export const LINES_AND_CUTS = 0.7;

/** How much of the drawing is left when the material under it is shown at `amount`, 0 to 1. */
export function drawingOver(amount: number): number {
  return Math.min(1, Math.max(0, (1 - amount) / (1 - LINES_AND_CUTS)));
}

/** A round patch of the canvas, px. */
export interface Disc {
  x: number;
  y: number;
  r: number;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  entityStatus: EntityStatusMap = new Map();
  stalePatternEntityIds: Set<string> = new Set();
  readonly patternMasters = new Set<string>();
  readonly linkedSelection = new Set<string>();
  /**
   * Entities the active dialog's ghost stands in for, hidden for as long as it
   * is on screen. Editing a pattern previews the NEW layout in place of the old
   * copies, the way Fusion and AutoCAD's ARRAYEDIT do — drawing both at once
   * reads as twice the geometry rather than as a change.
   *
   * Render-only and transient: NOT the document's `visible` flag, which means
   * "do not cut this" and carries a warning of its own.
   */
  previewHiddenIds: Set<string> = new Set();
  /** View preference (transient, not persisted): draw dimension annotations. */
  showDimensions = true;
  /** View preference (transient, not persisted): draw each part's name and grain arrow. */
  showPartNotes = true;
  /** Made by the app when the drawing changes (view/partNotes.ts). */
  partNotes: readonly PartNote[] = [];
  /** Made by the app when the drawing settles (view/cutMarks.ts). */
  cutMarks: readonly CutMark[] = [];
  /** The finger joints drawn as plain edges, and why (view/jointMarks.ts). Asked for on every frame. */
  jointMarks: (doc: CADDocument) => readonly JointMark[] = () => [];
  /**
   * View preference (transient, not persisted): draw the job's cutter paths on
   * the 2-D canvas. Toggled from View ▸ Toolpaths. The paths are still computed
   * and cached by `camBackplotManager.ts` while hidden, so toggling back on
   * shows them instantly — only the per-frame stroke work is skipped.
   */
  showToolpathBackplot = true;
  /** View preference (transient): draw the focused toolpath's swept-width ribbon. */
  showToolpathSwath = false;
  /**
   * View preference (transient, not persisted): draw the rotary wrap hint — the
   * degree ruler, quarter-turn guides and seam edges that explain what the flat
   * canvas becomes on the cylinder. Ignored unless the doc is `mill-rotary`.
   */
  showRotaryWrap = true;
  /**
   * Compare With: the open document diffed against another file. Null = off,
   * which is every ordinary session.
   */
  diff: DiffView | null = null;
  /**
   * The material is drawn on a canvas under this one (ui/cutsView.ts). `amount` is
   * how strongly, 0 to 1, and `drawing` how strongly the drawing is drawn over it.
   * Null = nothing is under it, and the background is painted here. `banana` is what the
   * banana covers of the canvas: it lies on the material, so the fills that stand in for
   * that, and pictures, must not be laid over it.
   */
  under: { amount: number; drawing: number; banana?: Disc[] } | null = null;
  /**
   * How strongly the grid and what is written on the drawing are drawn, 0 to 1. They
   * go as the view is turned: squashed or upside down, they cannot be read.
   */
  notes = 1;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
    // Let dimension layout measure labels in the font they are drawn in, so
    // "does this label fit between the arrows" matches what appears — and so
    // hit-testing, which asks the same question, agrees with the drawing.
    setDimLabelMeasurer((label) => {
      ctx.font = DIM_LABEL_FONT;
      return ctx.measureText(label).width;
    });
  }

  /** Resize the backing store to the host element; returns CSS pixel size. */
  resize(): { width: number; height: number } {
    const host = this.canvas.parentElement!;
    const rect = host.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    return { width: rect.width, height: rect.height };
  }

  render(doc: CADDocument, view: Viewport, overlay: Overlay): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    if (!this.under) {
      ctx.fillStyle = COLORS.background;
      ctx.fillRect(0, 0, view.width, view.height);
    }
    // From here on everything is drawn on the drawing's plane; see view/viewport.ts.
    if (view.turned) ctx.transform(...view.planeTransform());
    const kept = this.under?.drawing ?? 1;
    // What stays is drawn once, after the fade, so that it is not laid over itself.
    if (kept > 0) this.drawDrawing(doc, view, overlay, kept === 1);
    if (kept < 1) {
      // The drawing gives way to the finished part. What the user is working on does
      // not: what is selected or pointed at, regions being picked, the toolpath picked in
      // the list, and the marks where a cut goes into its neighbour.
      this.fadeSoFar(kept);
      this.drawRegionFills(doc, view);
      if (this.showToolpathBackplot) this.drawPickedToolpath(doc, view);
      this.drawEntities(doc, view, overlay, true);
      if (!this.diff) this.drawCutMarks(view);
      if (!this.diff) this.drawJointMarks(doc, view);
    }
    this.drawSelectedSegments(doc, view);
    this.drawSelectedPoints(doc, view);
    this.drawSelectionRect(view, overlay);
    this.drawPreviews(view, overlay.previews);
    this.drawSnap(view, overlay);
    this.drawTransformBox(view, overlay);
    if (overlay.alignmentGuides?.length) this.drawAlignmentGuides(view, overlay.alignmentGuides);
    if (overlay.diagnostics?.length) this.drawDiagnostics(view, overlay.diagnostics);
    if (overlay.stitchPreview) this.drawStitchPreview(view, overlay.stitchPreview);
    if (overlay.flipPreview) this.drawFlipPreview(view, overlay.flipPreview);
  }

  /** The grid, the shapes, their toolpaths and what is written on them. */
  private drawDrawing(
    doc: CADDocument,
    view: Viewport,
    overlay: Overlay,
    all: boolean,
  ): void {
    this.drawGrid(doc, view);
    this.drawWorkArea(doc, view);
    this.uncoverBanana();
    // Under the geometry: the wrap is context for what's drawn, never a mark on it.
    if (this.showRotaryWrap) this.drawRotaryWrap(doc, view);
    this.drawOrigin(doc, view);
    this.drawRegionFills(doc, view);
    // Before-geometry goes UNDER the document: what is there now should never be
    // hidden by what used to be. (In the probe, drawing removals last buried
    // every addition beneath them.)
    this.drawDiffGhosts(view);
    // The unselected toolpaths' cutter paths, UNDER the drawing — see
    // `drawToolpathBackplot` for why the two halves are split around it.
    if (this.showToolpathBackplot) this.drawToolpathBackplot(doc, view, false);
    if (this.showPartNotes && !this.diff) this.written(() => this.drawPartNotes(doc, view));
    this.drawEntities(doc, view, overlay);
    if (all && !this.diff) this.drawCutMarks(view);
    if (all && !this.diff) this.drawJointMarks(doc, view);
    // Clouds go over both, so a marked change is not covered by the geometry it
    // marks.
    if (this.diff) this.drawDiffMarkers(doc, view);
    // Over the geometry the toolpath was derived from, under the dimensions and
    // constraint badges: the path is what the machine does to the drawing, so it
    // reads as a layer on top of it, but it must not bury the annotations.
    if (this.showToolpathBackplot && all) this.drawPickedToolpath(doc, view);
    // Drill-hole markers go over the geometry (see the method) but are part of
    // the toolpath overlay, so the View ▸ Toolpaths toggle hides them too.
    if (this.showToolpathBackplot) this.drawDrillMarkers(doc, view, false);
    if (this.showToolpathBackplot) this.drawReliefOverlays(doc, view);
    this.written(() => {
      if (this.showDimensions) this.drawDimensions(doc, view, overlay);
      this.drawConstraints(doc, view, overlay);
    });
  }

  /** The path of the toolpath picked in the list, and its holes if it drills. */
  private drawPickedToolpath(doc: CADDocument, view: Viewport): void {
    this.drawToolpathBackplot(doc, view, true);
    this.drawDrillMarkers(doc, view, true);
  }

  /** Draw something that is read, as strongly as {@link notes} says. */
  private written(draw: () => void): void {
    if (this.notes === 0) return;
    this.ctx.save();
    this.ctx.globalAlpha = this.notes;
    draw();
    this.ctx.restore();
  }

  /** Leave `amount` of everything drawn so far, whatever it was drawn with. */
  private fadeSoFar(amount: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = `rgba(0,0,0,${amount})`;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
  }

  // --- grid ----------------------------------------------------------------
  private drawGrid(doc: CADDocument, view: Viewport): void {
    const ctx = this.ctx;
    const unit = doc.displayUnit;
    const spec = computeGrid(view.scale, unit);
    const vb = view.visibleWorldBounds();
    const box = view.planeBox();

    // Lines, axes and ruler numbers all count from the work origin (WCS zero),
    // the point the status bar and G-code call X0 Y0 — see gridTicks.
    const { ox, oy } = resolveOrigin(doc);

    const drawLines = (stepMM: number, color: string, lineWidth: number) => {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      // vertical lines (constant x)
      for (const { world: x } of gridTicks(vb.min.x, vb.max.x, stepMM, ox)) {
        const sx = Math.round(view.worldToScreen({ x, y: 0 }).x) + 0.5;
        ctx.moveTo(sx, box.y0);
        ctx.lineTo(sx, box.y1);
      }
      // horizontal lines (constant y)
      for (const { world: y } of gridTicks(vb.min.y, vb.max.y, stepMM, oy)) {
        const sy = Math.round(view.worldToScreen({ x: 0, y }).y) + 0.5;
        ctx.moveTo(box.x0, sy);
        ctx.lineTo(box.x1, sy);
      }
      ctx.stroke();
    };

    // Only draw minor lines when they aren't too dense to be useful.
    if (view.toScreenLen(spec.minorMM) >= 6) {
      drawLines(spec.minorMM, COLORS.gridMinor, 1);
    }
    drawLines(spec.majorMM, COLORS.gridMajor, 1);

    this.drawAxes(view, ox, oy);
    // The grid would cross the material as a mesh, so it gives way as that comes in.
    const left = this.notes * (1 - (this.under?.amount ?? 0));
    if (left < 1) this.fadeSoFar(left);
    // The rulers run along two edges of the view, which is where the grid's lines end
    // only while it is looked at straight down.
    if (!view.turned) this.drawGridLabels(view, spec.majorMM, unit, spec.labelDecimals, ox, oy);
  }

  /**
   * The red/green axis lines through the work origin, where the origin marker
   * and the rulers' zero are. They used to cross at the sheet's corner, a point
   * that is X0 Y0 to nothing on a New Project job (its blank sits at 50, 50).
   */
  private drawAxes(view: Viewport, ox: number, oy: number): void {
    const ctx = this.ctx;
    const origin = view.worldToScreen({ x: ox, y: oy });
    const box = view.planeBox();
    ctx.lineWidth = 1.2;
    // Y axis (work x = 0) — vertical green line
    if (origin.x >= box.x0 && origin.x <= box.x1) {
      const sx = Math.round(origin.x) + 0.5;
      ctx.strokeStyle = COLORS.axisY;
      ctx.beginPath();
      ctx.moveTo(sx, box.y0);
      ctx.lineTo(sx, box.y1);
      ctx.stroke();
    }
    // X axis (work y = 0) — horizontal red line
    if (origin.y >= box.y0 && origin.y <= box.y1) {
      const sy = Math.round(origin.y) + 0.5;
      ctx.strokeStyle = COLORS.axisX;
      ctx.beginPath();
      ctx.moveTo(box.x0, sy);
      ctx.lineTo(box.x1, sy);
      ctx.stroke();
    }
  }

  private drawGridLabels(
    view: Viewport,
    majorMM: number,
    unit: Unit,
    decimals: number,
    ox: number,
    oy: number,
  ): void {
    const ctx = this.ctx;
    const vb = view.visibleWorldBounds();
    ctx.fillStyle = COLORS.gridLabel;
    ctx.font = GRID_LABEL_FONT;

    const fmt = (mm: number) => formatLength(mm, unit, decimals);
    const bottomY = view.height - 3;

    // The rails carry bare numbers and the unit is named ONCE, in the corner
    // where they meet — what a ruler does (Illustrator, Inkscape, LightBurn).
    // Repeating it down every tick is the thing a ruler is at pains not to do.
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(unit, LABEL_INSET, bottomY);
    const cornerRight = LABEL_INSET + ctx.measureText(unit).width;
    const cornerTop = bottomY - GRID_LABEL_PX;

    // Y labels up the left edge, stopping clear of the corner tag they share a
    // column with.
    ctx.textBaseline = "middle";
    for (const { world: y, value } of gridTicks(vb.min.y, vb.max.y, majorMM, oy)) {
      const sy = view.worldToScreen({ x: 0, y }).y;
      if (sy < 8 || sy + GRID_LABEL_PX / 2 > cornerTop - LABEL_GAP) continue;
      ctx.fillText(fmt(value), LABEL_INSET, sy);
    }

    // X labels along the bottom edge, clearing the corner tag on the left and
    // the canvas edge on the right.
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    for (const { world: x, value } of gridTicks(vb.min.x, vb.max.x, majorMM, ox)) {
      const sx = view.worldToScreen({ x, y: 0 }).x;
      const label = fmt(value);
      const half = ctx.measureText(label).width / 2;
      if (sx - half < cornerRight + LABEL_GAP || sx + half > view.width - LABEL_INSET) continue;
      ctx.fillText(label, sx, bottomY);
    }
  }

  /** Clear what has been drawn where the banana is, so that it shows from under this canvas. */
  private uncoverBanana(): void {
    const discs = this.under?.banana;
    if (!discs) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); // it is where it is seen, not on the plane
    ctx.globalCompositeOperation = "destination-out";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.beginPath();
    for (const { x, y, r } of discs) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, 2 * Math.PI);
    }
    ctx.fill();
    ctx.restore();
  }

  // --- work area -----------------------------------------------------------
  private drawWorkArea(doc: CADDocument, view: Viewport): void {
    const ctx = this.ctx;
    const a = view.worldToScreen({ x: 0, y: 0 });
    const b = view.worldToScreen({ x: doc.canvas.width, y: doc.canvas.height });
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    // The fills stand in for the material, so they go as the material itself comes in.
    const fills = 1 - (this.under?.amount ?? 0);

    ctx.save();
    ctx.fillStyle = COLORS.workArea;
    ctx.globalAlpha = 0.35 * fills;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = COLORS.workAreaBorder;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));

    // A positioned flat blank (doc.stockRect) is drawn inside the work area as a
    // distinct, lighter block — the material — so it's clear which region is stock
    // and which is spare work area (e.g. room for fixtures). Rotary ignores it.
    // A job re-nested across several sheets draws every sheet as stock, side by
    // side, each named — the label is how you tell which program cuts which.
    // Another board is drawn the same way, and its label says how thick it is.
    const r = doc.stockRect;
    if ((r || doc.boards.length > 0) && !doc.isRotary) {
      const sheets = sheetRects(doc);
      sheets.forEach((s, k) => {
        const ra = view.worldToScreen({ x: s.x, y: s.y });
        const rb = view.worldToScreen({ x: s.x + s.width, y: s.y + s.height });
        const rx = Math.min(ra.x, rb.x);
        const ry = Math.min(ra.y, rb.y);
        const rw = Math.abs(rb.x - ra.x);
        const rh = Math.abs(rb.y - ra.y);
        ctx.fillStyle = COLORS.stock;
        ctx.globalAlpha = 0.55 * fills;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = COLORS.stockBorder;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.round(rx) + 0.5, Math.round(ry) + 0.5, Math.round(rw), Math.round(rh));
        if (sheets.length > 1) {
          ctx.fillStyle = COLORS.stockBorder;
          ctx.font = "12px system-ui, sans-serif";
          ctx.textBaseline = "bottom";
          const thickness = s.board?.thickness ?? doc.stockThickness;
          ctx.fillText(sheetName(doc, k + 1, sheets.length, thickness), rx + 4, ry - 4);
        }
      });
    }
    ctx.restore();
  }

  // --- rotary wrap hint ----------------------------------------------------
  /**
   * Rotary (4th axis): the degree ruler along the wrapped axis, the quarter-turn
   * guides, the A0 line and the seam edges. Explains, in the flat top view, what
   * the canvas becomes once it is rolled onto the rod — see view/rotaryOverlay.ts
   * for the model (and for why A0 tracks the work origin, not the canvas edge).
   * No-op for every non-rotary document.
   */
  private drawRotaryWrap(doc: CADDocument, view: Viewport): void {
    const hint = rotaryWrapHint(doc, view.scale);
    if (!hint) return;
    const ctx = this.ctx;
    const wrapX = hint.wrapAxis === "x";
    // Screen unit vectors for the two work axes, so the wrapped/linear layout is
    // written once and both wrap axes fall out of it (world +y is screen −y).
    const uWrap: Vec2 = wrapX ? { x: 1, y: 0 } : { x: 0, y: -1 };
    const uLin: Vec2 = wrapX ? { x: 0, y: -1 } : { x: 1, y: 0 };
    /** (wrapped mm, along-the-length mm) → screen px. */
    const at = (w: number, l: number): Vec2 =>
      view.worldToScreen(wrapX ? { x: w, y: l } : { x: l, y: w });
    const off = (p: Vec2, u: Vec2, d: number): Vec2 => ({ x: p.x + u.x * d, y: p.y + u.y * d });
    const stroke = (a: Vec2, b: Vec2) => {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    };

    ctx.save();

    // Quarter-turn guides across the design — where 90°/180°/270° land.
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.rotaryWrapGuide;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    for (const t of hint.ticks) {
      if (!t.major || t.deg === 0) continue;
      const a = at(t.coordMM, 0);
      const b = at(t.coordMM, hint.length);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // A0 — where the rotary word reads zero. It follows the WORK ORIGIN rather
    // than the canvas edge, which is exactly the part that isn't guessable.
    ctx.strokeStyle = COLORS.rotaryWrap;
    if (hint.zeroCoordMM >= 0 && hint.zeroCoordMM <= hint.span) {
      ctx.setLineDash([10, 4, 2, 4]);
      stroke(at(hint.zeroCoordMM, 0), at(hint.zeroCoordMM, hint.length));
    }

    // The seam: both wrapped extremes are the SAME line once the sheet is rolled up.
    ctx.lineWidth = 1.5;
    ctx.setLineDash([2, 3]);
    for (const s of hint.seams) stroke(view.worldToScreen(s.a), view.worldToScreen(s.b));

    // Degree ruler, just OUTSIDE the far edge so it never sits over the design.
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.fillStyle = COLORS.rotaryWrap;
    ctx.font = "10px ui-monospace, monospace";
    ctx.beginPath();
    for (const t of hint.ticks) {
      const p = at(t.coordMM, hint.length);
      const q = off(p, uLin, t.major ? 9 : 4);
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();
    ctx.textAlign = wrapX ? "center" : "left";
    ctx.textBaseline = wrapX ? "bottom" : "middle";
    for (const t of hint.ticks) {
      if (!t.major) continue;
      const p = off(at(t.coordMM, hint.length), uLin, 12);
      ctx.fillText(tickLabel(t), p.x, p.y);
    }

    // "seam" tags tucked just inside each wrapped extreme, at mid-length — clear
    // of the corners, where the origin marker and the ruler head already live.
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    hint.seams.forEach((_, i) => {
      const inward = i === 0 ? 1 : -1;
      const p = off(at(i === 0 ? 0 : hint.span, hint.length / 2), uWrap, 9 * inward);
      ctx.fillText("seam", p.x, p.y);
    });

    // Readout under the work area (the ruler owns the far edge).
    const head = view.worldToScreen({ x: 0, y: 0 });
    ctx.font = "11px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(hint.legend, head.x, head.y + 8);
    if (hint.warning) {
      ctx.fillStyle = "#f5a623";
      ctx.fillText(`Warning · ${hint.warning}`, head.x, head.y + 24);
    }
    ctx.restore();
  }

  // --- origin marker -------------------------------------------------------
  private drawOrigin(doc: CADDocument, view: Viewport): void {
    const ctx = this.ctx;
    const { ox, oy } = resolveOrigin(doc);
    const o = view.worldToScreen({ x: ox, y: oy });
    const originSelected = doc.selectedPoints.some((p) => p.entityId === ORIGIN_ENTITY_ID);
    const arm = 22; // screen px

    ctx.save();
    ctx.lineWidth = 1.5;

    // X arm → red
    ctx.strokeStyle = "#e05555";
    ctx.fillStyle = "#e05555";
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(o.x + arm, o.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(o.x + arm, o.y);
    ctx.lineTo(o.x + arm - 6, o.y - 3.5);
    ctx.lineTo(o.x + arm - 6, o.y + 3.5);
    ctx.closePath();
    ctx.fill();

    // Y arm ↑ green
    ctx.strokeStyle = "#4fc87a";
    ctx.fillStyle = "#4fc87a";
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(o.x, o.y - arm);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(o.x, o.y - arm);
    ctx.lineTo(o.x - 3.5, o.y - arm + 6);
    ctx.lineTo(o.x + 3.5, o.y - arm + 6);
    ctx.closePath();
    ctx.fill();

    // Centre dot — highlighted when selected for constraint wiring
    ctx.lineWidth = 1;
    if (originSelected) {
      ctx.fillStyle = COLORS.selectedPoint;
      ctx.strokeStyle = COLORS.selectedPointRing;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(o.x - 4, o.y - 4, 8, 8);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(o.x, o.y, 2.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Axis labels
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillStyle = "#e05555";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("X", o.x + arm + 4, o.y);
    ctx.fillStyle = "#4fc87a";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText("Y", o.x, o.y - arm - 3);

    ctx.restore();
  }

  // --- region-pick shading ---------------------------------------------------
  private drawRegionFills(doc: CADDocument, view: Viewport): void {
    if (!doc.regionPickFills?.length && !doc.regionPickHoverFill) return;
    const ctx = this.ctx;
    const trace = (rings: { x: number; y: number }[][]) => {
      ctx.beginPath();
      for (const ring of rings) {
        if (ring.length < 3) continue;
        const s0 = view.worldToScreen(ring[0]);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < ring.length; i++) {
          const s = view.worldToScreen(ring[i]);
          ctx.lineTo(s.x, s.y);
        }
        ctx.closePath();
      }
    };
    if (doc.regionPickFills) {
      ctx.save();
      if (doc.toolpathHighlightColor) {
        ctx.fillStyle = doc.toolpathHighlightColor;
        ctx.globalAlpha = 0.22;
      } else {
        ctx.fillStyle = COLORS.regionFill;
      }
      for (const rings of doc.regionPickFills) {
        trace(rings);
        ctx.fill("evenodd");
      }
      ctx.restore();
    }
    if (doc.regionPickHoverFill) {
      ctx.fillStyle = COLORS.regionFillHover;
      trace(doc.regionPickHoverFill);
      ctx.fill("evenodd");
    }
  }

  // --- entities ------------------------------------------------------------
  /** Under the geometry, so a shape is never hidden by the name of what it is on. */
  private drawPartNotes(doc: CADDocument, view: Viewport): void {
    if (this.partNotes.length === 0) return;
    const ctx = this.ctx;
    const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
    ctx.save();
    ctx.font = NOTE_FONT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = COLORS.partNote;
    ctx.strokeStyle = COLORS.partNote;
    ctx.lineWidth = 1.25;
    for (const note of this.partNotes) {
      const e = byId.get(note.entityId);
      if (!e || e.visible === false || !doc.layerFor(e).visible) continue;
      if (this.previewHiddenIds.has(e.id)) continue; // a ghost is standing in for it
      const at = placeNote(
        note,
        noteMoved(note, e),
        (p) => view.worldToScreen(p),
        view.scale,
        (s) => ctx.measureText(s).width,
      );
      if (!at) continue;
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.rotate(at.turn);
      if (at.textAt !== null && note.name) ctx.fillText(note.name, at.textAt, 0);
      if (at.arrow) {
        ctx.translate(at.arrow.at, at.arrow.down);
        if (at.arrow.across) ctx.rotate(Math.PI / 2);
        const h = at.arrow.half;
        ctx.beginPath();
        ctx.moveTo(-h, 0);
        ctx.lineTo(h, 0);
        for (const s of [-1, 1]) {
          ctx.moveTo(s * (h - 4), -3);
          ctx.lineTo(s * h, 0);
          ctx.lineTo(s * (h - 4), 3);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** Over the geometry: the strip of a part that the cut beside it would take away. */
  private drawCutMarks(view: Viewport): void {
    if (this.cutMarks.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = NOTE_FONT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    const labels: { text: string; x: number; y: number }[] = [];
    for (const mark of this.cutMarks) {
      ctx.beginPath();
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (const ring of mark.area) {
        ring.forEach((p, i) => {
          const s = view.worldToScreen(p);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
          x0 = Math.min(x0, s.x);
          y0 = Math.min(y0, s.y);
          x1 = Math.max(x1, s.x);
          y1 = Math.max(y1, s.y);
        });
        ctx.closePath();
      }
      ctx.fillStyle = COLORS.cutIntoFill;
      ctx.strokeStyle = COLORS.cutInto;
      ctx.fill("evenodd");
      ctx.stroke();
      // Zoomed out far enough that the strip is a speck, words would only cover it.
      if (mark.label && Math.max(x1 - x0, y1 - y0) >= 24)
        // Below the strip: on it, the selected part's handles would cover the words.
        labels.push({ text: mark.label, x: (x0 + x1) / 2, y: y1 + 20 });
    }
    for (const { text, x, y } of labels) this.warnPlate(text, x, y);
    ctx.restore();
  }

  /** Words on a plate, centred on a point, in the colour of a mark that warns. */
  private warnPlate(text: string, x: number, y: number): void {
    const ctx = this.ctx;
    const w = ctx.measureText(text).width + 12;
    ctx.fillStyle = COLORS.background;
    ctx.strokeStyle = COLORS.cutInto;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(Math.round(x - w / 2) + 0.5, Math.round(y - 10) + 0.5, Math.round(w), 20);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = COLORS.cutInto;
    ctx.fillText(text, x, y + 1);
  }

  /** Over the geometry: the edges of a finger joint that could not be drawn, and why. */
  private drawJointMarks(doc: CADDocument, view: Viewport): void {
    const marks = this.jointMarks(doc);
    if (marks.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = NOTE_FONT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = COLORS.cutInto;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (const [p, q] of marks.flatMap((m) => m.edges)) {
      const a = view.worldToScreen(p);
      const b = view.worldToScreen(q);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    // A box has a joint at every corner, and one cause stops them all: a reason that
    // would land on another is left out rather than written over it.
    const placed: { x: number; y: number; half: number }[] = [];
    for (const { edges, at, label } of marks) {
      const s = view.worldToScreen(at);
      const seen = [s, ...(edges[0] ?? []).map((p) => view.worldToScreen(p))];
      const xs = seen.map((p) => p.x);
      const ys = seen.map((p) => p.y);
      if (Math.max(...xs) < 0 || Math.max(...ys) < 0) continue;
      if (Math.min(...xs) > view.width || Math.min(...ys) > view.height) continue;
      const half = ctx.measureText(label).width / 2 + 6;
      // Kept whole on the canvas where it fits: panels are often laid out at its edge,
      // and zoomed in on the middle of a joint its foot is out of sight.
      const x = 2 * half + 8 > view.width ? view.width / 2 : Math.min(Math.max(s.x, half + 4), view.width - half - 4);
      const y = Math.min(Math.max(s.y + 20, 14), view.height - 14);
      if (placed.some((o) => Math.abs(o.y - y) < 24 && Math.abs(o.x - x) < o.half + half)) continue;
      placed.push({ x, y, half });
      this.warnPlate(label, x, y);
    }
    ctx.restore();
  }

  /** `liveOnly`: only what is selected or under the pointer. */
  private drawEntities(
    doc: CADDocument,
    view: Viewport,
    overlay: Overlay,
    liveOnly = false,
  ): void {
    const vb = view.visibleWorldBounds();
    // Edit Block is a CONTEXT, so the canvas has to show its boundary: anything
    // outside the block being edited is dimmed, the way Fusion, Illustrator and
    // Inkscape mark an entered group. The renderer never read the edit state
    // before, so deselecting inside the mode left no indication anywhere that
    // one was active.
    const editing = doc.editingBlock;
    const inContext =
      editing !== null
        ? new Set(
            (() => {
              const blk = doc.groups.find((g) => g.id === editing);
              return blk ? blockSubtreeEntityIds(doc, blk) : [];
            })(),
          )
        : null;
    for (const e of doc.entities) {
      // Never drawn as a point. NOT "rendered by drawOrigin", which this said
      // for a long time and which is false: drawOrigin puts the axis glyph at
      // resolveOrigin (the WCS zero, mid-stock on a centred origin), while this
      // entity is the sketch datum pinned at world (0,0). Two different points,
      // and on any project made through New Project the stock lands at (50,50)
      // so they are never the same one.
      if (e.id === ORIGIN_ENTITY_ID) continue;
      const b = e.bounds();
      if (b.max.x < vb.min.x || b.min.x > vb.max.x || b.max.y < vb.min.y || b.min.y > vb.max.y)
        continue;
      const layer = doc.layerFor(e);
      if (!layer.visible) continue;
      if (e.visible === false) continue;
      if (this.previewHiddenIds.has(e.id)) continue; // a ghost is standing in for it

      const isHover = overlay.hover === e.id;
      if (liveOnly && !e.selected && !isHover) continue;
      const isToolpathHighlight = doc.toolpathHighlightIds?.has(e.id) ?? false;
      const dofStatus = this.entityStatus.get(e.id);
      const isStaleInstance = this.stalePatternEntityIds.has(e.id);

      // Compare mode takes the whole cascade below selection and hover.
      //
      // It has to. The constraint-status colours sit ABOVE layer.color, and a
      // normal design is almost entirely under-defined — a mounting plate with
      // four dimensions on it still has 37 free DOFs — so a diff expressed as a
      // colour further down the chain renders ENTIRELY BLUE and shows nothing.
      // That is not a hypothetical: it is the first frame the legibility probe
      // produced. While comparing, "did this change" is the only question being
      // asked, so DOF, fixture, stale-instance and layer colour all stand down;
      // selection and hover stay on top because they answer "what am I pointing
      // at", which the user still needs.
      const diffClass = this.diff?.classOf.get(e.id) ?? null;
      if (diffClass !== null) {
        if (!this.diff!.show[diffClass]) continue;
        const diffColor = e.selected
          ? COLORS.entitySelected
          : isHover
            ? COLORS.entityHover
            : diffClass === "added"
              ? COLORS.diffAdded
              : diffClass === "changed"
                ? COLORS.diffChanged
                : COLORS.diffUnchanged;
        this.ctx.save();
        if (e.isConstruction) this.ctx.setLineDash([5, 5]);
        this.drawEntity(e, view, diffColor, diffClass === "unchanged" ? 1.5 : 2);
        this.ctx.restore();
        continue;
      }

      const master = this.patternMasters.has(e.id);
      const linked = this.linkedSelection.has(e.id);
      const color = master && !isToolpathHighlight ? COLORS.patternMaster : e.selected
        ? COLORS.entitySelected
        : isHover
          ? COLORS.entityHover
          : isToolpathHighlight
            ? (doc.toolpathHighlightColor ?? COLORS.toolpathHighlight)
            : e.isConstruction
              ? COLORS.entityConstruction
              : isStaleInstance
                ? COLORS.entityPatternStale
                : dofStatus === "conflict"
                  ? COLORS.entityConflict
                  : layer.fixture
                    ? COLORS.fixture
                    : dofStatus === "under-defined"
                      ? COLORS.entityUnderDefined
                      : layer.color;
      const width = linked || master ? 2.5 : 1.5;
      this.ctx.save();
      if (inContext && !inContext.has(e.id)) this.ctx.globalAlpha = DIMMED_OUT_OF_CONTEXT;
      // Once the cutter path itself is on screen, the geometry the operation is
      // ASSIGNED steps back and becomes context. Both are drawn in the
      // operation's colour, so at full strength a profile shows two identical
      // outlines a tool-radius apart with nothing saying which is the part and
      // which is the cut. Dimming the one that is not the answer is what makes
      // the other one the answer.
      if (isToolpathHighlight && doc.toolpathBackplots.length > 0) this.ctx.globalAlpha *= 0.45;
      if (e.isConstruction) {
        this.ctx.setLineDash([5, 5]);
      } else if (linked) {
        this.ctx.setLineDash([6, 3]);
      } else if (layer.fixture) {
        this.ctx.setLineDash([2, 3]); // fixtures: keep-out, not a cut path
      }
      this.drawEntity(e, view, color, width);
      this.ctx.restore();
      if (e.selected && !linked && !doc.selectionGroupOf(e.id)) this.drawHandles(e, view);
    }
  }

  /**
   * The BEFORE geometry: entities the other file has that this one does not
   * (solid), and the previous state of every changed entity (dashed).
   *
   * These belong to a different CADDocument, so they are drawn straight from
   * `drawEntity` and never hit-tested — you cannot select, snap to, or edit the
   * past. Both use the removed red on purpose: two amber tones a shade apart
   * were indistinguishable on screen, so "which of these two rings is the old
   * one" had no answer. Reusing a colour the user has already learned answers it
   * without a legend.
   */
  private drawDiffGhosts(view: Viewport): void {
    const diff = this.diff;
    if (!diff) return;
    const ctx = this.ctx;
    const vb = view.visibleWorldBounds();
    const onScreen = (e: Entity): boolean => {
      const b = e.bounds();
      return !(
        b.max.x < vb.min.x ||
        b.min.x > vb.max.x ||
        b.max.y < vb.min.y ||
        b.min.y > vb.max.y
      );
    };

    if (diff.show.removed) {
      for (const e of diff.removed) {
        if (!onScreen(e)) continue;
        this.drawEntity(e, view, COLORS.diffRemoved, 2);
      }
    }
    if (diff.show.changed) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      for (const [id, e] of diff.before) {
        if (!onScreen(e) || diff.classOf.get(id) !== "changed") continue;
        this.drawEntity(e, view, COLORS.diffRemoved, 1.5);
      }
      ctx.restore();
    }
  }

  /**
   * Revision clouds around the changes you would otherwise miss.
   *
   * A 0.2 mm move is 1.7 px at the zoom a whole design is viewed at. Drawing the
   * before-state does not help — the two outlines land on the same pixels and
   * read as one slightly thick line — so the change is invisible in world space
   * by construction, and no colour fixes that. The cloud is drawn in SCREEN
   * space, at a size that does not depend on zoom, which is the same reason
   * AutoCAD's DWG Compare draws one.
   *
   * It is drawn only where it is needed: if the before and after outlines are
   * more than {@link DIFF_OBVIOUS_PX} apart on screen, the change is already
   * visible and a cloud would just be noise — which matters most in the case
   * that motivates clouds at all, an array where every instance moved. Zoom in
   * and the clouds retire themselves as the geometry becomes self-evident.
   */
  private drawDiffMarkers(doc: CADDocument, view: Viewport): void {
    const diff = this.diff;
    if (!diff) return;
    const vb = view.visibleWorldBounds();
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = COLORS.diffMarker;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([]);

    const visible = (b: Bounds): boolean =>
      !(b.max.x < vb.min.x || b.min.x > vb.max.x || b.max.y < vb.min.y || b.min.y > vb.max.y);

    // Collected before any is drawn, because whether to draw them at all depends
    // on how many there are.
    const pending: { b: Bounds; r: number }[] = [];
    // The focused change is clouded unconditionally: it is marked because
    // someone asked where it is, not because it is too small to see, so neither
    // the size threshold nor the count cap applies to it.
    const focused: { b: Bounds; r: number }[] = [];
    for (const e of doc.entities) {
      const cls = diff.classOf.get(e.id);
      if (cls === undefined || cls === "unchanged" || !diff.show[cls]) continue;
      if (!doc.layerFor(e).visible || e.visible === false) continue;
      const b = e.bounds();
      if (!visible(b)) continue;

      if (diff.focused.has(e.id)) {
        focused.push({ b, r: cloudRadiusPx(b, view.scale) });
        continue;
      }
      if (!needsCloud(diff.before.get(e.id)?.bounds(), b, view.scale)) continue;
      pending.push({ b, r: cloudRadiusPx(b, view.scale) });
    }
    if (diff.show.removed) {
      for (const e of diff.removed) {
        const b = e.bounds();
        if (!visible(b)) continue;
        if (diff.focused.has(e.id)) {
          focused.push({ b, r: cloudRadiusPx(b, view.scale) });
          continue;
        }
        // No before/after pair for a removal — its own size decides.
        if (!needsCloud(undefined, b, view.scale)) continue;
        pending.push({ b, r: cloudRadiusPx(b, view.scale) });
      }
    }

    const draw = ({ b, r }: { b: Bounds; r: number }): void => {
      const c = view.worldToScreen({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 });
      revisionCloud(ctx, c.x, c.y, r);
    };
    if (cloudsWorthDrawing(pending.length)) pending.forEach(draw);
    // The focused change is exempt from the SIZE threshold — it is marked
    // because someone asked where it is, not because it is too small — but not
    // from the count cap. A collapsed row covering forty instances would
    // otherwise cloud all forty and rebuild the wallpaper the cap exists to
    // prevent; framing the array is what answers "where" for that row.
    if (cloudsWorthDrawing(focused.length)) {
      ctx.strokeStyle = COLORS.entityHover;
      ctx.lineWidth = 2;
      focused.forEach(draw);
    }
    ctx.restore();
  }

  private drawEntity(e: Entity, view: Viewport, color: string, width: number): void {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    switch (e.type) {
      case "line": {
        const l = e as LineEntity;
        this.moveTo(l.a, view);
        this.lineTo(l.b, view);
        break;
      }
      case "point": {
        // A small fixed-size cross — AutoCAD's PDMODE=2. A bare dot is that
        // format's default and is famously hard to see, which is why the cross
        // is what people set it to. Screen-sized rather than world-sized, like
        // the transform handles: a point has no extent to scale with.
        const pt = e as PointEntity;
        const sp = view.worldToScreen(pt.pos);
        const arm = 4;
        ctx.moveTo(sp.x - arm, sp.y);
        ctx.lineTo(sp.x + arm, sp.y);
        ctx.moveTo(sp.x, sp.y - arm);
        ctx.lineTo(sp.x, sp.y + arm);
        break;
      }
      case "circle": {
        const c = e as CircleEntity;
        const s = view.worldToScreen(c.center);
        ctx.arc(s.x, s.y, view.toScreenLen(c.radius), 0, Math.PI * 2);
        break;
      }
      case "polybezier": {
        // Stroked as real CUBICS via bezierCurveTo, not as the flattened
        // outline: the canvas draws a true curve at any zoom, where a polyline
        // at a fixed tolerance shows its facets once you zoom in far enough.
        // CAM still uses `outlinePoints`, which is the same curve sampled.
        const pb = e as PolyBezierEntity;
        const n = pb.segmentCount();
        if (n === 0) break;
        const first = pb.segment(0);
        if (!first) break;
        const s0 = view.worldToScreen(first[0]);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 0; i < n; i++) {
          const s = pb.segment(i);
          if (!s) continue;
          const c1 = view.worldToScreen(s[1]);
          const c2 = view.worldToScreen(s[2]);
          const p3 = view.worldToScreen(s[3]);
          ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p3.x, p3.y);
        }
        if (pb.closed) ctx.closePath();
        break;
      }
      case "ellipse": {
        // `outlinePoints` rather than ctx.ellipse(): one tessellation serves the
        // canvas, CAM, the boolean ops and hit-testing, so what is drawn and
        // what is cut cannot drift. The tolerance is half a screen pixel in
        // world units, as the rectangle below uses.
        const el = e as EllipseEntity;
        const p = el.outlinePoints(view.toWorldLen(0.5)).map((q: Vec2) => view.worldToScreen(q));
        ctx.moveTo(p[0].x, p[0].y);
        for (let i = 1; i < p.length; i++) ctx.lineTo(p[i].x, p[i].y);
        ctx.closePath();
        break;
      }
      case "rectangle": {
        const r = e as RectEntity;
        // outlinePoints, not corners: this draws the BOUNDARY, so it has to
        // follow whatever shape the corners are. `c.length` for the same reason
        // — hardcoding 4 is what would leave the canvas drawing square corners
        // after a radius exists.
        const c = r.outlinePoints(view.toWorldLen(0.5)).map((p) => view.worldToScreen(p));
        ctx.moveTo(c[0].x, c[0].y);
        for (let i = 1; i < c.length; i++) ctx.lineTo(c[i].x, c[i].y);
        ctx.closePath();
        break;
      }
      case "polyline": {
        const pl = e as PolylineEntity;
        // outlinePoints, not points: this draws the BOUNDARY, so it has to
        // follow the shaped corners rather than the vertices they cut off.
        const pts = pl.outlinePoints(view.toWorldLen(0.5));
        if (pts.length > 0) {
          this.moveTo(pts[0], view);
          for (let i = 1; i < pts.length; i++) this.lineTo(pts[i], view);
          if (pl.closed) ctx.closePath();
        }
        break;
      }
      case "arc": {
        const arc = e as ArcEntity;
        const sc = view.worldToScreen(arc.center);
        const sr = view.toScreenLen(arc.radius);
        // World CCW arc → canvas anticlockwise=true, angles negated (Y-flip).
        ctx.arc(sc.x, sc.y, sr, -arc.startAngle, -arc.endAngle, true);
        break;
      }
      case "bezier": {
        const bz = e as BezierEntity;
        const s0 = view.worldToScreen(bz.p0);
        const s1 = view.worldToScreen(bz.p1);
        const s2 = view.worldToScreen(bz.p2);
        const s3 = view.worldToScreen(bz.p3);
        ctx.moveTo(s0.x, s0.y);
        ctx.bezierCurveTo(s1.x, s1.y, s2.x, s2.y, s3.x, s3.y);
        break;
      }
      case "text": {
        const te = e as TextEntity;
        const font = getFont(te.fontId);
        if (!font) {
          // Placeholder bounding box
          const sp = view.worldToScreen(te.position);
          const w = view.toScreenLen(te.sizeMM * 0.6 * Math.max(te.text.length, 1));
          const h = view.toScreenLen(te.sizeMM * 1.2);
          ctx.rect(sp.x, sp.y - h, w, h);
          break;
        }
        ctx.stroke(); // flush any pending path
        ctx.beginPath();
        const sp = view.worldToScreen(te.position);
        const sizePx = view.toScreenLen(te.sizeMM);
        ctx.save();
        ctx.translate(sp.x, sp.y);
        ctx.rotate(-te.angle);
        // opentype path is Y-down; canvas is also Y-down (after worldToScreen) ✓
        //
        // One stroke PER LINE, placed by the shared layout (#244) — the same
        // call `textToContours` and the ink box make. `dy` is Y-UP in the
        // layout's frame and this context is Y-down, so it is subtracted.
        for (const line of layoutTextLines(
          te.fontId,
          te.text,
          te.sizeMM,
          te.align,
          te.lineSpacing,
        )) {
          const pathData = textPathData(font, line.text, sizePx);
          if (!pathData) continue;
          ctx.save();
          ctx.translate(view.toScreenLen(line.dx), -view.toScreenLen(line.dy));
          ctx.stroke(new Path2D(pathData));
          ctx.restore();
        }
        ctx.restore();
        return; // already stroked, skip the outer stroke() call
      }
      case "image": {
        const ie = e as RasterImageEntity;
        const cs = ie.corners().map((p) => view.worldToScreen(p));
        const cv = getImageCanvas(ie.imageId);
        ctx.stroke(); // flush any pending path
        if (cv) {
          ctx.save();
          const tl = cs[3]; // top-left world corner → image row 0 draws downward here
          const iw = view.toScreenLen(ie.widthMM),
            ih = view.toScreenLen(ie.heightMM);
          ctx.translate(tl.x, tl.y);
          ctx.rotate(-ie.angle);
          // Mirror within the WxH box so the drawn pixels match the flipped engrave.
          if (ie.flipX) {
            ctx.translate(iw, 0);
            ctx.scale(-1, 1);
          }
          if (ie.flipY) {
            ctx.translate(0, ih);
            ctx.scale(1, -1);
          }
          if (heightfieldMeta(ie.imageId) || iw > cv.width) {
            ctx.imageSmoothingEnabled = false;
          }
          // A picture covers the relief carved from it, so it gives way like the fills.
          ctx.globalAlpha *= 1 - (this.under?.amount ?? 0);
          ctx.drawImage(cv, 0, 0, iw, ih);
          if (this.under?.banana) {
            ctx.beginPath();
            ctx.rect(0, 0, iw, ih);
            ctx.clip();
            this.uncoverBanana();
          }
          ctx.restore();
        }
        // Outline the placement rect (dashed when the pixels aren't loaded).
        ctx.beginPath();
        ctx.moveTo(cs[0].x, cs[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(cs[i].x, cs[i].y);
        ctx.closePath();
        if (!cv) ctx.setLineDash([4, 4]);
        ctx.stroke();
        return;
      }
      default:
        // Every EntityType needs a branch. Not a runtime fallback — the compile
        // error is the guard, and it is the whole point: this switch ended with
        // an unconditional `ctx.stroke()` and no default, so an unhandled type
        // stroked an EMPTY path. No error, no warning, no pixels. `point` sat in
        // that hole and simply did not appear on the canvas.
        assertEveryEntityIsDrawn(e.type);
        return;
    }
    ctx.stroke();
  }

  private drawHandles(e: Entity, view: Viewport): void {
    if (e.type === "bezier") {
      this.drawBezierHandles(e as BezierEntity, view);
      return;
    }
    if (e.type === "polybezier") {
      this.drawPolyBezierHandles(e as PolyBezierEntity, view);
      return;
    }
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.entitySelected;
    for (const sp of e.snapPoints()) {
      if (sp.kind === "midpoint" || sp.kind === "quadrant") continue;
      const s = view.worldToScreen(sp.pos);
      ctx.fillRect(s.x - 2.5, s.y - 2.5, 5, 5);
    }
  }

  private drawBezierHandles(e: BezierEntity, view: Viewport): void {
    const ctx = this.ctx;
    const s0 = view.worldToScreen(e.p0),
      s1 = view.worldToScreen(e.p1);
    const s2 = view.worldToScreen(e.p2),
      s3 = view.worldToScreen(e.p3);

    // Control arms (dashed, half-opacity)
    ctx.save();
    ctx.strokeStyle = COLORS.entitySelected;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(s0.x, s0.y);
    ctx.lineTo(s1.x, s1.y);
    ctx.moveTo(s3.x, s3.y);
    ctx.lineTo(s2.x, s2.y);
    ctx.stroke();
    ctx.restore();

    // Endpoint squares (p0, p3)
    ctx.fillStyle = COLORS.entitySelected;
    for (const s of [s0, s3]) ctx.fillRect(s.x - 2.5, s.y - 2.5, 5, 5);

    // Control handle circles (p1, p2)
    ctx.strokeStyle = COLORS.entitySelected;
    ctx.lineWidth = 1.5;
    for (const s of [s1, s2]) {
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /**
   * A chain's knots and handles, in the single bezier's visual language: a
   * filled square on each on-curve knot, a dashed arm out to each handle, an
   * open circle on the handle itself.
   *
   * Drawn for every node, not only a "current" one. These are the grips
   * `SelectTool` hit-tests (`dofPoints` for the knots, `dragOnlyPoints` for the
   * handles) — an invisible grip is an uneditable curve.
   *
   * A handle sitting exactly on its knot is a corner with nothing pulled out;
   * its circle would just fatten the knot square, so it is skipped.
   */
  private drawPolyBezierHandles(e: PolyBezierEntity, view: Viewport): void {
    const ctx = this.ctx;
    const HANDLE_OUT_PX = 1.5; // below this the handle is tucked on the knot

    // A FITTED curve draws its knots and nothing else. Its handles are computed
    // and `dragOnlyPoints` offers none, so drawing them would put a row of
    // grips on screen that cannot be grabbed — the same lie as a grip that
    // exists and is not drawn, told the other way round. The points ARE the
    // curve here, and they are what there is to move.
    if (e.fit) {
      ctx.fillStyle = COLORS.entitySelected;
      for (const n of e.nodes) {
        const s = view.worldToScreen(n.pos);
        ctx.fillRect(s.x - 2.5, s.y - 2.5, 5, 5);
      }
      return;
    }

    ctx.save();
    ctx.strokeStyle = COLORS.entitySelected;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    for (const n of e.nodes) {
      const sp = view.worldToScreen(n.pos);
      for (const h of [n.inH, n.outH]) {
        const sh = view.worldToScreen(h);
        if (Math.hypot(sh.x - sp.x, sh.y - sp.y) < HANDLE_OUT_PX) continue;
        ctx.moveTo(sp.x, sp.y);
        ctx.lineTo(sh.x, sh.y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = COLORS.entitySelected;
    for (const n of e.nodes) {
      const s = view.worldToScreen(n.pos);
      ctx.fillRect(s.x - 2.5, s.y - 2.5, 5, 5);
    }

    ctx.strokeStyle = COLORS.entitySelected;
    ctx.lineWidth = 1.5;
    for (const n of e.nodes) {
      const sp = view.worldToScreen(n.pos);
      for (const h of [n.inH, n.outH]) {
        const sh = view.worldToScreen(h);
        if (Math.hypot(sh.x - sp.x, sh.y - sp.y) < HANDLE_OUT_PX) continue;
        ctx.beginPath();
        ctx.arc(sh.x, sh.y, 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  // --- dimensions ----------------------------------------------------------
  private drawDimensions(doc: CADDocument, view: Viewport, overlay?: Overlay): void {
    if (doc.dimensions.length === 0) return;
    const ctx = this.ctx;
    const geo: Geo = docGeo(doc);
    const unit = doc.displayUnit;

    for (const dim of doc.dimensions) {
      if (!annotationVisible(doc, geo, dim)) continue;

      const isSelected = dim.id === doc.selectedDimensionId;
      const isHovered = dim.id === overlay?.hoverDimension;
      const showExpr = isSelected || isHovered;

      const layout = dimensionLayout(dim, geo, unit, view.scale, showExpr);
      if (!layout) continue;

      ctx.strokeStyle = isSelected ? COLORS.entitySelected : COLORS.dimension;
      ctx.fillStyle = isSelected ? COLORS.entitySelected : COLORS.dimension;
      ctx.lineWidth = isSelected ? 1.5 : 1;
      ctx.beginPath();
      for (const [a, b] of layout.segments) {
        const sa = view.worldToScreen(a);
        const sb = view.worldToScreen(b);
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
      }
      ctx.stroke();

      if (layout.arc) {
        const { center, radius, startDir, endDir, ccw } = layout.arc;
        const sc = view.worldToScreen(center);
        const sr = view.toScreenLen(radius);
        ctx.beginPath();
        ctx.arc(
          sc.x,
          sc.y,
          sr,
          -Math.atan2(startDir.y, startDir.x),
          -Math.atan2(endDir.y, endDir.x),
          ccw,
        );
        ctx.stroke();
      }
      for (const ar of layout.arrows) this.drawArrowHead(ar.tip, ar.dir, view);
      this.drawDimText(view.worldToScreen(layout.textPos), layout.label, dim.driving, isSelected);
    }
  }

  private drawArrowHead(tipWorld: Vec2, dirWorld: Vec2, view: Viewport): void {
    const ctx = this.ctx;
    const a = view.worldToScreen(tipWorld);
    const b = view.worldToScreen({ x: tipWorld.x + dirWorld.x, y: tipWorld.y + dirWorld.y });
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
    const L = 9;
    const W = 3.2;
    const bx = a.x - dx * L;
    const by = a.y - dy * L;
    const px = -dy;
    const py = dx;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(bx + px * W, by + py * W);
    ctx.lineTo(bx - px * W, by - py * W);
    ctx.closePath();
    ctx.fill();
  }

  private drawDimText(pos: Vec2, label: string, driving: boolean, isSelected = false): void {
    const ctx = this.ctx;
    ctx.font = DIM_LABEL_FONT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const w = ctx.measureText(label).width;
    const padX = 4;
    const h = 15;
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(pos.x - w / 2 - padX, pos.y - h / 2, w + padX * 2, h);
    ctx.fillStyle = isSelected
      ? COLORS.entitySelected
      : driving
        ? COLORS.dimensionText
        : COLORS.dimensionTextRef;
    ctx.fillText(driving ? label : `(${label})`, pos.x, pos.y + 0.5);
  }

  // --- constraints ---------------------------------------------------------
  private drawConstraints(doc: CADDocument, view: Viewport, overlay: Overlay): void {
    if (doc.constraints.length === 0) return;
    const ctx = this.ctx;
    const geo: Geo = docGeo(doc);
    const stack = new Map<string, number>(); // spread multiple badges at one anchor

    for (const c of doc.constraints) {
      if (!annotationVisible(doc, geo, c)) continue;

      let shouldShow = c.id === doc.selectedConstraintId || overlay.hoverConstraint === c.id;
      if (!shouldShow) {
        for (const eid of constraintEntityIds(c)) {
          if (eid === overlay.hover) {
            shouldShow = true;
            break;
          }
          const cleanId = lineRefEntityId(eid);
          const e = geo(cleanId);
          if (e?.selected) {
            shouldShow = true;
            break;
          }
          if (
            (cleanId === ORIGIN_ENTITY_ID || cleanId === STOCK_ENTITY_ID) &&
            doc.selectedPoints.some(
              (p) => p.entityId === ORIGIN_ENTITY_ID || p.entityId === STOCK_ENTITY_ID,
            )
          ) {
            shouldShow = true;
            break;
          }
        }
      }
      if (!shouldShow) continue;

      const anchors = constraintAnchors(c, geo);
      for (const anchor of anchors) {
        const s = view.worldToScreen(anchor);
        const cellKey = `${Math.round(s.x / 16)},${Math.round(s.y / 16)}`;
        const n = stack.get(cellKey) ?? 0;
        stack.set(cellKey, n + 1);

        const bx = s.x + 10 + n * 16;
        const by = s.y - 10;

        const isSelected = c.id === doc.selectedConstraintId;
        this.drawConstraintBadge(bx, by, c.type, isSelected);

        // Draw tooltip if hovered
        if (overlay.hoverConstraint === c.id) {
          ctx.save();
          ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
          const label = c.type.charAt(0).toUpperCase() + c.type.slice(1);
          const tw = ctx.measureText(label).width;
          const th = 14;
          const px = bx;
          const py = by - 16;

          ctx.fillStyle = "rgba(0, 0, 0, 0.85)";
          roundRect(ctx, px - tw / 2 - 4, py - th / 2, tw + 8, th, 4);
          ctx.fill();

          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(label, px, py + 1);
          ctx.restore();
        }
      }
    }
  }

  /** One constraint's mark, centred on a screen position. */
  private drawConstraintBadge(x: number, y: number, type: ConstraintType, selected: boolean): void {
    const ctx = this.ctx;
    const r = 7;
    ctx.fillStyle = selected ? COLORS.entitySelected : COLORS.constraintBadgeBg;
    ctx.strokeStyle = selected ? COLORS.selectedPointRing : COLORS.constraintBadgeBorder;
    ctx.lineWidth = 1;
    roundRect(ctx, x - r, y - r, r * 2, r * 2, 3);
    ctx.fill();
    ctx.stroke();

    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = selected ? "#ffffff" : COLORS.constraintGlyph;
    ctx.fillText(CONSTRAINT_GLYPH[type], x, y + 0.5);
  }

  private drawSelectedSegments(doc: CADDocument, view: Viewport): void {
    if (doc.selectedSegments.length === 0) return;
    const ctx = this.ctx;
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    ctx.save();
    ctx.strokeStyle = COLORS.entitySelected;
    ctx.lineWidth = 2.5;
    for (const ref of doc.selectedSegments) {
      const ent = byId.get(ref.entityId);
      if (!(ent instanceof PolylineEntity || ent instanceof RectEntity)) continue;
      const layer = doc.layerFor(ent);
      if (!layer.visible || !ent.visible) continue;

      const count = ent instanceof RectEntity ? 4 : ent.segmentCount();
      if (ref.index < 0 || ref.index >= count) continue;

      let a: Vec2, b: Vec2;
      if (ent instanceof RectEntity) {
        const corners = ent.corners();
        a = corners[ref.index];
        b = corners[(ref.index + 1) % corners.length];
      } else {
        [a, b] = ent.segment(ref.index);
      }
      const sa = view.worldToScreen(a);
      const sb = view.worldToScreen(b);

      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSelectedPoints(doc: CADDocument, view: Viewport): void {
    if (doc.selectedPoints.length === 0) return;
    const ctx = this.ctx;
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    for (const ref of doc.selectedPoints) {
      const ent = byId.get(ref.entityId);
      if (!ent) continue;

      const layer = doc.layerFor(ent);
      if ((!layer.visible || !ent.visible) && ent.id !== ORIGIN_ENTITY_ID) continue;

      let pos: Vec2;
      try {
        pos = ent.getPoint(ref.key);
      } catch {
        continue;
      }
      const s = view.worldToScreen(pos);
      ctx.fillStyle = COLORS.selectedPoint;
      ctx.strokeStyle = COLORS.selectedPointRing;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(s.x - 4, s.y - 4, 8, 8);
      ctx.fill();
      ctx.stroke();
    }
  }

  // --- toolpath preview ----------------------------------------------------
  /**
   * The job's cutter paths, on the 2-D canvas.
   *
   * Selecting a toolpath used to shade the geometry it was ASSIGNED, which
   * says what you picked and nothing about where the tool goes: a profile
   * highlighted its contour identically whether it cut inside it, outside it,
   * or on the line, and lead-ins, ramps and tabs had no 2-D representation at
   * all. Vectric and LightBurn both draw the path in their 2-D view; RapidCAM put
   * the whole answer in the 3-D preview.
   *
   * Each path takes its operation's own colour — the same one its list swatch
   * and its highlighted geometry use, so the three are obviously one thing.
   * Every operation's path is drawn; the selected one is emphasised. See
   * `strokeBackplotLayer` for how, and `camBackplotManager.ts` for why all of
   * them.
   *
   * The segments come from `doc.toolpathBackplots`, parsed from the posted
   * programs — see the field's note for why they are not re-derived.
   *
   * Called TWICE per frame, and the split is the point: the unselected paths go
   * under the drawing and the selected one goes over it. Both on top read fine
   * on line geometry, and hid the part on anything filled — a relief's
   * finishing pass is 90k points of raster scan covering the whole model, so
   * `examples/relief-medallion.rcam` opened with its height map completely
   * buried under its own toolpath. Under the drawing, a dense path like that is
   * simply hidden until you select it, and on a document of outlines (every
   * other example) it still shows, because an outline covers almost nothing.
   * That also makes the z-order carry the same meaning as the weight: the
   * selected path is the answer, the rest are context.
   */
  private drawToolpathBackplot(doc: CADDocument, view: Viewport, wantFocused: boolean): void {
    const layers = doc.toolpathBackplots;
    if (layers.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    const focusId = doc.toolpathBackplotFocusId;
    if (wantFocused) {
      for (const layer of layers) {
        if (layer.opId === focusId) this.strokeBackplotLayer(layer, view, true);
      }
    } else {
      for (const layer of layers) {
        if (layer.opId === focusId) continue;
        // An inlay's plug only makes sense beside its pocket, so it appears
        // while the op is selected, never as unfocused clutter.
        if (layer.variant === "male") continue;
        // Relief rasters are re-drawn faintly OVER the drawing in
        // `drawReliefOverlays`; under the image they would be invisible.
        if (layer.relief) continue;
        this.strokeBackplotLayer(layer, view, false);
      }
    }
    ctx.restore();
  }

  /**
   * One operation's path.
   *
   * The difference between focused and not has to survive a busy drawing, so it
   * is carried four ways at once rather than by opacity alone: weight, opacity,
   * the casing, and whether the rapids are drawn at all. Rapids are where the
   * tool is NOT cutting — useful when you are studying one operation, pure
   * noise multiplied across five — so only the focused path has them.
   */
  private strokeBackplotLayer(
    layer: BackplotLayer,
    view: Viewport,
    focused: boolean,
    unfocusedAlpha = 0.28,
  ): void {
    const ctx = this.ctx;
    // A dashed layer is a path in a different frame from the drawing's: the
    // inlay plug (the mirrored, complemented board) or a bottom-face op (side B,
    // mirrored at export). Dashes say "not cut where the drawing is drawn".
    const dashedLayer = layer.variant === "male" || layer.face === "bottom";

    // Its lines go straight onto the screen, turned here: as wide as in the top view,
    // and ten times as quick as having the canvas put each through the turn. `flat`: one
    // that has a real width, and lies on the drawing.
    const stroke = (rapid: boolean, flat = false) => {
      const [a, b, c, d, e, f] = view.turned && !flat ? view.planeTransform() : [1, 0, 0, 1, 0, 0];
      const { scale, tx, ty } = view;
      const [xx, xy, x0] = [a * scale, -c * scale, a * tx + c * ty + e];
      const [yx, yy, y0] = [b * scale, -d * scale, b * tx + d * ty + f];
      ctx.save();
      if (!flat) ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.beginPath();
      let drew = false;
      for (const seg of layer.segments) {
        if (seg.rapid !== rapid || seg.pts.length < 2) continue;
        // The projection is inlined rather than going through
        // `view.worldToScreen`, which allocates a Vec2 per call. This loop runs
        // over every point of every operation on every frame, and a measured
        // pocket is 180k points on its own — 180k short-lived objects per frame
        // is GC pressure during a pan, for arithmetic that is four multiplies.
        let lx = seg.pts[0].x * xx + seg.pts[0].y * xy + x0;
        let ly = seg.pts[0].x * yx + seg.pts[0].y * yy + y0;
        ctx.moveTo(lx, ly);
        const last = seg.pts.length - 1;
        for (let i = 1; i <= last; i++) {
          const p = seg.pts[i];
          const sx = p.x * xx + p.y * xy + x0;
          const sy = p.x * yx + p.y * yy + y0;
          // Drop points that land on the pixel we are already at. A backplot is
          // tessellated for the MACHINE — 0.4mm arc chords — so zoomed out to
          // see the whole job most of those points are the same pixel, and
          // issuing them costs a path segment each for no visible difference.
          // The segment's own endpoint is always emitted, so a path still ends
          // exactly where the program does.
          const dx = sx - lx;
          const dy = sy - ly;
          if (i !== last && dx * dx + dy * dy < BACKPLOT_MIN_STEP_SQ) continue;
          ctx.lineTo(sx, sy);
          lx = sx;
          ly = sy;
        }
        drew = true;
      }
      if (drew) ctx.stroke();
      ctx.restore();
    };

    if (focused) {
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = layer.color;
      ctx.globalAlpha = 0.35;
      stroke(true);
    }

    // The focused toolpath's swept width: a translucent ribbon the diameter of
    // the tool, so a missed corner or a slot narrower than the bit is visible.
    // Drawn under the casing + centreline. A V-bit or ball-nose's width varies
    // with depth, so this is the bit's maximum diameter (documented).
    if (focused && this.showToolpathSwath && layer.diameter && layer.diameter > 0) {
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.16;
      ctx.lineWidth = layer.diameter * view.scale;
      ctx.strokeStyle = layer.color;
      stroke(false, true);
    }

    // Cut moves, over a casing in the canvas background colour.
    //
    // The casing is not decoration. The geometry an operation is assigned is
    // ALREADY drawn in this same colour (`toolpathHighlightColor`), so without
    // it a profile shows two orange outlines a tool-radius apart and nothing
    // says which is the part and which is the cut. The dark outline makes the
    // path read as a layer lying on top of the drawing — the same trick
    // `STATE_ICONS.eyeOff` uses for its slash, and for the same reason: a mark
    // has to be separable from what it is drawn over. Only the focused path
    // gets one: a casing under every path turns a five-operation job into a
    // dark mat with the drawing underneath it.
    ctx.setLineDash(dashedLayer ? [4, 4] : []);
    if (focused) {
      ctx.globalAlpha = 1;
      ctx.lineWidth = 5;
      ctx.strokeStyle = COLORS.background;
      stroke(false);
    }
    // Measured, not guessed. At 0.4/1.0px against 1.0/1.8px the two states were
    // all but indistinguishable side by side on the mounting-plate example —
    // the palette is bright and the canvas is dark, so opacity buys much less
    // separation than the numbers suggest. Widened and dropped until the
    // difference reads at a glance without the faint paths disappearing.
    ctx.globalAlpha = focused ? 1 : unfocusedAlpha;
    ctx.lineWidth = focused ? 2.4 : 1;
    ctx.strokeStyle = layer.color;
    stroke(false);
    if (focused) this.drawCutDirectionChevrons(layer, view);
  }

  // --- drill markers -------------------------------------------------------
  /**
   * Cut-direction chevrons on the focused path, plus a dot at the entry point.
   *
   * A profile's climb vs conventional winding, and an open curve's start/end,
   * are invisible on a bare centreline. Because the segments come from the
   * POSTED program, the arrows show the TRUE travel direction — the winding the
   * `cutDirection` setting produced, plus the lead-in and ramp — rather than a
   * re-derived guess. Focused-only, like the rapids, so a five-op job doesn't
   * sprout arrows; drill and relief layers are skipped (a plunge or scan row has
   * no meaningful direction to read).
   */
  private drawCutDirectionChevrons(layer: BackplotLayer, view: Viewport): void {
    if (layer.relief || layer.drill) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = layer.color;
    ctx.fillStyle = layer.color;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([]);

    let start: { x: number; y: number } | null = null;
    let acc = 0;
    let count = 0;
    ctx.beginPath();
    let drewChevrons = false;

    for (const seg of layer.segments) {
      if (seg.rapid || seg.pts.length < 2) continue;
      if (count >= CHEVRON_MAX) break;

      let lx = seg.pts[0].x * view.scale + view.tx;
      let ly = -seg.pts[0].y * view.scale + view.ty;
      if (start === null) start = { x: lx, y: ly };

      const last = seg.pts.length - 1;
      for (let i = 1; i <= last; i++) {
        const sx = seg.pts[i].x * view.scale + view.tx;
        const sy = -seg.pts[i].y * view.scale + view.ty;
        const dx = sx - lx;
        const dy = sy - ly;
        // Skip sub-pixel steps (the same bound the centreline stroke uses): a
        // chevron only needs placing where the path actually moves on screen,
        // and skipping keeps a focused 180k-point pocket from walking every
        // chord with a hypot when the whole job is zoomed out to a few pixels.
        if (i !== last && dx * dx + dy * dy < BACKPLOT_MIN_STEP_SQ) continue;

        const d = Math.hypot(dx, dy);
        if (d < 1e-6) {
          lx = sx;
          ly = sy;
          continue;
        }
        const ux = dx / d;
        const uy = dy / d;
        // Space chevrons at CHEVRON_SPACING_PX, carrying `acc` across segments
        // and interpolating within a long one — a straight edge is a single
        // two-point segment, so a "one arrow per point" rule would put a lone
        // arrow at its far end and none along it.
        let t = 0;
        while (count < CHEVRON_MAX) {
          const need = CHEVRON_SPACING_PX - acc;
          if (need > d - t) {
            acc += d - t;
            break;
          }
          t += need;
          const px = lx + ux * t;
          const py = ly + uy * t;
          const cxp = -uy * CHEVRON_SIZE_PX;
          const cyp = ux * CHEVRON_SIZE_PX;
          const cxm = px - ux * CHEVRON_SIZE_PX;
          const cym = py - uy * CHEVRON_SIZE_PX;
          ctx.moveTo(px, py);
          ctx.lineTo(cxm + cxp, cym + cyp);
          ctx.moveTo(px, py);
          ctx.lineTo(cxm - cxp, cym - cyp);
          drewChevrons = true;
          count++;
          acc = 0;
        }
        lx = sx;
        ly = sy;
        if (count >= CHEVRON_MAX) break;
      }
    }
    if (drewChevrons) ctx.stroke();

    if (start) {
      ctx.beginPath();
      ctx.arc(start.x, start.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // --- drill markers -------------------------------------------------------
  /**
   * Drill-hole markers, drawn for every drill operation whether selected or not.
   *
   * A drill's cutting moves are pure Z plunges — zero XY extent — so its path
   * has nothing to stroke. Other CAM packages substitute a marker here, and so
   * does this: a ring the size of the bit (floored to a few pixels so a small
   * bit stays visible zoomed out) and a filled centre dot, in the operation's
   * colour. The ring is drawn even when it matches the hole circle — the normal
   * case, which just tints the hole the operation's colour — because when it
   * does NOT match it is the visible "wrong bit" signal.
   *
   * Drawn over the geometry, unlike the unfocused paths (which sit under it): a
   * few dozen tiny rings cannot bury the part the way a 90k-point raster can.
   * Rapids stay focus-only — see `strokeBackplotLayer` — so the hole ORDER still
   * requires selecting the op.
   */
  private drawDrillMarkers(doc: CADDocument, view: Viewport, wantFocused: boolean): void {
    const ctx = this.ctx;
    const focusId = doc.toolpathBackplotFocusId;
    for (const layer of doc.toolpathBackplots) {
      if (!layer.drill || !layer.diameter || layer.diameter <= 0) continue;
      const focused = layer.opId === focusId;
      if (focused !== wantFocused) continue;
      ctx.save();
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.setLineDash([]);
      ctx.strokeStyle = layer.color;
      ctx.fillStyle = layer.color;
      ctx.globalAlpha = focused ? 1 : DRILL_MARKER_ALPHA_UNFOCUSED;
      const ringR = Math.max((layer.diameter / 2) * view.scale, DRILL_RING_MIN_PX);
      ctx.lineWidth = focused ? 2 : 1.4;

      for (const seg of layer.segments) {
        if (!seg.plunge) continue;
        const p = seg.pts[0];
        const sx = p.x * view.scale + view.tx;
        const sy = -p.y * view.scale + view.ty;
        ctx.beginPath();
        ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, DRILL_DOT_PX, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // --- relief overlays -----------------------------------------------------
  /**
   * Unselected relief paths, drawn faintly OVER the drawing.
   *
   * A relief is a dense raster — a finish pass is tens of thousands of scan
   * rows over the whole model. Drawn over the image at full weight it would
   * bury the thing it carves, so the unselected path normally sits UNDER the
   * drawing. But under a relief's own image that is indistinguishable from not
   * being there at all. This pass re-draws it over, at a fraction of the
   * ordinary path's opacity, so it reads as a wash — the relief's extent and
   * scan direction — instead of vanishing. The selected relief still comes
   * forward at full weight via the focused pass.
   */
  private drawReliefOverlays(doc: CADDocument, view: Viewport): void {
    const ctx = this.ctx;
    const focusId = doc.toolpathBackplotFocusId;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const layer of doc.toolpathBackplots) {
      if (!layer.relief || layer.opId === focusId) continue;
      this.strokeBackplotLayer(layer, view, false, RELIEF_UNFOCUSED_ALPHA);
    }
    ctx.restore();
  }

  // --- overlays ------------------------------------------------------------
  private drawPreviews(view: Viewport, previews: PreviewShape[]): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = COLORS.preview;
    ctx.lineWidth = 1.5;
    for (const p of previews) {
      ctx.beginPath();
      const tone = p.kind === "line" || p.kind === "polyline" ? p.tone : undefined;
      if (tone) {
        ctx.save();
        ctx.setLineDash([]);
        const colour =
          tone === "faded" ? "rgba(205,210,218,0.28)" : tone === "hot" ? COLORS.entityConflict : COLORS.entitySelected;
        ctx.strokeStyle = colour;
        ctx.fillStyle = colour;
        ctx.lineWidth = tone === "faded" ? 1 : 2.5;
      }
      switch (p.kind) {
        case "line":
          this.moveTo(p.a, view);
          this.lineTo(p.b, view);
          ctx.stroke();
          break;
        case "circle": {
          const s = view.worldToScreen(p.center);
          ctx.arc(s.x, s.y, view.toScreenLen(p.radius), 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
        case "arc": {
          const sc = view.worldToScreen(p.center);
          const sr = view.toScreenLen(p.radius);
          ctx.arc(sc.x, sc.y, sr, -p.startAngle, -p.endAngle, true);
          ctx.stroke();
          break;
        }
        case "bezier": {
          const s0 = view.worldToScreen(p.p0),
            s1 = view.worldToScreen(p.p1);
          const s2 = view.worldToScreen(p.p2),
            s3 = view.worldToScreen(p.p3);
          ctx.moveTo(s0.x, s0.y);
          ctx.bezierCurveTo(s1.x, s1.y, s2.x, s2.y, s3.x, s3.y);
          ctx.stroke();
          break;
        }
        case "rect": {
          const a = view.worldToScreen(p.p0);
          const b = view.worldToScreen(p.p1);
          ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
          break;
        }
        case "polyline":
          if (p.points.length > 0) {
            this.moveTo(p.points[0], view);
            for (let i = 1; i < p.points.length; i++) this.lineTo(p.points[i], view);
            if (p.closed) ctx.closePath();
            if (p.fill) ctx.fill();
            ctx.stroke();
          }
          break;
        case "point": {
          ctx.setLineDash([]);
          const s = view.worldToScreen(p.pos);
          ctx.fillStyle = COLORS.previewPoint;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.setLineDash([5, 4]);
          break;
        }
        case "text": {
          this.drawPreviewText(view, p);
          break;
        }
        case "constraint": {
          const s = view.worldToScreen(p.pos);
          ctx.save();
          ctx.setLineDash([]);
          this.drawConstraintBadge(s.x + 10, s.y - 10, p.constraint, false);
          ctx.restore();
          break;
        }
      }
      if (tone) ctx.restore();
    }
    ctx.restore();
  }

  /** A tool's live value on a solid plate, kept inside the canvas. */
  private drawPreviewText(view: Viewport, p: Extract<PreviewShape, { kind: "text" }>): void {
    const ctx = this.ctx;
    const font = (weight: number, px: number) => `${weight} ${px}px ui-sans-serif, system-ui, sans-serif`;
    const body = PREVIEW_TEXT_PX + 5;
    const rows = p.detail
      ? [
          { text: p.text, font: font(700, PREVIEW_HEADLINE_PX), h: PREVIEW_HEADLINE_PX + 6 },
          { text: p.detail, font: font(500, PREVIEW_TEXT_PX), h: body },
        ]
      : [{ text: p.text, font: font(600, PREVIEW_TEXT_PX), h: body }];
    const padX = 8;
    const padY = 3;

    ctx.save();
    ctx.setLineDash([]);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let w = 0;
    for (const r of rows) {
      ctx.font = r.font;
      w = Math.max(w, ctx.measureText(r.text).width + padX * 2);
    }
    const h = rows.reduce((sum, r) => sum + r.h, padY * 2);

    // One row is centred on the anchor. A second one grows the plate upward, so
    // it never comes down over the line being measured.
    const s = view.worldToScreen(p.pos);
    const bottom = s.y + (p.dy ?? -10) + body / 2 + padY;
    // Out of room on the right, it changes sides: pushed back it would cover the
    // line or the cursor it belongs to.
    const gap = (p.dx ?? 14) - padX;
    const fitsRight = s.x + gap + w <= view.width - PREVIEW_TEXT_EDGE_PX;
    // These are places on the drawing's plane. Once that is turned its edges are not the
    // canvas's, and a label moved to them would leave its line.
    const flat = !view.turned;
    const x = flat ? keepInside(fitsRight ? s.x + gap : s.x - gap - w, w, view.width) : s.x + gap;
    const y = flat ? keepInside(bottom - h, h, view.height) : bottom - h;

    ctx.fillStyle = COLORS.previewTextBg;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = COLORS.preview;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = COLORS.previewText;
    let top = y + padY;
    for (const r of rows) {
      ctx.font = r.font;
      ctx.fillText(r.text, x + padX, top + r.h / 2 + 0.5);
      top += r.h;
    }
    ctx.restore();
  }

  /** Stitch: tile-grid outlines and registration-feature markers over the design. */
  private drawStitchPreview(view: Viewport, preview: StitchPreview): void {
    const ctx = this.ctx;
    ctx.save();
    // Tile boundaries.
    ctx.strokeStyle = "#2f9e8f";
    ctx.fillStyle = "rgba(47,158,143,0.06)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 5]);
    for (const t of preview.tiles) {
      const a = view.worldToScreen(t.min);
      const b = view.worldToScreen(t.max);
      const x = Math.min(a.x, b.x),
        y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x),
        h = Math.abs(b.y - a.y);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    }
    // Registration features.
    ctx.setLineDash([]);
    ctx.strokeStyle = "#2f9e8f";
    ctx.fillStyle = "#2f9e8f";
    ctx.lineWidth = 1.5;
    for (const f of preview.features) {
      const s = view.worldToScreen(f);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(s.x, s.y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Flip (double-sided): the mirror axis and registration pin-hole markers. */
  private drawFlipPreview(view: Viewport, preview: FlipPreview): void {
    const ctx = this.ctx;
    ctx.save();
    // The flip/mirror axis — a dash-dot centreline.
    const a = view.worldToScreen(preview.axis.a);
    const b = view.worldToScreen(preview.axis.b);
    ctx.strokeStyle = "#e0a85a";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([10, 4, 2, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    // Registration pin holes — a ring with a cross-hair centre.
    ctx.setLineDash([]);
    ctx.strokeStyle = "#e0a85a";
    ctx.fillStyle = "#e0a85a";
    ctx.lineWidth = 1.5;
    for (const p of preview.pins) {
      const s = view.worldToScreen(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s.x - 8, s.y);
      ctx.lineTo(s.x + 8, s.y);
      ctx.moveTo(s.x, s.y - 8);
      ctx.lineTo(s.x, s.y + 8);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Babel diagnose mode: fixed-size markers over located import problems. */
  private drawDiagnostics(view: Viewport, markers: DiagnosticMarker[]): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 2;
    const R = 8;
    for (const m of markers) {
      const s = view.worldToScreen(m.pos);
      // Amber = weldable gap / open contour; red = removable duplicate / empty.
      const warn = m.kind === "gap" || m.kind === "open-contour";
      const color = warn ? "#f5a623" : "#e5484d";
      ctx.strokeStyle = color;
      ctx.fillStyle = warn ? "rgba(245,166,35,0.18)" : "rgba(229,72,77,0.18)";
      ctx.setLineDash(m.kind === "open-contour" ? [4, 3] : []);
      ctx.beginPath();
      ctx.arc(s.x, s.y, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      if (m.kind === "duplicate" || m.kind === "degenerate") {
        // A little ✕ to read as "remove".
        const d = R * 0.5;
        ctx.beginPath();
        ctx.moveTo(s.x - d, s.y - d);
        ctx.lineTo(s.x + d, s.y + d);
        ctx.moveTo(s.x + d, s.y - d);
        ctx.lineTo(s.x - d, s.y + d);
        ctx.stroke();
      } else {
        // A center dot marks the point the gap closes onto.
        ctx.beginPath();
        ctx.arc(s.x, s.y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawSnap(view: Viewport, overlay: Overlay): void {
    if (!overlay.snap) return;
    const ctx = this.ctx;
    const s = view.worldToScreen(overlay.snap.pos);
    ctx.save();
    ctx.strokeStyle = COLORS.snapMarker;
    ctx.fillStyle = "rgba(47, 158, 143, 0.25)";
    ctx.lineWidth = 2.5;
    const r = 9;
    // AutoCAD's object-snap markers — see SNAP_GLYPHS, which owns the mapping so
    // the convention is stated once and testable without a canvas.
    switch (SNAP_GLYPHS[overlay.snap.kind]) {
      case "circle": // centre
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s.x - 4, s.y);
        ctx.lineTo(s.x + 4, s.y);
        ctx.moveTo(s.x, s.y - 4);
        ctx.lineTo(s.x, s.y + 4);
        ctx.stroke();
        break;
      case "triangle": // midpoint
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x + r + 1, s.y + r);
        ctx.lineTo(s.x - r - 1, s.y + r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      case "cross": // intersection
        ctx.beginPath();
        ctx.moveTo(s.x - r, s.y - r);
        ctx.lineTo(s.x + r, s.y + r);
        ctx.moveTo(s.x + r, s.y - r);
        ctx.lineTo(s.x - r, s.y + r);
        ctx.stroke();
        break;
      case "diamond": // quadrant
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x + r, s.y);
        ctx.lineTo(s.x, s.y + r);
        ctx.lineTo(s.x - r, s.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      case "hourglass": {
        // nearest / a point along a line: two triangles meeting at the point.
        const w = r - 1;
        ctx.beginPath();
        ctx.moveTo(s.x - w, s.y - r);
        ctx.lineTo(s.x + w, s.y - r);
        ctx.lineTo(s.x - w, s.y + r);
        ctx.lineTo(s.x + w, s.y + r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      }
      default: // endpoint / vertex → square
        ctx.beginPath();
        ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
        ctx.fill();
        ctx.stroke();
        break;
    }
    ctx.restore();
  }

  private drawSelectionRect(view: Viewport, overlay: Overlay): void {
    if (!overlay.selectionRect) return;
    const { a: wa, b: wb, crossing } = overlay.selectionRect;
    const ctx = this.ctx;
    const a = view.worldToScreen(wa);
    const b = view.worldToScreen(wb);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.save();
    if (crossing) {
      // Right-to-left: crossing select — green dashed border
      ctx.fillStyle = "rgba(74,255,140,0.08)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "#3ddc6e";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
    } else {
      // Left-to-right: window select — blue solid border
      ctx.fillStyle = COLORS.selectionRect;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = COLORS.selectionRectBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
    }
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.restore();
  }

  private drawTransformBox(view: Viewport, overlay: Overlay): void {
    if (!overlay.transformBox) return;
    const ctx = this.ctx;
    const { bounds, handles } = overlay.transformBox;

    const min = view.worldToScreen(bounds.min);
    const max = view.worldToScreen(bounds.max);

    // In world coords, Y is up. In screen coords, Y is down.
    // So min is bottom-left (max Y in screen), max is top-right (min Y in screen).
    const x = min.x;
    const y = max.y;
    const w = max.x - min.x;
    const h = min.y - max.y;

    ctx.save();
    ctx.strokeStyle = COLORS.selectionRectBorder;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 5]);
    if (!overlay.transformBox.hideBox) {
      if (overlay.transformBox.polygon) {
        ctx.beginPath();
        for (let i = 0; i < overlay.transformBox.polygon.length; i++) {
          const p = view.worldToScreen(overlay.transformBox.polygon[i]);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.strokeRect(x, y, w, h);
      }
    }

    // Draw rotation stem line for whichever handle has stem:true
    const rotHandle = handles.find((h) => h.stem);
    if (rotHandle) {
      const topCenterX = x + w / 2;
      const topCenterY = y;
      const rotS = view.worldToScreen(rotHandle.pos);
      ctx.beginPath();
      ctx.moveTo(topCenterX, topCenterY);
      ctx.lineTo(rotS.x, rotS.y);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    const hw = 4;

    // Hoist centroid — used by scale-arrow handles to determine outward direction
    const poly = overlay.transformBox.polygon;
    let arrowCx: number, arrowCy: number;
    if (poly && poly.length > 0) {
      arrowCx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
      arrowCy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
    } else {
      arrowCx = (bounds.min.x + bounds.max.x) / 2;
      arrowCy = (bounds.min.y + bounds.max.y) / 2;
    }
    const arrowCenterS = view.worldToScreen({ x: arrowCx, y: arrowCy });

    for (const hnd of handles) {
      const s = view.worldToScreen(hnd.pos);
      if (hnd.type === "scale") {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = COLORS.selectionRectBorder;
        ctx.lineWidth = 1.5;
        ctx.fillRect(s.x - hw, s.y - hw, hw * 2, hw * 2);
        ctx.strokeRect(s.x - hw, s.y - hw, hw * 2, hw * 2);
      } else if (hnd.type === "rotate") {
        const r = 8;
        ctx.fillStyle = "#3b82f6"; // Blue
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;

        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke(); // White border

        // White rotate arrow inside
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3.5, -Math.PI / 2, Math.PI, false);
        // Arrow head at left side (pointing up)
        ctx.moveTo(s.x - 3.5 - 2, s.y + 1.5);
        ctx.lineTo(s.x - 3.5, s.y - 0.5);
        ctx.lineTo(s.x - 3.5 + 2, s.y + 1.5);
        ctx.stroke();
      } else if (hnd.type === "scale-arrow") {
        const r = 8;
        ctx.fillStyle = "#f59e0b"; // Amber/Orange
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;

        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke(); // White border

        const centerS = arrowCenterS;

        let dx = s.x - centerS.x;
        let dy = s.y - centerS.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-4) {
          dx /= len;
          dy /= len;
        } else {
          dx = 0;
          dy = -1; // Fallback to pointing up
        }

        // White double-arrow inside
        ctx.beginPath();

        const L = 3.5; // Half-length of the arrow line
        const P1 = { x: s.x + dx * L, y: s.y + dy * L }; // Outward tip
        const P2 = { x: s.x - dx * L, y: s.y - dy * L }; // Inward tip

        // Main diagonal line
        ctx.moveTo(P2.x, P2.y);
        ctx.lineTo(P1.x, P1.y);

        // Outward arrowhead (tip is P1, vector is dir)
        ctx.moveTo(P1.x - 3 * dx - 3 * dy, P1.y - 3 * dy + 3 * dx);
        ctx.lineTo(P1.x, P1.y);
        ctx.lineTo(P1.x - 3 * dx + 3 * dy, P1.y - 3 * dy - 3 * dx);

        // Inward arrowhead (tip is P2, vector is -dir)
        ctx.moveTo(P2.x + 3 * dx + 3 * dy, P2.y + 3 * dy - 3 * dx);
        ctx.lineTo(P2.x, P2.y);
        ctx.lineTo(P2.x + 3 * dx - 3 * dy, P2.y + 3 * dy + 3 * dx);

        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawAlignmentGuides(view: Viewport, guides: AlignmentGuide[]): void {
    if (!guides.length) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = COLORS.alignmentGuide;
    ctx.fillStyle = COLORS.alignmentGuide;
    ctx.lineWidth = 1.25;

    for (const guide of guides) {
      if (guide.axis === "x") {
        const sx = Math.round(view.worldToScreen({ x: guide.coord, y: 0 }).x) + 0.5;
        const sFrom = view.worldToScreen({ x: guide.coord, y: guide.from }).y;
        const sTo = view.worldToScreen({ x: guide.coord, y: guide.to }).y;
        const syMin = Math.min(sFrom, sTo) - 14;
        const syMax = Math.max(sFrom, sTo) + 14;

        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, syMin);
        ctx.lineTo(sx, syMax);
        ctx.stroke();

        ctx.setLineDash([]);
        if (guide.refPos) {
          for (const ref of guide.refPos) {
            const sRef = view.worldToScreen(ref);
            const ry = Math.round(sRef.y) + 0.5;
            // Cross tick mark
            ctx.beginPath();
            ctx.moveTo(sx - 4, ry);
            ctx.lineTo(sx + 4, ry);
            ctx.stroke();

            // Dot indicator
            ctx.beginPath();
            ctx.arc(sx, ry, 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        const sy = Math.round(view.worldToScreen({ x: 0, y: guide.coord }).y) + 0.5;
        const sFrom = view.worldToScreen({ x: guide.from, y: guide.coord }).x;
        const sTo = view.worldToScreen({ x: guide.to, y: guide.coord }).x;
        const sxMin = Math.min(sFrom, sTo) - 14;
        const sxMax = Math.max(sFrom, sTo) + 14;

        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(sxMin, sy);
        ctx.lineTo(sxMax, sy);
        ctx.stroke();

        ctx.setLineDash([]);
        if (guide.refPos) {
          for (const ref of guide.refPos) {
            const sRef = view.worldToScreen(ref);
            const rx = Math.round(sRef.x) + 0.5;
            // Cross tick mark
            ctx.beginPath();
            ctx.moveTo(rx, sy - 4);
            ctx.lineTo(rx, sy + 4);
            ctx.stroke();

            // Dot indicator
            ctx.beginPath();
            ctx.arc(rx, sy, 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    ctx.restore();
  }

  // --- path helpers --------------------------------------------------------
  private moveTo(p: Vec2, view: Viewport): void {
    const s = view.worldToScreen(p);
    this.ctx.moveTo(s.x, s.y);
  }
  private lineTo(p: Vec2, view: Viewport): void {
    const s = view.worldToScreen(p);
    this.ctx.lineTo(s.x, s.y);
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
