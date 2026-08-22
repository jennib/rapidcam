/**
 * Filleting two lines that do not already meet.
 *
 * AutoCAD's FILLET works on lines that fall short of each other: it extends
 * them to the arc, and with radius 0 extends them to a sharp corner — which is
 * how a great many corners get closed. RapidCAM only ever offered a corner
 * where two endpoints already coincided (`findCorner` matched within
 * CORNER_EPS), so a pair of lines that nearly met could not be filleted at all.
 *
 * The extension itself was already free: `trimCornerLegs` ASSIGNS the near
 * endpoint, and moving it outward is the same operation as moving it in. Only
 * finding the corner was missing.
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import { ArcEntity, LineEntity } from "../src/model/entities";
import { ChamferTool } from "../src/tools/chamferTool";
import { findCorner } from "../src/tools/corner";
import { FilletTool } from "../src/tools/filletTool";
import type { Tool, ToolContext, ToolPointerEvent } from "../src/tools/tool";

function makeCtx(doc: CADDocument) {
  const said: string[] = [];
  let prompt: ((r: string[]) => boolean | undefined) | null = null;
  const ctx = {
    doc,
    view: { scale: 1, toWorldLen: (px: number) => px },
    requestRender() {},
    solve() {},
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 5,
    openTypeToDraw(
      _p: unknown,
      _f: unknown,
      h: { onCommit: (r: string[]) => boolean | undefined },
    ) {
      prompt = h.onCommit;
    },
    activateTool() {},
    closeTypeToDraw() {},
    notify(m: string) {
      said.push(m);
    },
    setHint() {},
    snap: new SnapEngine(),
  } as unknown as ToolContext;
  return { ctx, said, type: (v: string) => prompt?.([v]) };
}
const ev = (pos: Vec2): ToolPointerEvent => ({
  world: pos,
  worldRaw: pos,
  screen: pos,
  snap: null,
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
});
function clickCorner(tool: Tool, ctx: ToolContext, at: Vec2): void {
  tool.onPointerMove?.(ev(at), ctx);
  tool.onPointerDown?.(ev(at), ctx);
  tool.onPointerUp?.(ev(at), ctx);
}

/**
 * A horizontal line stopping 6mm short of a vertical one that starts 6mm above:
 * their extensions cross at (120,40), and nothing is there.
 */
function gap(): { doc: CADDocument; h: LineEntity; v: LineEntity } {
  const doc = new CADDocument({ width: 300, height: 300 });
  const h = doc.add(new LineEntity({ x: 20, y: 40 }, { x: 114, y: 40 })) as LineEntity;
  const v = doc.add(new LineEntity({ x: 120, y: 46 }, { x: 120, y: 130 })) as LineEntity;
  return { doc, h, v };
}

describe("finding a corner two lines do not have yet", () => {
  it("offers the crossing of their extensions", () => {
    const { doc, h, v } = gap();
    const c = findCorner({ x: 120, y: 40 }, doc, 1);
    expect(c?.kind).toBe("line");
    expect(c?.pos.x).toBeCloseTo(120);
    expect(c?.pos.y).toBeCloseTo(40);
    if (c?.kind !== "line") throw new Error("expected a line corner");
    // The ends that will move are the ones nearest the crossing.
    expect([c.line1.id, c.line2.id].sort()).toEqual([h.id, v.id].sort());
    expect(c.key1 === "b" || c.key2 === "b").toBe(true);
  });

  it("offers nothing when the two lines are parallel — no corner to make", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(new LineEntity({ x: 20, y: 40 }, { x: 114, y: 40 }));
    doc.add(new LineEntity({ x: 126, y: 40 }, { x: 220, y: 40 }));
    expect(findCorner({ x: 120, y: 40 }, doc, 1)).toBe(null);
  });

  it("offers nothing when the gap is large compared with the lines themselves", () => {
    // The reach test, stated in the lines' own terms: two 20mm stubs whose
    // extensions cross 30mm away do not "nearly meet", however precisely the
    // cursor is placed on that crossing.
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(new LineEntity({ x: 60, y: 40 }, { x: 80, y: 40 }));
    doc.add(new LineEntity({ x: 110, y: 70 }, { x: 110, y: 90 }));
    expect(findCorner({ x: 110, y: 40 }, doc, 1)).toBe(null);
  });

  it("offers nothing where the crossing is nowhere near the cursor", () => {
    // The positive control for the guard: these two DO cross, far away, and
    // hovering one of them must not conjure that corner.
    const { doc } = gap();
    expect(findCorner({ x: 60, y: 40 }, doc, 1)).toBe(null);
  });

  it("leaves a real shared-endpoint corner outranking a nearby crossing", () => {
    // A corner that already exists is unambiguous; a pair of extensions that
    // happen to cross beside it must never win.
    const doc = new CADDocument({ width: 300, height: 300 });
    const a = doc.add(new LineEntity({ x: 20, y: 40 }, { x: 120, y: 40 })) as LineEntity;
    doc.add(new LineEntity({ x: 120, y: 40 }, { x: 120, y: 130 }));
    doc.add(new LineEntity({ x: 124, y: 36 }, { x: 200, y: 36 })); // a third, close by
    const c = findCorner({ x: 120, y: 40 }, doc, 1);
    if (c?.kind !== "line") throw new Error("expected a line corner");
    expect(c.pos.x).toBeCloseTo(120);
    expect(c.pos.y).toBeCloseTo(40);
    expect([c.line1.id, c.line2.id]).toContain(a.id);
  });
});

