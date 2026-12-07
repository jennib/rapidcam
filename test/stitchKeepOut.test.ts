import { expect, test } from "vitest";
import { parseProgram } from "../src/cam/gcodeMotion";
import { markKeepOut } from "../src/cam/stitchKeepOut";
import { planTiles } from "../src/cam/tiling";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/** An engraved line along y = 50 with no closed outline anywhere: rule 2 alone. */
const line = parseProgram("G0 Z5\nG0 X0 Y50\nG1 Z-1 F100\nG1 X200 Y50 F500\nG0 Z5\n");

test("a mark keeps a crosshair arm, a tool and a millimetre of air from every toolpath", () => {
  const k = markKeepOut(new CADDocument({ width: 300, height: 300 }), line);
  expect(k.clearance).toBe(5 + 6 + 1); // no ops: the 6 mm fallback tool
  expect(k.blocked({ x: 100, y: 50 })).toBe(true); // on the groove
  expect(k.blocked({ x: 100, y: 50 + k.clearance - 0.1 })).toBe(true);
  expect(k.blocked({ x: 100, y: 50 + k.clearance + 0.1 })).toBe(false); // control: clear
});

test("a mark never lands inside a closed outline, however far from its cut", () => {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.entities.push(new RectEntity({ x: 0, y: 0 }, { x: 250, y: 250 }));
  const { ox, oy } = resolveOrigin(doc);
  const k = markKeepOut(doc, parseProgram("G0 Z5\n")); // no cuts at all
  expect(k.blocked({ x: 125 - ox, y: 125 - oy })).toBe(true); // the middle of the panel
  expect(k.blocked({ x: 280 - ox, y: 280 - oy })).toBe(false); // control: outside it
});

test("a mark sits on the stock, a clearance in from its edge", () => {
  const doc = new CADDocument({ width: 300, height: 300 });
  const { ox, oy } = resolveOrigin(doc);
  const k = markKeepOut(doc, parseProgram("G0 Z5"));
  expect(k.blocked({ x: -5 - ox, y: 150 - oy })).toBe(true); // off the blank
  expect(k.blocked({ x: k.clearance - 0.1 - ox, y: 150 - oy })).toBe(true); // breaks its edge
  expect(k.blocked({ x: k.clearance + 0.1 - ox, y: 150 - oy })).toBe(false); // control
});

test("the widest tool in the job sets the clearance", () => {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.operations.push({ diameter: 3 } as never, { diameter: 12.7 } as never);
  expect(markKeepOut(doc, line).clearance).toBeCloseTo(5 + 12.7 + 1);
});

const B = (w: number, h: number) => ({ min: { x: 0, y: 0 }, max: { x: w, y: h } });

test("a blocked mark slides along its seam to the nearest clear spot", () => {
  const p = planTiles(B(300, 150), { tileW: 150, tileH: 150, featureBlocked: (q) => q.y < 40 });
  expect(p.seams[0].features).toEqual([
    { x: 150, y: 40 },
    { x: 150, y: 138 }, // control: the unblocked one stays at its 12 mm inset
  ]);
});

test("a slid mark stays inside the seam's end clearance and apart from its partner", () => {
  // Only y in [100, 110] is clear: both marks want it, and they must stay 8 mm apart.
  const clearBand = (q: { y: number }) => q.y < 100 || q.y > 110;
  const p = planTiles(B(300, 150), { tileW: 150, tileH: 150, featureBlocked: clearBand });
  const [lo, hi] = p.seams[0].features.map((f) => f.y);
  expect(lo).toBeCloseTo(100);
  expect(hi).toBeGreaterThanOrEqual(lo + 8);
  expect(hi).toBeLessThanOrEqual(110);
  // With an end clearance that leaves no room near the end, the low end is refused.
  const q = planTiles(B(300, 150), {
    tileW: 150,
    tileH: 150,
    featureBlocked: (r) => r.y > 5,
    featureEndClearance: 12,
  });
  expect(q.seams[0].features).toEqual([]);
});

test("unblocked plans are unchanged: features at their 12 mm insets", () => {
  const p = planTiles(B(300, 150), { tileW: 150, tileH: 150, featureBlocked: () => false });
  expect(p.seams[0].features).toEqual([
    { x: 150, y: 12 },
    { x: 150, y: 138 },
  ]);
});
