/**
 * A two-sided job is two programs, and each is cut, bored and checked as its own.
 *
 * What went wrong: a drill narrower than the pins was driven round in circles like an end
 * mill; the depth allowed to the pin holes was allowed to every cut on that side; a pocket
 * in one face counted as material gone from the other; and a mirrored panel had its finger
 * joints cut into the wrong edges.
 */
import { describe, expect, test } from "vitest";
import {
  defaultPins,
  flipSides,
  generateFlipPrograms,
  mirrorDocForFlip,
  mirrorPoint,
  stockBox,
  validateFlip,
} from "../src/cam/flip";
import { postPrograms } from "../src/cam/postPrograms";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";

const op = (id: string, over: Partial<CAMOperation>): CAMOperation => ({
  ...(DEFAULTS as unknown as CAMOperation),
  id,
  name: id,
  type: "profile",
  side: "outside",
  entityIds: [],
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  depth: -2,
  stepdown: 2,
  ...over,
});

function job(pinDiameter = 6) {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 10;
  const part = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 80, y: 90 }));
  const hole = doc.add(new CircleEntity({ x: 55, y: 60 }, 3));
  doc.flip = {
    axis: "h",
    registration: "pins",
    pinDiameter,
    pinDepth: 4,
    pins: defaultPins(stockBox(doc), "h"),
  };
  const bottom = op("back", { type: "drill", entityIds: [hole.id], face: "bottom" });
  return { doc, part, hole, bottom };
}

/** The part of a program that bores the pins. */
const pinBlock = (gcode: string): string => {
  const at = gcode.indexOf("Registration pin holes");
  if (at < 0) throw new Error("no pin holes in the program");
  return gcode.slice(at);
};
const goesRound = (gcode: string): boolean => /^G[23]\b/m.test(pinBlock(gcode));

describe("the bit that bores the pin holes", () => {
  const drill = (id: string, diameter: number, toolNumber: number) => (entityIds: string[]) =>
    op(id, { type: "drill", toolType: "drill", diameter, toolNumber, entityIds });

  test("a drill narrower than the pin is not driven round like an end mill", () => {
    const { doc, hole, bottom } = job(6);
    doc.operations = [drill("holes", 3, 2)([hole.id]), bottom];
    const { sideA, warnings } = generateFlipPrograms(doc);
    expect(goesRound(sideA)).toBe(false);
    expect(warnings.some((w) => /3mm drill/.test(w) && /6mm pin/.test(w))).toBe(true);
  });

  test("an earlier toolpath's end mill bores them instead, with its own tool number", () => {
    const { doc, part, hole, bottom } = job(8);
    doc.operations = [
      op("outline", { entityIds: [part.id], toolNumber: 1, diameter: 6 }),
      drill("holes", 3, 2)([hole.id]),
      bottom,
    ];
    const pins = flipSides(doc).sideA.ops.at(-1)!;
    expect([pins.toolType, pins.toolNumber, pins.diameter]).toEqual(["end-mill", 1, 6]);
    expect(goesRound(generateFlipPrograms(doc).sideA)).toBe(true);
    expect(validateFlip(doc).some((w) => /registration pins would/.test(w))).toBe(false);
  });

  test("a drill the size of the pin drills them, and stays a drill", () => {
    const { doc, part, hole, bottom } = job(6);
    doc.operations = [
      op("outline", { entityIds: [part.id], toolNumber: 1, diameter: 6 }),
      drill("holes", 6, 2)([hole.id]),
      bottom,
    ];
    const pins = flipSides(doc).sideA.ops.at(-1)!;
    expect([pins.type, pins.toolType, pins.toolNumber]).toEqual(["drill", "drill", 2]);
    expect(validateFlip(doc).some((w) => /registration pins would/.test(w))).toBe(false);
  });

  test("control: the last tool is kept when it can do it", () => {
    const { doc, part, bottom } = job(8);
    doc.operations = [
      op("first", { entityIds: [part.id], toolNumber: 1, diameter: 6 }),
      op("last", { entityIds: [part.id], toolNumber: 2, diameter: 5 }),
      bottom,
    ];
    expect(flipSides(doc).sideA.ops.at(-1)!.toolNumber).toBe(2);
  });
});

