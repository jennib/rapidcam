import { describe, expect, test } from "vitest";
import type { Dimension } from "../src/model/dimensions";
import { CADDocument, builtinContext, ORIGIN_ENTITY_ID } from "../src/model/document";
import { evaluateAll, wcsCoordAxis, wcsCoordOffset } from "../src/model/variables";

/**
 * The properties panel's coordinate rows read and write **WCS** — the zero the
 * posted program uses and the one the axis glyph is drawn at — while
 * `Dimension.value` stays a world distance from the sketch datum at (0,0).
 *
 * The split is forced, not chosen: `dimensionMeasure` reads horizontal/vertical
 * as `Math.abs(dx)`, so a dimension can only hold an unsigned length, and WCS
 * coordinates are negative across half the stock. So the frame conversion lives
 * at the two edges — the input field and the formula evaluator — and the tests
 * below pin both, because a conversion applied at one edge only is worse than
 * none: `55` and `50+5` would land in different places.
 */

/** A project the way New Project makes one: stock positioned, origin centred. */
function centredDoc(): CADDocument {
  const doc = new CADDocument({ width: 220, height: 200 });
  doc.stockRect = { x: 50, y: 50, width: 120, height: 100 };
  doc.stockThickness = 6;
  doc.origin = { x: "center", y: "center", z: "top" };
  return doc;
}

const coordDim = (over: Partial<Dimension> = {}): Dimension =>
  ({
    id: "d1",
    type: "horizontal",
    points: [
      { entityId: ORIGIN_ENTITY_ID, key: "p" },
      { entityId: "circle1", key: "c" },
    ],
    entities: [],
    value: 100,
    driving: true,
    hidden: true,
    ...over,
  }) as unknown as Dimension;

describe("which dimensions carry a WCS coordinate", () => {
  test("the panel's own hidden coordinate rows do", () => {
    expect(wcsCoordAxis(coordDim())).toBe("x");
    expect(wcsCoordAxis(coordDim({ type: "vertical" }))).toBe("y");
  });

  test("a dimension the user drew does NOT, even from the same point", () => {
    // Its label is on the canvas showing a measured length; reinterpreting the
    // formula would make the label and the formula disagree.
    expect(wcsCoordAxis(coordDim({ hidden: false }))).toBeNull();
  });

  test("a reference dimension does not — it drives nothing", () => {
    expect(wcsCoordAxis(coordDim({ driving: false }))).toBeNull();
  });

  test("a size, or a measurement between two real points, does not", () => {
    expect(wcsCoordAxis(coordDim({ type: "distance" }))).toBeNull();
    expect(
      wcsCoordAxis(
        coordDim({
          points: [
            { entityId: "a", key: "p" },
            { entityId: "b", key: "p" },
          ],
        }),
      ),
    ).toBeNull();
  });

  test("the offset is resolveOrigin, and zero without a stock context", () => {
    const ctx = builtinContext(centredDoc());
    expect(wcsCoordOffset("x", ctx)).toBe(110);
    expect(wcsCoordOffset("y", ctx)).toBe(100);
    expect(wcsCoordOffset("x", undefined)).toBe(0);
    expect(wcsCoordOffset("x", 19.05)).toBe(0); // the legacy bare-thickness ctx
  });
});

describe("a coordinate formula is written in WCS", () => {
  const run = (dims: Dimension[], doc = centredDoc()) =>
    evaluateAll([], dims, doc.displayUnit, builtinContext(doc));

  test("stores the world distance, so the solver still sees an unsigned length", () => {
    const d = coordDim({ expr: "0" });
    run([d]);
    // Typed 0 = dead on the WCS origin = world 110.
    expect(d.value).toBe(110);
  });

  test("a NEGATIVE coordinate is ordinary and must apply", () => {
    // The bug this had to fix: `evaluateAll` rejected any expression result
    // <= 0, so the whole left half of the stock silently did nothing.
    const d = coordDim({ expr: "-23.57" });
    run([d]);
    expect(d.value).toBeCloseTo(86.43, 6);
  });

  test("a literal and a formula in the same box land in the same place", () => {
    // This is the whole point. The literal path converts in the input row; the
    // formula path converts here. Both must produce the same stored value for
    // the same typed number, or the box means two things.
    const typed = -23.57;
    const viaFormula = coordDim({ expr: String(typed) });
    run([viaFormula]);
    const viaLiteral = typed + wcsCoordOffset("x", builtinContext(centredDoc()));
    expect(viaFormula.value).toBe(viaLiteral);
  });

  test("still refuses a coordinate that lands off the canvas entirely", () => {
    const d = coordDim({ expr: "-500", value: 100 });
    run([d]);
    expect(d.value).toBe(100); // unchanged
  });

  test("an ordinary size dimension is untouched by any of this", () => {
    const size = coordDim({ hidden: false, type: "distance", expr: "42", value: 1 });
    run([size]);
    expect(size.value).toBe(42);
  });
});
