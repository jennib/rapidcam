import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { LineEntity, RectEntity } from "../src/model/entities";
import { TrimTool } from "../src/tools/trimTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { SnapEngine } from "../src/input/snapping";
import type { Vec2 } from "../src/core/vec2";

/**
 * Trimming AGAINST a shaped rectangle — the rectangle as the cutter, not as the
 * target.
 *
 * The target path was already made to follow the boundary as drawn (see the
 * `outlinePoints` comment in `trimTool.ts`'s `hit`). These drive the other
 * direction: a line trimmed by a rounded or dogboned rectangle must stop on the
 * corner it can see, not on the square corner the rectangle no longer has.
 *
 * Each case carries a square-cornered control, because every assertion here is
 * about a DIFFERENCE between two corner styles. Without the control a helper
 * that silently found no intersections at all would pass the interesting half.
 */

function makeCtx(doc: CADDocument): ToolContext {
  return {
    doc,
    // scale 20, not 1: the pick band is HIT_PX=12 SCREEN px, which at scale 1
    // is 12mm of world and swallows the rectangle from every click below.
    view: { scale: 20 } as ToolContext["view"],
    requestRender() {},
    solve() {},
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 0,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap: new SnapEngine(),
  };
}

function clickWith(doc: CADDocument, pos: Vec2, notify: (m: string) => void): void {
  const e: ToolPointerEvent = {
    world: pos,
    worldRaw: pos,
    screen: pos,
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  };
  const ctx = makeCtx(doc);
  new TrimTool().onPointerDown(e, { ...ctx, notify });
}

function click(doc: CADDocument, pos: Vec2): void {
  const e: ToolPointerEvent = {
    world: pos,
    worldRaw: pos,
    screen: pos,
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  };
  new TrimTool().onPointerDown(e, makeCtx(doc));
}

const lines = (doc: CADDocument) =>
  doc.entities.filter((e): e is LineEntity => e instanceof LineEntity);

/** A 100x50 rectangle at the origin, with the top-left corner shaped to `r`. */
function rectWithTopLeft(r: number, type: "round" | "inverted" = "round"): RectEntity {
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 100, y: 50 });
  // corners() order is bl, br, tr, tl — index 3 is the top-left.
  rect.cornerRadii = [0, 0, 0, r];
  rect.setAllCornerTypes(type);
  return rect;
}

describe("a rounded rectangle as the trim cutter", () => {
  it("stops the line on the corner arc, not on the corner that was rounded away", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(20));
    // y=45 crosses the top-left corner arc (centre (20,30), r=20) at
    // x = 20 - sqrt(20^2 - 15^2) = 6.771. The square corner would put it at x=0.
    const line = new LineEntity({ x: -20, y: 45 }, { x: 120, y: 45 });
    doc.add(line);
    click(doc, { x: -10, y: 45 }); // the stub outside the rectangle

    const kept = lines(doc);
    expect(kept.length).toBe(1);
    const leftEnd = Math.min(kept[0].a.x, kept[0].b.x);
    // Banded, not toBeCloseTo: outlinePoints flattens the arc to 0.05mm chords,
    // so the crossing lands on a chord a few hundredths inside the true arc.
    expect(leftEnd).toBeGreaterThan(6.6);
    expect(leftEnd).toBeLessThan(6.95);
  });

  it("CONTROL: a square-cornered rectangle stops the same line at the edge", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(0));
    const line = new LineEntity({ x: -20, y: 45 }, { x: 120, y: 45 });
    doc.add(line);
    click(doc, { x: -10, y: 45 });

    const kept = lines(doc);
    expect(kept.length).toBe(1);
    expect(Math.min(kept[0].a.x, kept[0].b.x)).toBeCloseTo(0);
  });

  it("does not cut a line that only crosses the space the rounding removed", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(20));
    // This segment passes 24.7mm from the corner arc's centre (r=20), so it
    // never touches the rounded rectangle — but it does cross both edges of the
    // square one, at (0,45) and (5,50).
    const line = new LineEntity({ x: -5, y: 40 }, { x: 15, y: 60 });
    doc.add(line);
    // Mid-way along the span the square corner would have bounded. Not ON
    // either shape's boundary — a click at the crossing itself picks the
    // rectangle as the target and tests nothing.
    click(doc, { x: 2.5, y: 47.5 });

    // Nothing bounds the clicked piece, so the whole line goes — what trim
    // already does for a line with no intersections. The defect would instead
    // split it in two at a corner that is not there.
    expect(lines(doc).length).toBe(0);
  });

  it("CONTROL: the same line IS cut by the square-cornered rectangle", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(0));
    const line = new LineEntity({ x: -5, y: 40 }, { x: 15, y: 60 });
    doc.add(line);
    click(doc, { x: 2.5, y: 47.5 });

    expect(lines(doc).length).toBe(2);
  });

  it("stops the line on a dogboned corner's arc too", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(6, "inverted"));
    // An inverted corner is a cove centred ON the corner (0,50), so at y=48 the
    // boundary is the arc at x = +sqrt(6^2 - 2^2) = 5.657 — INSIDE the square
    // corner, not outside it. The scoop is material removed, so the line must
    // survive further right than the square corner would allow.
    const line = new LineEntity({ x: -20, y: 48 }, { x: 120, y: 48 });
    doc.add(line);
    click(doc, { x: -10, y: 48 });

    const kept = lines(doc);
    expect(kept.length).toBe(1);
    const leftEnd = Math.min(kept[0].a.x, kept[0].b.x);
    expect(leftEnd).toBeGreaterThan(5.55);
    expect(leftEnd).toBeLessThan(5.72);
  });
});

