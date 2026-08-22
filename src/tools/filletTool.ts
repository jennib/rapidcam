/**
 * Fillet tool: click or drag a corner to round it.
 *
 * Drag away from the corner for a live preview — release to commit.
 * Click without dragging to type an exact radius instead.
 * Works on line-line corners, rectangle corners and polyline / polygon vertices.
 *
 * A rectangle or a polyline keeps its corner as an editable RADIUS on the
 * entity — nothing is cut, replaced or spliced, so the corner can be adjusted
 * or removed afterwards and every constraint on the shape survives untouched.
 * Only a pair of loose lines gets surgery: there an ArcEntity is inserted and
 * the two lines are trimmed back to it, because there is no shape to carry a
 * corner value.
 */

import { type Vec2, dist } from "../core/vec2";
import { ArcEntity } from "../model/entities";
import type { CADDocument } from "../model/document";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";
import { parseLength, formatLengthWithUnit } from "../core/units";
import type { Unit } from "../core/units";
import type { PreviewShape } from "../view/overlay";
import { TAU } from "../core/geom";
import { ICONS } from "./icons";
import {
  CORNER_EPS,
  DRAG_THRESHOLD_PX,
  type Corner,
  type CornerDirs,
  cornerAngle,
  closeCorner,
  cornerLegsMeet,
  cornerValueFits,
  dropCornerJoin,
  findCorner,
  getCornerDirs,
  joinCornerEnds,
  refreshCorner,
  reportRetype,
  setRectCorner,
  shapeCorners,
  setPolyCorner,
  trimCornerLegs,
} from "./corner";

interface FilletGeo {
  T1: Vec2;
  T2: Vec2;
  C: Vec2;
  a1: number;
  a2: number;
}

type Phase = "idle" | "dragging";

// ---------------------------------------------------------------------------
// Geometry — the arc tangent to both legs. Corner picking and the surgery
// around this live in ./corner.ts, shared with the chamfer tool.
// ---------------------------------------------------------------------------

function computeGeo(dirs: CornerDirs, r: number): FilletGeo | null {
  const { P, d1, len1, d2, len2 } = dirs;
  const angle = cornerAngle(dirs);
  if (angle === null) return null;
  const tangentLen = r / Math.tan(angle / 2);
  if (r <= 0 || tangentLen >= len1 - CORNER_EPS || tangentLen >= len2 - CORNER_EPS) return null;

  const T1: Vec2 = { x: P.x + tangentLen * d1.x, y: P.y + tangentLen * d1.y };
  const T2: Vec2 = { x: P.x + tangentLen * d2.x, y: P.y + tangentLen * d2.y };

  const bx = d1.x + d2.x,
    by = d1.y + d2.y;
  const bl = Math.sqrt(bx * bx + by * by);
  if (bl < 1e-9) return null;
  const arcDist = r / Math.sin(angle / 2);
  const C: Vec2 = { x: P.x + (bx / bl) * arcDist, y: P.y + (by / bl) * arcDist };

  return {
    T1,
    T2,
    C,
    a1: Math.atan2(T1.y - C.y, T1.x - C.x),
    a2: Math.atan2(T2.y - C.y, T2.x - C.x),
  };
}

/** Short arc from T1 (angle a1) to T2 (angle a2), expressed as a CCW arc (startAngle < endAngle). */
function shortArcAngles(a1: number, a2: number): { startAngle: number; endAngle: number } {
  let span = (((a2 - a1) % TAU) + TAU) % TAU;
  if (span > Math.PI) span -= TAU; // take the short way; span may now be negative (CW)
  return span >= 0
    ? { startAngle: a1, endAngle: a1 + span }
    : { startAngle: a1 + span, endAngle: a1 };
}

