import { describe, expect, it } from "vitest";
import { signedArea } from "../src/cam/offset";
import { CADDocument } from "../src/model/document";
import { ArcEntity, LineEntity, PolylineEntity } from "../src/model/entities";
import { OffsetTool } from "../src/tools/offsetTool";
import type { ToolContext, ToolPointerEvent, TypeToDrawHandlers } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

/**
 * Offsetting a CLOSED CHAIN — a shape made of several entities joined
 * end-to-end, which is what a rectangle drawn as four lines is, and what a
 * rectangle whose corners were filleted becomes.
 *
 * CAM has always cut such a ring as one shape (`collectClosedLoops`); the
 * offset tool saw four unrelated entities and gave back one parallel line.
 * Shift at the commit click offsets the whole ring instead — the same modifier
 * the Fillet tool already uses for "the whole shape", read at the same moment.
 */

function boxOfLines(doc: CADDocument): LineEntity[] {
  const c = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 60 },
    { x: 0, y: 60 },
  ];
  return c.map((p, i) => doc.add(new LineEntity(p, c[(i + 1) % 4])));
}

function ctxFor(doc: CADDocument) {
  const view = new Viewport();
  view.setSize(600, 400);
  const hints: (string | null)[] = [];
  const typed: { handlers: TypeToDrawHandlers | null } = { handlers: null };
  const ctx = {
    doc,
    view,
    requestRender: () => {},
    pushHistory: () => {},
    setHint: (t: string | null) => hints.push(t),
    openTypeToDraw: (_p: unknown, _f: unknown, h: TypeToDrawHandlers) => {
      typed.handlers = h;
    },
    closeTypeToDraw: () => {
      typed.handlers = null;
    },
  } as unknown as ToolContext;
  return { ctx, hints, typed };
}

const at = (x: number, y: number, shiftKey = false): ToolPointerEvent =>
  ({
    world: { x, y },
    worldRaw: { x, y },
    screen: { x, y },
    snap: null,
    button: 0,
    shiftKey,
    ctrlKey: false,
    altKey: false,
  }) as ToolPointerEvent;

/** Pick on the bottom edge, drag `to`, commit — with or without Shift. */
function offsetGesture(doc: CADDocument, to: { x: number; y: number }, shift: boolean) {
  const { ctx, hints, typed } = ctxFor(doc);
  const tool = new OffsetTool();
  tool.onActivate(ctx);
  tool.onPointerDown(at(50, 0), ctx);
  tool.onPointerMove(at(to.x, to.y, shift), ctx);
  const previews = tool.getOverlay().previews;
  tool.onPointerDown(at(to.x, to.y, shift), ctx);
  return { previews, hints, typed };
}