/**
 * Trimming REPLACES the entity: `applyPolylineTrim` builds new pieces with new
 * ids, so `pruneReferences` drops everything that named the original. The
 * geometry behaviour is right — a trimmed rectangle is not a rectangle, and a
 * dimension on its width has nothing left to measure — but it used to happen in
 * total silence, which is how a sketch stops being parametric without anyone
 * noticing. Filleting a rectangle was fixed for exactly this.
 *
 * GH #208 asked whether the constraints survive. They cannot; the finding is
 * that you were not told.
 */
describe("trimming a constrained rectangle", () => {
  const constrainedDoc = () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const rect = new RectEntity({ x: 20, y: 20 }, { x: 120, y: 90 });
    rect.cornerRadii = [10, 10, 10, 10];
    doc.add(rect);
    doc.add(new LineEntity({ x: 60, y: 0 }, { x: 60, y: 200 }));
    doc.addConstraint(
      makeConstraint("fixedPoint", {
        points: [{ entityId: rect.id, key: "bl" }],
        params: [20, 20],
      }),
    );
    doc.addDimension(
      makeDimension("horizontal", {
        points: [
          { entityId: rect.id, key: "bl" },
          { entityId: rect.id, key: "br" },
        ],
        value: 100,
        offset: -12,
      }),
    );
    return { doc, rect };
  };

  it("leaves nothing dangling — the references go with the shape", () => {
    const { doc } = constrainedDoc();
    click(doc, { x: 40, y: 20 });
    const ids = new Set(doc.entities.map((e) => e.id));
    const refs = [
      ...doc.constraints.flatMap((c) => (c.points ?? []).map((pt) => pt.entityId)),
      ...doc.dimensions.flatMap((d) => (d.points ?? []).map((pt) => pt.entityId)),
    ];
    expect(refs.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("says what it dropped, instead of losing it in silence", () => {
    const { doc } = constrainedDoc();
    const said: string[] = [];
    clickWith(doc, { x: 40, y: 20 }, (m) => said.push(m));
    // Both went: the fixedPoint and the driving width dimension.
    expect(doc.constraints.length + doc.dimensions.length).toBe(0);
    expect(said.join(" ")).toMatch(/Trim removed 2 constraints and dimensions/);
  });

  it("CONTROL: an ordinary trim of unconstrained geometry stays quiet", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(rectWithTopLeft(0));
    doc.add(new LineEntity({ x: -20, y: 45 }, { x: 120, y: 45 }));
    const said: string[] = [];
    clickWith(doc, { x: -10, y: 45 }, (m) => said.push(m));
    expect(said, "nothing was lost, so there is nothing to say").toEqual([]);
  });
});
