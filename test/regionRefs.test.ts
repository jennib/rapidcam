import { describe, expect, it, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { collectClosedLoops } from "../src/cam/loops";
import { refAtPoint, refsFromSeeds, regionAtPoint, resolveRegion } from "../src/cam/regions";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity, RectEntity } from "../src/model/entities";

function bounds(poly: { x: number; y: number }[]) {
  const xs = poly.map((p) => p.x),
    ys = poly.map((p) => p.y);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

test("a pocket region reference follows geometry through a reflow", () => {
  // A plate (rect) with a circular island — a pocket-with-island.
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "rect");
  const hole = new CircleEntity({ x: 50, y: 30 }, 10, "hole");

  const loops1 = collectClosedLoops([rect, hole]);
  // Capture the region from a click inside the plate but outside the island.
  const ref = refAtPoint({ x: 20, y: 30 }, loops1);
  expect(ref).not.toBeNull();
  expect(ref!.containingLoops).toEqual([["rect"]]); // the face is inside only the plate

  const r1 = resolveRegion(ref!, loops1);
  expect(r1).not.toBeNull();
  expect(bounds(r1!.outer)).toMatchObject({ minX: 0, maxX: 100, minY: 0, maxY: 60 });
  expect(r1!.holes).toHaveLength(1); // the island is carved out

  // --- reflow: plate and island move far away (a driving-dimension / origin
  //     change). The original pick point (20,30) is now outside everything.
  rect.p0 = { x: 200, y: 200 };
  rect.p1 = { x: 300, y: 260 };
  hole.center = { x: 250, y: 230 };
  const loops2 = collectClosedLoops([rect, hole]);

  // A frozen absolute seed would now miss entirely — the old bug.
  expect(regionAtPoint({ x: 20, y: 30 }, loops2)).toBeNull();

  // The parametric reference still resolves, and the region tracked the geometry.
  const r2 = resolveRegion(ref!, loops2);
  expect(r2).not.toBeNull();
  expect(bounds(r2!.outer)).toMatchObject({ minX: 200, maxX: 300, minY: 200, maxY: 260 });
  expect(r2!.holes).toHaveLength(1);
});

test("a hand-authored ref naming only the innermost loop resolves inside an enclosing outline", () => {
  // The AI-field-test shaker door: a panel rect fully inside the door outline.
  // A hand-written ref lists only ["panel"]; the app would have recorded
  // ["door","panel"]. Both must resolve to the same face — the door outline
  // fully contains the panel and must be promoted, not subtracted (subtracting
  // it erased the region entirely: the original bug).
  const door = new RectEntity({ x: 0, y: 0 }, { x: 304.8, y: 762 }, "door");
  const panel = new RectEntity({ x: 57.15, y: 57.15 }, { x: 247.65, y: 704.85 }, "panel");
  const loops = collectClosedLoops([door, panel]);

  const handRef = { containingLoops: [["panel"]] };
  const r = resolveRegion(handRef, loops);
  expect(r).not.toBeNull();
  expect(bounds(r!.outer)).toMatchObject({
    minX: 57.15,
    maxX: 247.65,
    minY: 57.15,
    maxY: 704.85,
  });
  expect(r!.holes).toHaveLength(0);

  // The seed-picked spelling of the same face agrees.
  const picked = refAtPoint({ x: 150, y: 400 }, loops);
  expect(picked!.containingLoops.flat().sort()).toEqual(["door", "panel"]);
  const rPicked = resolveRegion(picked!, loops);
  expect(bounds(rPicked!.outer).minX).toBeCloseTo(57.15, 9);
  expect(bounds(rPicked!.outer).maxX).toBeCloseTo(247.65, 9);

  // An island inside the panel still subtracts (it cuts, not contains).
  const knob = new CircleEntity({ x: 152.4, y: 380 }, 15, "knob");
  const rIsland = resolveRegion(handRef, collectClosedLoops([door, panel, knob]));
  expect(rIsland).not.toBeNull();
  expect(rIsland!.holes).toHaveLength(1);
});

test("a region reference fails (null) when its loop is gone", () => {
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "rect");
  const ref = refAtPoint({ x: 20, y: 30 }, collectClosedLoops([rect]));
  expect(ref).not.toBeNull();
  // Boundary entity deleted → no loops → unresolved, rather than a wrong cut.
  expect(resolveRegion(ref!, collectClosedLoops([]))).toBeNull();
});

test("a saved area stays on the piece it was on when two are the same size", () => {
  // A bar across a panel leaves two pieces, both inside the panel and outside the bar, so
  // a saved area cannot say which was picked: the larger is cut. In the middle, they are
  // the same size but for rounding, and rounding used to call it a draw, and a draw goes
  // to the first. Finer rounding found one 0.4 square millimetres larger, and the pocket
  // in a finished file moved to the other half of the part.
  const cutAt = (x: number): "left" | "right" => {
    const panel = new RectEntity({ x: 10, y: 20 }, { x: 110, y: 70 }, "panel");
    const bar = new RectEntity({ x, y: 10 }, { x: x + 10, y: 80 }, "bar");
    const loops = collectClosedLoops([panel, bar]);
    const ref = refAtPoint({ x: 20, y: 40 }, loops);
    const { maxX } = bounds(resolveRegion(ref!, loops)!.outer);
    return maxX < x + 1 ? "left" : "right";
  };
  // Read off RapidCAM as it was before the rounding changed.
  expect([54.996, 54.998, 55, 55.002, 55.004].map(cutAt)).toEqual(Array(5).fill("left"));
  // Controls: a real difference in size still decides.
  expect([45, 54.9, 55.1, 65].map(cutAt)).toEqual(["right", "right", "left", "left"]);
});