describe("filleting across the gap", () => {
  it("puts both legs exactly on the arc's tangent points", () => {
    const { doc, h, v } = gap();
    const { ctx, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    type("10");

    const arc = doc.entities.find((e) => e instanceof ArcEntity) as ArcEntity | undefined;
    expect(arc, "an arc should have been inserted").toBeTruthy();
    expect(arc!.radius).toBeCloseTo(10);
    // A tangent point sits `radius` back from the corner along each leg, so
    // with a 10mm radius on a 6mm gap both ends move BACKWARDS — the gap is
    // smaller than the fillet. What matters is that they land on the tangents.
    expect(h.b.x).toBeCloseTo(110);
    expect(h.b.y).toBeCloseTo(40);
    expect(v.a.x).toBeCloseTo(120);
    expect(v.a.y).toBeCloseTo(50);
  });

  it("EXTENDS a leg when the fillet is smaller than the gap", () => {
    // The case the whole feature is named for, and the one the old code could
    // not do at all: a tangent point BEYOND where the line currently stops, so
    // the line has to grow to reach it. h ends at 114; a 3mm radius puts its
    // tangent at 117.
    const { doc, h, v } = gap();
    const { ctx, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    type("3");
    expect(h.b.x).toBeCloseTo(117); // grew past where it stopped
    expect(v.a.y).toBeCloseTo(43); // and so did this one, downward
  });

  it("closes the corner outright at radius 0 — AutoCAD's way of joining two lines", () => {
    const { doc, h, v } = gap();
    const { ctx, said, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    type("0");

    // No arc: the two lines simply reach the corner and meet there.
    expect(doc.entities.some((e) => e instanceof ArcEntity)).toBe(false);
    expect(h.b.x).toBeCloseTo(120);
    expect(h.b.y).toBeCloseTo(40);
    expect(v.a.x).toBeCloseTo(120);
    expect(v.a.y).toBeCloseTo(40);
    expect(said).toEqual([]);
  });

  it("trims back instead, when the lines overshoot each other", () => {
    // The same gesture from the other side: ends that ran PAST the corner get
    // pulled back to it. `trimCornerLegs` assigns the endpoint either way.
    const doc = new CADDocument({ width: 300, height: 300 });
    const h = doc.add(new LineEntity({ x: 20, y: 40 }, { x: 126, y: 40 })) as LineEntity;
    const v = doc.add(new LineEntity({ x: 120, y: 34 }, { x: 120, y: 130 })) as LineEntity;
    const { ctx, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    type("0");
    expect(h.b.x).toBeCloseTo(120);
    expect(v.a.y).toBeCloseTo(40);
  });

  it("chamfers across a gap too — the two tools share the corner finder", () => {
    const { doc, h, v } = gap();
    const { ctx, type } = makeCtx(doc);
    clickCorner(new ChamferTool(), ctx, { x: 120, y: 40 });
    type("12");
    // A bevel line joining the two legs, and both legs moved to meet it.
    expect(doc.entities.filter((e) => e instanceof LineEntity)).toHaveLength(3);
    expect(h.b.x).toBeCloseTo(108);
    expect(v.a.y).toBeCloseTo(52);
  });

  it("closes the corner with a coincidence, so the join survives a drag", () => {
    // Two lines that merely touch come apart the moment either is moved. What
    // makes it a CORNER is the constraint.
    const { doc, h, v } = gap();
    const { ctx, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    type("0");
    const join = doc.constraints.find(
      (c) =>
        c.type === "coincident" &&
        c.points.some((p) => p.entityId === h.id) &&
        c.points.some((p) => p.entityId === v.id),
    );
    expect(join, "the two ends should be pinned together").toBeTruthy();
  });

  it("says so when the lines already meet — there is nothing for a 0 to do", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.add(new LineEntity({ x: 20, y: 40 }, { x: 120, y: 40 }));
    doc.add(new LineEntity({ x: 120, y: 40 }, { x: 120, y: 130 }));
    const { ctx, said, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    expect(type("0")).toBe(false);
    expect(said.join(" ")).toMatch(/already meet/i);
  });

  it("chamfer distance 0 closes the corner too", () => {
    const { doc, h, v } = gap();
    const { ctx, type } = makeCtx(doc);
    clickCorner(new ChamferTool(), ctx, { x: 120, y: 40 });
    type("0");
    expect(h.b.x).toBeCloseTo(120);
    expect(v.a.y).toBeCloseTo(40);
    expect(doc.entities.filter((e) => e instanceof LineEntity)).toHaveLength(2);
  });

  it("still refuses a radius the legs cannot hold, and says so", () => {
    const { doc } = gap();
    const { ctx, said, type } = makeCtx(doc);
    clickCorner(new FilletTool(), ctx, { x: 120, y: 40 });
    expect(type("500")).toBe(false);
    expect(said.join(" ")).toMatch(/bigger than the lines/i);
  });
});