function buildPreviews(corner: Corner, radius: number, unit: Unit): PreviewShape[] {
  const base: PreviewShape = { kind: "point", pos: corner.pos };
  if (radius <= 0) return [base];
  // A rectangle's neighbouring corner can veto a radius its own legs allow;
  // drawing the arc anyway would promise a corner that will not be created.
  if (!cornerValueFits(corner, radius)) return [base];
  const dirs = getCornerDirs(corner);
  if (!dirs) return [base];
  const geo = computeGeo(dirs, radius);
  if (!geo) return [base];
  const { startAngle, endAngle } = shortArcAngles(geo.a1, geo.a2);
  return [
    base,
    { kind: "arc", center: geo.C, radius, startAngle, endAngle },
    { kind: "text", pos: corner.pos, text: formatLengthWithUnit(radius, unit), dx: 12, dy: -12 },
  ];
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/**
 * Round one corner. Returns false when the corner cannot take this radius, so
 * the caller can say so — a whole-shape fillet skipping a corner in silence
 * reads as the tool half-working.
 */
function applyFillet(corner: Corner, radius: number, doc: CADDocument): boolean {
  // Rectangles and polylines both keep their corners as a property: no geometry
  // is cut, nothing is replaced or spliced, and the radius stays editable in
  // Properties afterwards. Only a pair of loose lines still gets an arc entity,
  // because there is no shape there to hang a corner on.
  if (corner.kind === "rect") return setRectCorner(corner, radius, "round");
  if (corner.kind === "poly") return setPolyCorner(corner, radius, "round");

  // Radius 0: no arc to be tangent to, so the corner point is both tangent
  // points. AutoCAD's way of joining two lines that do not quite meet.
  if (radius === 0) {
    closeCorner(doc, corner);
    return true;
  }

  const dirs = getCornerDirs(corner);
  if (!dirs) return false;
  const geo = computeGeo(dirs, radius);
  if (!geo) return false;

  // Determine arc winding (CCW from startAngle to endAngle)
  const crossVal =
    (geo.T1.x - geo.C.x) * (geo.T2.y - geo.C.y) - (geo.T1.y - geo.C.y) * (geo.T2.x - geo.C.x);
  const startAngle = crossVal >= 0 ? geo.a1 : geo.a2;
  const endAngle = crossVal >= 0 ? geo.a2 : geo.a1;
  const arcStartKey: "start" | "end" = crossVal >= 0 ? "start" : "end";
  const arcEndKey: "start" | "end" = crossVal >= 0 ? "end" : "start";

  trimCornerLegs(corner, geo.T1, geo.T2);
  dropCornerJoin(doc, corner);

  const arc = new ArcEntity(geo.C, radius, startAngle, endAngle);
  doc.add(arc);
  joinCornerEnds(doc, corner, arc.id, arcStartKey, arcEndKey, "fillet");

  return true;
}

/**
 * Round EVERY corner of the shape this corner belongs to, at one radius.
 *
 * AutoCAD's `FILLET → Polyline` and Illustrator's corner widgets both do the
 * whole shape in one action; doing a rectangle one corner at a time was the
 * reported friction.
 *
 * Corners are walked in the stable order `shapeCorners` gives, each re-read from
 * the live document.
 *
 * A corner the radius does not fit is skipped rather than abandoning the rest —
 * a tight corner on one side of a shape should not stop the other three
 * rounding. The count of skips is reported so a partial result never looks like
 * a complete one.
 */
function applyFilletAll(corner: Corner, radius: number, doc: CADDocument): number {
  let skipped = 0;
  for (const c of shapeCorners(corner, doc)) {
    const live = refreshCorner(c, doc);
    if (!live || !applyFillet(live, radius, doc)) skipped++;
  }
  return skipped;
}

/**
 * Whether this radius can be committed here at all — the same test the preview
 * draws from, so what is shown and what is accepted cannot disagree — and, when
 * it cannot, WHY.
 *
 * The reason matters because the only symptom otherwise is nothing happening.
 * A message for this already existed inside `commit`, but it sat behind this
 * check: every call site returned early on a false, so the ordinary case of a
 * radius simply being too big could never reach it. AutoCAD answers the same
 * gesture with "Radius is too large".
 *
 * A non-positive radius gets no message. That is an empty gesture — a drag that
 * went nowhere — not a request the tool is turning down.
 */
function check(corner: Corner, radius: number): { ok: boolean; why?: string } {
  if (radius < 0) return { ok: false };
  // A typed zero is AutoCAD's "make this corner sharp", not a non-answer. A
  // rectangle or polyline keeps its corner as a stored value, so clearing it is
  // exactly that. A pair of loose lines was surgery — the arc is its own entity
  // now — so there is nothing here for a zero to clear, and saying so beats a
  // field that swallows what you typed. Callers that mean "no gesture" (a drag
  // that went nowhere) filter the value before asking.
  if (radius === 0) {
    // On a shape, zero clears the stored corner. On two loose lines it means
    // AutoCAD's FILLET-radius-0: bring both legs to the corner and join them —
    // real work, unless they already meet there, when there is nothing to do
    // and no stored value to clear either (that fillet was surgery; the arc is
    // its own entity now).
    if (corner.kind !== "line") return { ok: true };
    return cornerLegsMeet(corner)
      ? { ok: false, why: "These lines already meet here — undo, or delete the arc." }
      : { ok: true };
  }
  if (!cornerValueFits(corner, radius))
    // Accurate whether or not the neighbour is rounded: the test is
    // `this + neighbour <= edge`, and a square neighbour contributes zero.
    return {
      ok: false,
      why: "That radius won't fit — each edge has to hold this corner and the one next to it.",
    };
  const dirs = getCornerDirs(corner);
  if (!dirs || !computeGeo(dirs, radius))
    return { ok: false, why: "That radius is bigger than the lines it has to fit between." };
  return { ok: true };
}

/** One corner or the whole shape, saying so when a corner could not take it. */
function commit(corner: Corner, radius: number, all: boolean, ctx: ToolContext): void {
  if (!all) {
    // Said BEFORE applying, while the rectangle still holds the old type.
    reportRetype(corner, "round", ctx);
    if (!applyFillet(corner, radius, ctx.doc))
      ctx.notify("That radius is too big for this corner.");
    return;
  }
  const skipped = applyFilletAll(corner, radius, ctx.doc);
  if (skipped > 0) {
    // Say it: a shape that came back with three of four corners rounded, with
    // no message, reads as the tool half-working rather than as a radius that
    // does not fit the fourth.
    ctx.notify(
      skipped === 1
        ? "1 corner was too tight for that radius and was left square."
        : `${skipped} corners were too tight for that radius and were left square.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Tool
// ---------------------------------------------------------------------------

export class FilletTool implements Tool {
  readonly id = "fillet";
  readonly label = "Fillet";
  readonly icon = ICONS.fillet;

  private phase: Phase = "idle";
  private hoverCorner: Corner | null = null;
  private activeCorner: Corner | null = null;
  private downScreen: Vec2 = { x: 0, y: 0 };
  private currentValue = 0;
  private previews: PreviewShape[] = [];

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.phase === "idle") {
      const c = findCorner(e.worldRaw, ctx.doc, ctx.view.scale);
      if (c?.pos !== this.hoverCorner?.pos) {
        this.hoverCorner = c;
        ctx.requestRender();
      }
      return;
    }
    const corner = this.activeCorner!;
    const r = dist(e.worldRaw, corner.pos);
    this.currentValue = r;
    this.previews = buildPreviews(corner, r, ctx.doc.displayUnit);
    ctx.requestRender();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    const corner = findCorner(e.worldRaw, ctx.doc, ctx.view.scale);
    if (!corner) return;
    this.phase = "dragging";
    this.activeCorner = corner;
    this.downScreen = { ...e.screen };
    this.currentValue = 0;
    this.previews = [{ kind: "point", pos: corner.pos }];
    ctx.requestRender();
  }

  onPointerUp(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.phase !== "dragging" || !this.activeCorner) return;
    const corner = this.activeCorner;
    // Read Shift at RELEASE, not at press: the decision is "what did this
    // gesture mean", and the user may reach for the modifier while dragging —
    // which is also when the preview tells them it is available.
    const all = e.shiftKey;
    const screenDelta = dist(e.screen, this.downScreen);
    this.reset(ctx);

    if (screenDelta < DRAG_THRESHOLD_PX) {
      // A click rather than a drag — ask for the exact radius (Type to Draw).
      ctx.openTypeToDraw(corner.pos, [{ placeholder: `Fillet radius (${ctx.doc.displayUnit})` }], {
        onCommit: (raws) => {
          const r = parseLength((raws[0] ?? "").trim(), ctx.doc.displayUnit);
          if (r === null || r < 0) return false;
          const v = check(corner, r);
          if (!v.ok) {
            if (v.why) ctx.notify(v.why);
            return false;
          }
          ctx.pushHistory();
          commit(corner, r, all, ctx);
          ctx.solve();
          ctx.doc.emitChange();
        },
        onCancel: () => {},
      });
    } else {
      // drag commit. A drag that ended back at zero asked for nothing, so it
      // is filtered here rather than inside `check` — where a typed zero is a
      // real request to clear the corner.
      if (this.currentValue <= 0) return;
      const v = check(corner, this.currentValue);
      if (v.ok) {
        ctx.pushHistory();
        commit(corner, this.currentValue, all, ctx);
        ctx.solve();
        ctx.doc.emitChange();
      } else if (v.why) {
        ctx.notify(v.why);
      }
    }
  }

  private reset(ctx: ToolContext): void {
    this.phase = "idle";
    this.activeCorner = null;
    this.previews = [];
    ctx.requestRender();
  }

  cancel(ctx: ToolContext): void {
    this.reset(ctx);
    this.hoverCorner = null;
  }

  getOverlay(): ToolOverlay {
    if (this.phase === "dragging") return { previews: this.previews, selectionRect: null };
    if (this.hoverCorner)
      return { previews: [{ kind: "point", pos: this.hoverCorner.pos }], selectionRect: null };
    return { previews: [], selectionRect: null };
  }
}