describe("offsetting a closed chain", () => {
  it("Shift offsets the whole ring, not the one line under the cursor", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    const lines = boxOfLines(doc);
    offsetGesture(doc, { x: 50, y: -10 }, true);

    // One closed polyline, ten units bigger all round — 120 × 80.
    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(made).toHaveLength(1);
    expect(made[0].closed).toBe(true);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(120 * 80, 6);

    // The four source lines are untouched — offset copies, it does not move.
    expect(doc.entities.filter((e) => e instanceof LineEntity)).toHaveLength(4);
    expect(lines[0].a).toEqual({ x: 0, y: 0 });
  });

  it("without Shift it still offsets just that line — the old behaviour is intact", () => {
    // Load-bearing: a single line's offset inherits its horizontal/vertical and
    // boundary constraints, which a closed polyline cannot carry. Chaining by
    // default would have taken that away from every constrained frame.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    offsetGesture(doc, { x: 50, y: -10 }, false);

    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);
    expect(doc.entities.filter((e) => e instanceof LineEntity)).toHaveLength(5);
  });

  it("chains a ring of lines AND arcs — a filleted rectangle", () => {
    // The shape a filleted 4-line box becomes: straight runs joined by arcs.
    // Chaining is by endpoint, so the curve type does not matter.
    const doc = new CADDocument({ width: 400, height: 400 });
    const r = 10;
    doc.add(new LineEntity({ x: r, y: 0 }, { x: 100 - r, y: 0 }));
    doc.add(new ArcEntity({ x: 100 - r, y: r }, r, -Math.PI / 2, 0));
    doc.add(new LineEntity({ x: 100, y: r }, { x: 100, y: 60 - r }));
    doc.add(new ArcEntity({ x: 100 - r, y: 60 - r }, r, 0, Math.PI / 2));
    doc.add(new LineEntity({ x: 100 - r, y: 60 }, { x: r, y: 60 }));
    doc.add(new ArcEntity({ x: r, y: 60 - r }, r, Math.PI / 2, Math.PI));
    doc.add(new LineEntity({ x: 0, y: 60 - r }, { x: 0, y: r }));
    doc.add(new ArcEntity({ x: r, y: r }, r, Math.PI, (3 * Math.PI) / 2));

    offsetGesture(doc, { x: 50, y: -10 }, true);

    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(made).toHaveLength(1);
    // 120 × 80 with four r=20 rounded corners: area = w·h − r²(4 − π).
    const want = 120 * 80 - 20 * 20 * (4 - Math.PI);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(want, 0);
  });

  it("says the modifier is there, and only when there is a chain to offer", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { hints } = offsetGesture(doc, { x: 50, y: -10 }, true);
    expect(hints[0]).toMatch(/shift/i);
    expect(hints[0]).toContain("4"); // how many pieces it will take in

    // A lone line belongs to no ring, so nothing is promised.
    const lone = new CADDocument({ width: 400, height: 400 });
    lone.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const quiet = offsetGesture(lone, { x: 50, y: -10 }, true);
    expect(quiet.hints.filter((h) => h !== null)).toEqual([]);
    // …and Shift falls back to the single-entity offset rather than doing nothing.
    expect(lone.entities.filter((e) => e instanceof LineEntity)).toHaveLength(2);
  });

  it("offsets INWARD when the cursor is inside the ring", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx } = ctxFor(doc);
    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(50, 0), ctx);
    tool.onPointerMove(at(50, 10, true), ctx); // 10mm INSIDE the box
    tool.onPointerDown(at(50, 10, true), ctx);

    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(made).toHaveLength(1);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(80 * 40, 6);
  });

  it("an inward offset that consumes the shape produces nothing, not a ring turned inside out", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx } = ctxFor(doc);
    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(50, 0), ctx);
    // Dead centre. The offset distance is to the NEAREST edge, so this is the
    // deepest a cursor inside a 100 x 60 box can ever ask for: 30mm, exactly
    // the half-height, at which the ring closes on itself and there is no
    // shape left. (Which is also why a chain offset cannot be driven past its
    // own collapse by dragging — the distance is bounded by the shape.)
    tool.onPointerMove(at(50, 30, true), ctx);
    tool.onPointerDown(at(50, 30, true), ctx);

    // Nothing, rather than a zero-area sliver or a ring turned inside out.
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);

    // Positive control: a hair short of the collapse still gives a real ring,
    // so the emptiness above is the collapse and not the gesture failing.
    const near = new CADDocument({ width: 400, height: 400 });
    boxOfLines(near);
    const c2 = ctxFor(near);
    const t2 = new OffsetTool();
    t2.onActivate(c2.ctx);
    t2.onPointerDown(at(50, 0), c2.ctx);
    t2.onPointerMove(at(50, 29, true), c2.ctx);
    t2.onPointerDown(at(50, 29, true), c2.ctx);
    const ring = near.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(ring).toHaveLength(1);
    expect(Math.abs(signedArea(ring[0].points))).toBeCloseTo(42 * 2, 6);
  });

  it("skips construction geometry — it is reference, not part", () => {
    // Three real lines and a construction line do not make a ring. Chaining
    // through it would offset a shape the part does not have.
    const doc = new CADDocument({ width: 400, height: 400 });
    const c = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ];
    const made = c.map((p, i) => doc.add(new LineEntity(p, c[(i + 1) % 4])));
    made[2].isConstruction = true;

    const { hints } = offsetGesture(doc, { x: 50, y: -10 }, true);
    expect(hints.filter((h) => h !== null)).toEqual([]);
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);
  });

  it("the preview is the ring it is about to create", () => {
    // Preview and commit must not be two things that happen to agree.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { previews } = offsetGesture(doc, { x: 50, y: -10 }, true);

    const rings = previews.filter((p) => p.kind === "polyline");
    expect(rings).toHaveLength(1);
    const p = rings[0];
    if (p.kind !== "polyline") throw new Error("expected a polyline preview");
    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(p.points).toEqual(made[0].points);
  });
});