describe("a finished file cuts the pieces it always cut", () => {
  const D = 6.35;
  type Shape = { x: number; y: number }[];
  const box = (x0: number, y0: number, x1: number, y1: number): Shape => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  /** Which sides of the bar the bit goes down on, in a job saved, opened again and posted. */
  const sidesCut = (bar: Shape, place: (p: { x: number; y: number }) => { x: number; y: number } = (p) => p): string => {
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    doc.stockThickness = 12;
    for (const s of [box(10, 20, 110, 70), bar]) doc.add(new PolylineEntity(s.map(place), true));
    const seed = place({ x: 20, y: 40 });
    doc.operations = [
      { ...DEFAULTS, id: "p", name: "P", type: "pocket", toolType: "end-mill", diameter: D, depth: -2, stepdown: 2, stepover: 0.4, pocketStrategy: "offset", entityIds: [], regions: refsFromSeeds(doc, [seed]) } as unknown as CAMOperation,
    ];
    const opened = new CADDocument({ width: 200, height: 200 }, "mm");
    applyFile(opened, parseRcam(JSON.stringify(serializeDoc(doc, "split"))));
    const middle = place({ x: 60, y: 45 });
    const right = place({ x: 61, y: 45 });
    const sides = new Set<string>();
    let [x, y, z] = [0, 0, 9];
    for (const line of generateGCode(opened.operations, opened).split("\n")) {
      if (!/^G[0-3] /.test(line)) continue;
      const word = (c: string, was: number): number => Number(new RegExp(`${c}(-?[\\d.]+)`).exec(line)?.[1] ?? was);
      [x, y, z] = [word("X", x), word("Y", y), word("Z", z)];
      if (z < 0 && !line.startsWith("G0"))
        sides.add((x - middle.x) * (right.x - middle.x) + (y - middle.y) * (right.y - middle.y) < 0 ? "left" : "right");
    }
    return [...sides].sort().join(" and ");
  };

  // Read off RapidCAM as it was before the rounding changed. The bar's end is 0.004 mm
  // short of the panel's edge, on it, or past it: drawn to touch, and it always did.
  it.each([80, 70.004, 70, 69.998, 69.996])("a bar to %s goes across", (top) => {
    expect(sidesCut(box(54.996, 10, 64.996, top))).toBe("left");
    expect(sidesCut(box(55.05, 10, 65.05, top))).toBe("left");
    expect(sidesCut(box(54.95, 10, 64.95, top))).toBe("right");
    // The same, upside down and on its side.
    expect(sidesCut(box(54.996, 90 - top, 64.996, 80))).toBe("left");
    expect(sidesCut(box(54.95, 10, 64.95, top), (p) => ({ x: 100 - p.y, y: p.x }))).toBe("right");
  });

  it("a bar that did not quite cut the panel in two still leaves one piece", () => {
    // At an angle the old rounding could leave a way round the end of a bar that comes out
    // through the edge. Both sides were cut then, and still are.
    const turned = (deg: number) => (p: { x: number; y: number }) => {
      const a = (deg * Math.PI) / 180;
      return { x: 80 + p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) };
    };
    for (const deg of [38, 39, 48, 50]) expect([deg, sidesCut(box(54.996, 10, 64.996, 70.002), turned(deg))]).toEqual([deg, "left and right"]);
    // Control: well through the edge, it is two pieces.
    for (const deg of [38, 39, 48, 50]) expect([deg, sidesCut(box(54.9, 10, 64.9, 80), turned(deg))]).toEqual([deg, "right"]);
  });

  it("a bar that stops short of the edge leaves one piece", () => {
    for (const top of [69.98, 69.9, 60]) expect(sidesCut(box(54.996, 10, 64.996, top))).toBe("left and right");
  });
});

test("a picked area has its walls where they are drawn, cut into from every side", () => {
  const panel = new RectEntity({ x: 10.0037, y: 20.0041 }, { x: 110.0063, y: 70.0059 }, "panel");
  // Each comes 3 mm in through one edge.
  const notches = [
    new RectEntity({ x: 0, y: 40 }, { x: 13.0037, y: 45 }, "left"),
    new RectEntity({ x: 107.0063, y: 40 }, { x: 120, y: 45 }, "right"),
    new RectEntity({ x: 60, y: 0 }, { x: 65, y: 23.0041 }, "bottom"),
    new RectEntity({ x: 60, y: 67.0059 }, { x: 65, y: 80 }, "top"),
  ];
  const far = new RectEntity({ x: 200, y: 200 }, { x: 250, y: 250 }, "far");
  const loops = collectClosedLoops([panel, ...notches, far]);
  const { outer, holes, loopIds } = resolveRegion({ containingLoops: [["panel"]] }, loops)!;
  const { minX, maxX, minY, maxY } = bounds(outer);
  for (const [got, drawn] of [[minX, 10.0037], [maxX, 110.0063], [minY, 20.0041], [maxY, 70.0059]])
    expect(got).toBeCloseTo(drawn, 4);
  const area = Math.abs(outer.reduce((s, p, i) => {
    const q = outer[(i + 1) % outer.length];
    return s + (p.x * q.y - q.x * p.y) / 2;
  }, 0));
  expect(area).toBeCloseTo(100.0026 * 50.0018 - 4 * 15, 1);
  expect(holes).toEqual([]);
  expect(loopIds).not.toContain("far");
});