describe("pre-flight of one side", () => {
  const codes = (doc: CADDocument, side: "sideA" | "sideB") =>
    postPrograms(doc, { baseName: "job" } as never)
      .programs.find((p) => p.name.includes(side))!
      .lint.map((f) => f.code);

  test("the pin holes may go into the spoilboard; nothing else on that side may", () => {
    const { doc, part, bottom } = job(8);
    doc.operations = [op("outline", { entityIds: [part.id], depth: -13 }), bottom];
    expect(codes(doc, "sideA")).toContain("over-deep");
    doc.operations = [op("outline", { entityIds: [part.id], depth: -9 }), bottom];
    expect(codes(doc, "sideA"), "control: the pins alone").not.toContain("over-deep");
  });

  /** A pocket in one face, and a cut on the same spot that starts at its floor. */
  function pocketThenDeeper(pocketFace: "top" | "bottom", cutFace: "top" | "bottom") {
    const { doc, bottom, hole } = job(8);
    const big = doc.add(new RectEntity({ x: 110, y: 20 }, { x: 180, y: 100 }));
    const small = doc.add(new RectEntity({ x: 130, y: 40 }, { x: 160, y: 80 }));
    const inside = { type: "pocket", side: "inside" } as const;
    doc.operations = [
      op("spot", { type: "drill", entityIds: [hole.id] }),
      op("wide", { ...inside, entityIds: [big.id], depth: -4, face: pocketFace }),
      op("deep", { ...inside, entityIds: [small.id], depth: -6, startDepth: -4, face: cutFace }),
      bottom,
    ];
    return doc;
  }

  test("a pocket in the bottom does not make room for a cut from the top", () => {
    const wrong = codes(pocketThenDeeper("bottom", "top"), "sideA");
    const right = codes(pocketThenDeeper("top", "top"), "sideA");
    const extra = wrong.filter((c) => !right.includes(c));
    expect(extra.some((c) => /start/.test(c)), `only in the wrong one: ${extra}`).toBe(true);
  });

  test("a pocket in the bottom is not already gone because the top has one there", () => {
    const { doc, hole, bottom } = job(8);
    const r = doc.add(new RectEntity({ x: 110, y: 20 }, { x: 180, y: 100 }));
    const pocket: Partial<CAMOperation> = { type: "pocket", side: "inside", entityIds: [r.id], depth: -3 };
    doc.operations = [
      op("spot", { type: "drill", entityIds: [hole.id] }),
      op("front", { ...pocket }),
      op("reverse", { ...pocket, face: "bottom" }),
      bottom,
    ];
    expect(codes(doc, "sideB")).not.toContain("air-cut");
    doc.operations[1].face = "bottom";
    expect(codes(doc, "sideB"), "control: twice from the same face").toContain("air-cut");
  });

  test("a tool number that means two cutters on the two sides is still an error", () => {
    const { doc, part, bottom } = job(8);
    doc.operations = [op("outline", { entityIds: [part.id], diameter: 6 }), { ...bottom, diameter: 3 }];
    expect(codes(doc, "sideA")).toContain("tool-number-collision");
  });
});

describe("a finger-jointed panel turned over", () => {
  /** How far each point of `a` is from the outline of `b`, at most. */
  const apart = (a: Vec2[], b: Vec2[]): number =>
    Math.max(
      ...a.map((p) =>
        Math.min(
          ...b.map((q, i) => {
            const r = b[(i + 1) % b.length];
            const [dx, dy] = [r.x - q.x, r.y - q.y];
            const len2 = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / len2));
            return Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy);
          }),
        ),
      ),
    );

  const T = 6;
  function panels(kind: "rect" | "polyline", reversed: boolean) {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockThickness = T;
    const box = (x0: number, y0: number, x1: number, y1: number) =>
      kind === "rect"
        ? new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 })
        : new PolylineEntity(
            [
              { x: x0, y: y0 },
              { x: x1, y: y0 },
              { x: x1, y: y1 },
              { x: x0, y: y1 },
            ],
            true,
          );
    const a = doc.add(box(40, 40, 120, 141.6)) as RectEntity | PolylineEntity;
    const b = doc.add(box(200, 40, 260, 141.6)) as RectEntity | PolylineEntity;
    const edge = (e: RectEntity | PolylineEntity, i: number) =>
      e instanceof RectEntity ? ["mid_b", "mid_r", "mid_t", "mid_l"][i] : `mid_${e.vertexIds[i]}`;
    doc.fingerJoints.push({
      id: "fj",
      ...defaultJointSettings("in", T),
      a: { entityId: a.id, edgeKey: edge(a, 1), ...(reversed ? { reversed } : {}) },
      b: { entityId: b.id, edgeKey: edge(b, 3), ...(reversed ? { reversed } : {}) },
    });
    doc.syncJoints();
    expect([...doc.fingerJointProblems], "control: the joint is drawn").toEqual([]);
    return { doc, ids: [a.id, b.id] };
  }

  for (const kind of ["rect", "polyline"] as const)
    for (const axis of ["h", "v"] as const)
      for (const reversed of [false, true])
        test(`${kind}, axis ${axis}${reversed ? ", reversed" : ""}: its outline is the mirror image`, () => {
          const { doc, ids } = panels(kind, reversed);
          const back = mirrorDocForFlip(doc, axis);
          for (const id of ids) {
            const outline = (d: CADDocument) =>
              (d.entities.find((e) => e.id === id) as RectEntity).outlinePoints(0.001);
            const want = outline(doc).map((p) => mirrorPoint(p, axis, stockBox(doc)));
            const got = outline(back);
            expect(got.length, "control: it has fingers").toBeGreaterThan(8);
            expect(apart(want, got)).toBeLessThan(0.01);
            expect(apart(got, want)).toBeLessThan(0.01);
          }
        });
});