describe("typing an exact offset distance", () => {
  /** Pick the bottom edge and return the handles needed to drive the field. */
  function armed(doc: CADDocument, unit?: "mm" | "in") {
    if (unit) doc.displayUnit = unit;
    const { ctx, typed } = ctxFor(doc);
    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(50, 0), ctx);
    return { ctx, typed, tool };
  }

  it("opens the field as soon as something is picked", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    expect(armed(doc).typed.handlers, "no field to type into").not.toBeNull();
  });

  it("commits at exactly the distance typed, not the one the cursor implies", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx, typed, tool } = armed(doc);
    tool.onPointerMove(at(50, -3, true), ctx); // cursor says 3mm…
    typed.handlers?.onCommit(["12"]); // …but 12 was asked for

    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(made).toHaveLength(1);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(124 * 84, 6);
  });

  it("the cursor still chooses the SIDE — typing sets only the size", () => {
    // AutoCAD's OFFSET: the distance is typed, the side is then picked. So the
    // same typed value goes in or out depending on where the pointer is.
    for (const [y, area] of [
      [-3, 110 * 70],
      [10, 90 * 50],
    ] as const) {
      const doc = new CADDocument({ width: 400, height: 400 });
      boxOfLines(doc);
      const { ctx, typed, tool } = armed(doc);
      tool.onPointerMove(at(50, y, true), ctx);
      typed.handlers?.onChange?.(["5"]);
      typed.handlers?.onCommit(["5"]);
      const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
      expect(Math.abs(signedArea(made[0].points)), `cursor at y=${y}`).toBeCloseTo(area, 6);
    }
  });

  it("a typed value redraws the preview without the mouse moving", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx, typed, tool } = armed(doc);
    tool.onPointerMove(at(50, -1, true), ctx);
    typed.handlers?.onChange?.(["20"]);

    const ring = tool.getOverlay().previews.find((p) => p.kind === "polyline");
    if (ring?.kind !== "polyline") throw new Error("no ring previewed");
    expect(Math.abs(signedArea(ring.points))).toBeCloseTo(140 * 100, 6);
  });

  it("reads the value in the document's display unit", () => {
    // A number typed in a document showing inches means inches — the conversion
    // this app's dialogs have had to be fixed for more than once.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx, typed, tool } = armed(doc, "in");
    tool.onPointerMove(at(50, -3, true), ctx);
    typed.handlers?.onCommit(["1"]); // one inch = 25.4mm

    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(150.8 * 110.8, 4);
  });

  it("refuses a value that is not a positive length, and stays open", () => {
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx, typed, tool } = armed(doc);
    tool.onPointerMove(at(50, -3, true), ctx);
    for (const bad of ["", "0", "-4", "wide"]) {
      expect(typed.handlers?.onCommit([bad]), `"${bad}" was accepted`).toBe(false);
    }
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);
    // Positive control: the same gesture with a real number does commit.
    expect(typed.handlers?.onCommit(["4"])).toBe(true);
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(1);
  });

  it("shows the distance beside the pointer", () => {
    // Without a readout the only way to know what an offset will be is to make
    // it and measure it.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx, tool } = armed(doc);
    tool.onPointerMove(at(50, -7.5), ctx);
    const label = tool.getOverlay().previews.find((p) => p.kind === "text");
    if (label?.kind !== "text") throw new Error("no distance shown");
    expect(label.text).toContain("7.5");
  });
});

describe("the committed offset is the previewed one", () => {
  it("Shift pressed only at the click measures to the RING, not the line", () => {
    // The distance is recomputed under the click's own modifiers. Inside the
    // box at (50,50) the two answers are nothing alike: 50mm to the bottom LINE
    // (and on its left, so outward), but 10mm to the nearest edge of the RING
    // (and inside, so inward). Committing the standing value would have made a
    // ring 50mm out instead of 10mm in.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx } = ctxFor(doc);
    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(50, 0), ctx);
    tool.onPointerMove(at(50, 50, false), ctx); // no Shift: 50mm off the line
    tool.onPointerDown(at(50, 50, true), ctx); // Shift only now

    const made = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(made).toHaveLength(1);
    expect(Math.abs(signedArea(made[0].points))).toBeCloseTo(80 * 40, 6);
  });

  it("Shift released at the click goes back to the single entity", () => {
    // The same rule the other way: what the click says is what happens.
    const doc = new CADDocument({ width: 400, height: 400 });
    boxOfLines(doc);
    const { ctx } = ctxFor(doc);
    const tool = new OffsetTool();
    tool.onActivate(ctx);
    tool.onPointerDown(at(50, 0), ctx);
    tool.onPointerMove(at(50, -10, true), ctx); // Shift while moving
    tool.onPointerDown(at(50, -10, false), ctx); // released for the click

    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);
    expect(doc.entities.filter((e) => e instanceof LineEntity)).toHaveLength(5);
  });
});
