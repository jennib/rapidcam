/**
 * Boolean operations on closed sketch geometry (#245).
 *
 * The cutting need was already met — region detection machines overlapping
 * shapes correctly. What had no path was the EDITING need: merging two
 * overlapping rectangles into one outline you can then offset or dimension.
 *
 * The test that matters most is not "did it produce the right ring". It is
 * **what CAM sees afterwards**: the inputs are kept, so if they stayed
 * machinable the next toolpath would cut the originals AND the result —
 * overlapping passes, a wrong part, nothing on screen to say so. That is why
 * they become construction geometry, and why `collectClosedLoops` is the
 * assertion rather than a flag check.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity, RectEntity } from "../src/model/entities";
import { booleanSelected } from "../src/tools/booleanCommand";
import { collectClosedLoops } from "../src/cam/loops";
import { signedArea } from "../src/cam/offset";

function rig() {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockRect = null;
  const select = (...es: Entity[]) => {
    for (const e of doc.entities) e.selected = false;
    for (const e of es) e.selected = true;
  };
  /** Closed outlines CAM would machine, i.e. excluding construction geometry. */
  const machinable = () => collectClosedLoops(doc.entities);
  const results = () =>
    doc.entities.filter(
      (e): e is PolylineEntity => e instanceof PolylineEntity && !e.isConstruction,
    );
  return { doc, select, machinable, results };
}

/** Two 100×100 squares overlapping in a 50×50 corner. */
function overlappingSquares(r: ReturnType<typeof rig>) {
  const a = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
  const b = r.doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 150 }));
  return { a, b };
}

const area = (e: PolylineEntity) => Math.abs(signedArea(e.outlinePoints()));

describe("boolean operations", () => {
  it("unions two overlapping squares into one outline of the right area", () => {
    const r = rig();
    const { a, b } = overlappingSquares(r);
    r.select(a, b);

    const out = booleanSelected(r.doc, "union");
    expect(out.why).toBeNull();
    expect(out.created).toBe(1);

    // 10000 + 10000 − 2500 overlap. Asserting the AREA, not just "one ring":
    // a union that silently returned one of its inputs would pass a count.
    expect(area(r.results()[0])).toBeCloseTo(17500, 0);
  });

  it("subtracts the front shapes from the one behind", () => {
    const r = rig();
    const { a, b } = overlappingSquares(r);
    r.select(a, b);

    expect(booleanSelected(r.doc, "subtract").why).toBeNull();
    // `a` was drawn first, so it is the one behind and the one that survives:
    // 10000 − 2500. Illustrator's "Minus Front".
    expect(area(r.results()[0])).toBeCloseTo(7500, 0);
  });

  it("intersects to the common area only", () => {
    const r = rig();
    const { a, b } = overlappingSquares(r);
    r.select(a, b);

    expect(booleanSelected(r.doc, "intersect").why).toBeNull();
    expect(area(r.results()[0])).toBeCloseTo(2500, 0);
  });

  it("intersects THREE shapes down to what all three share", () => {
    // A fold, not a pairwise call: taking only the first two would give 2500.
    const r = rig();
    const a = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    const b = r.doc.add(new RectEntity({ x: 50, y: 0 }, { x: 150, y: 100 }));
    const c = r.doc.add(new RectEntity({ x: 80, y: 0 }, { x: 180, y: 100 }));
    r.select(a, b, c);

    expect(booleanSelected(r.doc, "intersect").why).toBeNull();
    expect(area(r.results()[0])).toBeCloseTo(20 * 100, 0); // x from 80 to 100
  });

  it("punches a hole, keeping both rings", () => {
    const r = rig();
    const plate = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    const hole = r.doc.add(new CircleEntity({ x: 50, y: 50 }, 20));
    r.select(plate, hole);

    const out = booleanSelected(r.doc, "subtract");
    expect(out.why).toBeNull();
    // Outer boundary and the hole's ring — a plate with a hole is two closed
    // outlines, and dropping the inner one would fill the hole in.
    expect(out.created).toBe(2);
    const areas = r
      .results()
      .map(area)
      .sort((x, y) => y - x);
    expect(areas[0]).toBeCloseTo(10000, 0);
    expect(areas[1]).toBeCloseTo(Math.PI * 400, -1);
  });
});

