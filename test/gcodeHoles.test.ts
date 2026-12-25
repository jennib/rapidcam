/**
 * The holes a program drills, read back for the export picture. A hole is one
 * point seen from above, so it has no line to draw: without this the picture
 * showed only the travel to it.
 */
import { describe, expect, test } from "vitest";
import { parseGcodePath } from "../src/cam/gcodePath";
import { generateGCode } from "../src/cam/gcode";
import { DEFAULTS } from "../src/cam/types";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

const holes = (g: string) => parseGcodePath(g).holes;
const HEAD = '; --- Drill "Holes"  T2 dia 6.35mm Drill(tip 118deg)  depth:-18mm ---';

describe("holes in a program", () => {
  test("a plunge that lifts straight out again is a hole, as wide as its bit", () => {
    expect(holes(`${HEAD}\nG0 Z5\nG0 X10 Y20\nG1 Z-18 F400\nG0 Z5\nG0 X30 Y20\nG1 Z-18\nG0 Z5`)).toEqual([
      { at: { x: 10, y: 20 }, diameter: 6.35 },
      { at: { x: 30, y: 20 }, diameter: 6.35 },
    ]);
  });

  test("the last hole counts when the program ends in it", () => {
    expect(holes("G0 X10 Y20\nG1 Z-3 F400")).toEqual([{ at: { x: 10, y: 20 } }]);
  });

  test("pecking is one hole", () => {
    expect(
      holes(`${HEAD}\nG0 Z5\nG0 X10 Y20\nG1 Z-6 F400\nG0 Z5\nG0 Z-5.5\nG1 Z-12\nG0 Z5\nG0 Z-11.5\nG1 Z-18\nG0 Z5`),
    ).toHaveLength(1);
  });

  test("the way into a cut is not a hole", () => {
    expect(holes("G0 X10 Y0 Z5\nG1 Z-2 F120\nG1 X20 Y0 F600\nG0 Z5")).toEqual([]);
    // Down a second pass, a full circle, and out.
    expect(holes("G0 X10 Y0 Z5\nG1 Z-2 F120\nG2 X10 Y0 I-3 J0\nG1 Z-4\nG2 X10 Y0 I-3 J0\nG0 Z5")).toEqual([]);
  });

  test("going down at the end of a cut, or up under feed, is not a hole", () => {
    expect(holes("G0 X10 Y0 Z5\nG1 X20 Z-2 F120\nG1 Z-4\nG0 Z5")).toEqual([]);
    expect(holes("G0 X10 Y0 Z-1\nG1 Z5 F120\nG0 X0")).toEqual([]);
  });

  test("a cut round a cylinder turns A and nothing else, and is not a hole", () => {
    expect(holes("G0 X10 A0 Z5\nG1 Z-2 F120\nG1 A90 F600\nG0 Z5")).toEqual([]);
  });

  test("a V-bit's touch is a hole of no stated width, its cone being narrower than the bit", () => {
    const vee = '; --- V-Carve "Dots"  T3 dia 12.7mm V-Bit(60deg)  depth:-1mm ---';
    expect(holes(`${vee}\nG0 X10 Y20 Z5\nG1 Z-1 F120\nG0 Z5`)).toEqual([{ at: { x: 10, y: 20 } }]);
  });
});

describe("holes in programs RapidCAM posts", () => {
  const post = (over: Partial<CAMOperation>) => {
    const doc = new CADDocument({ width: 100, height: 80 });
    doc.stockThickness = 12;
    doc.origin = { x: "left", y: "front", z: "top" };
    const ids = [20, 50].map((x) => doc.add(new CircleEntity({ x, y: 30 }, 3)).id);
    const op = {
      ...DEFAULTS,
      id: "op1",
      name: "Cut",
      entityIds: ids,
      side: "inside",
      toolNumber: 1,
      depth: -12,
      stepdown: 3,
      safeZ: 5,
      ...over,
    } as CAMOperation;
    return holes(generateGCode([op], doc));
  };

  test("a drill toolpath, pecked or not", () => {
    const both = [
      { at: { x: 20, y: 30 }, diameter: 6 },
      { at: { x: 50, y: 30 }, diameter: 6 },
    ];
    expect(post({ type: "drill", toolType: "drill", diameter: 6 })).toEqual(both);
    expect(post({ type: "drill", toolType: "drill", diameter: 6, peckDepth: 4 })).toEqual(both);
  });

  test("milled holes are lines already, and get no mark", () => {
    expect(post({ type: "profile", toolType: "end-mill", diameter: 3 })).toEqual([]);
    expect(post({ type: "pocket", toolType: "end-mill", diameter: 3 })).toEqual([]);
  });
});