describe("shapes drawn opposite ways round", () => {
  const square = (x: number, y: number, clockwise: boolean) => {
    const ring = [P(x, y), P(x + 100, y), P(x + 100, y + 100), P(x, y + 100)];
    return new PolylineEntity(clockwise ? ring.reverse() : ring, true);
  };
  const P = (x: number, y: number) => ({ x, y });

  it("are still united where they overlap", () => {
    const r = rig();
    r.select(r.doc.add(square(0, 0, false)), r.doc.add(square(50, 50, true)));
    expect(booleanSelected(r.doc, "union").created).toBe(1);
    expect(area(r.results()[0])).toBeCloseTo(17500, 0);
  });

  it("are both taken away where they overlap", () => {
    const r = rig();
    const plate = new RectEntity(P(-50, -50), P(250, 250));
    r.select(r.doc.add(plate), r.doc.add(square(0, 0, false)), r.doc.add(square(50, 50, true)));
    booleanSelected(r.doc, "subtract");
    expect(r.results().map((e) => Math.round(area(e))).sort()).toEqual([17500, 90000]);
  });
});

describe("what CAM sees afterwards", () => {
  it("machines the result and NOT the inputs", () => {
    const r = rig();
    const { a, b } = overlappingSquares(r);

    // Control: before the op, CAM sees both squares.
    expect(r.machinable()).toHaveLength(2);

    r.select(a, b);
    booleanSelected(r.doc, "union");

    // After: exactly one loop, and it is the union's area — not either input.
    const loops = r.machinable();
    expect(loops).toHaveLength(1);
    expect(Math.abs(signedArea(loops[0].verts))).toBeCloseTo(17500, 0);
  });

  it("keeps the inputs in the document, as construction", () => {
    // Non-destructive: a boolean cannot carry the inputs' constraints and
    // dimensions onto a new outline, so deleting them would silently drop that
    // work. `X` puts them back.
    const r = rig();
    const { a, b } = overlappingSquares(r);
    r.select(a, b);
    booleanSelected(r.doc, "union");

    expect(r.doc.entities).toContain(a);
    expect(r.doc.entities).toContain(b);
    expect(a.isConstruction).toBe(true);
    expect(b.isConstruction).toBe(true);
  });

  it("leaves the result selected and normal, ready to keep working on", () => {
    const r = rig();
    const { a, b } = overlappingSquares(r);
    r.select(a, b);
    booleanSelected(r.doc, "union");

    const sel = r.doc.selected;
    expect(sel).toHaveLength(1);
    expect(sel[0]).toBeInstanceOf(PolylineEntity);
    expect(sel[0].isConstruction).toBe(false);
  });
});

describe("refusals are geometric answers, not silence", () => {
  it("refuses when the selection holds nothing closed", () => {
    const r = rig();
    const a = r.doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
        ],
        false,
      ),
    );
    const b = r.doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 9 },
          { x: 50, y: 9 },
        ],
        false,
      ),
    );
    r.select(a, b);

    const out = booleanSelected(r.doc, "union");
    expect(out.created).toBe(0);
    expect(out.why).toMatch(/closed/i);
  });

  it("refuses one closed shape differently from none", () => {
    // Different fixes: "nothing closed here" points at the geometry, "only one"
    // points at the selection. One message for both would send you to the wrong
    // place half the time.
    const r = rig();
    const only = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    const open = r.doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 50 },
          { x: 50, y: 50 },
        ],
        false,
      ),
    );
    r.select(only, open);

    const out = booleanSelected(r.doc, "union");
    expect(out.created).toBe(0);
    expect(out.why).toMatch(/only one/i);
  });

  it("says so when an intersection is empty rather than doing nothing", () => {
    const r = rig();
    const a = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    const b = r.doc.add(new RectEntity({ x: 100, y: 100 }, { x: 110, y: 110 }));
    r.select(a, b);

    const out = booleanSelected(r.doc, "intersect");
    expect(out.created).toBe(0);
    expect(out.why).toMatch(/overlap/i);
    // and it must NOT have consumed the inputs on the way to saying so.
    expect(a.isConstruction).toBe(false);
    expect(b.isConstruction).toBe(false);
  });

  it("says so when a subtraction cancels out", () => {
    const r = rig();
    const a = r.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 }));
    const b = r.doc.add(new RectEntity({ x: -10, y: -10 }, { x: 60, y: 60 }));
    r.select(a, b);

    const out = booleanSelected(r.doc, "subtract");
    expect(out.created).toBe(0);
    expect(out.why).toMatch(/nothing/i);
  });
});
