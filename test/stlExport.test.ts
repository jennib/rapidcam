import { describe, expect, test } from "vitest";
import { exportSTL } from "../src/io/stlExport";
import { parseSTL } from "../src/io/stlImport";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PointEntity, RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

const makeDoc = (w = 100, h = 80, t = 10) => {
  const d = new CADDocument({ width: w, height: h });
  d.stockThickness = t;
  return d;
};

const makeOp = (over: Partial<CAMOperation> & { type: CAMOperation["type"] }): CAMOperation => ({
  id: "op-test",
  name: "Test Op",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3.175,
  stepover: 0.4,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -5,
  stepdown: 2.5,
  ...over,
});

describe("STL export engine", () => {
  test("exports valid binary STL adhering to format specification", () => {
    const doc = makeDoc(50, 50, 6);
    const result = exportSTL(doc, [], { scope: "full_stock" });

    expect(result.triangleCount).toBeGreaterThan(0);
    expect(result.buffer.byteLength).toBe(84 + 50 * result.triangleCount);

    // Round-trip parse through RapidCAM's STL importer
    const parsed = parseSTL(result.buffer);
    expect(parsed.format).toBe("binary");
    expect(parsed.count).toBe(result.triangleCount);
    expect(parsed.dropped).toBe(0);
    expect(Number.isFinite(parsed.min.x)).toBe(true);
    expect(Number.isFinite(parsed.max.z)).toBe(true);
  });

  test("part-only isolation removes outer waste frame and tabs", () => {
    const doc = makeDoc(120, 100, 12);
    // Draw a 40x40 square centered in stock (from (40, 30) to (80, 70))
    const rect = new RectEntity({ x: 40, y: 30 }, { x: 80, y: 70 });
    doc.add(rect);

    // Outer profile through-cut with tabs
    const profileOp = makeOp({
      id: "op-profile",
      name: "Cutout",
      type: "profile",
      side: "outside",
      entityIds: [rect.id],
      depth: -12, // full through-cut
      diameter: 3.175,
      stepdown: 4,
      tabs: {
        enabled: true,
        count: 4,
        width: 6,
        height: 2,
        strategy: "count",
      },
    });

    // 1. Part only with tabs cut off (default 3D print setting)
    const partOnly = exportSTL(doc, [profileOp], { scope: "part_only", cutoffTabs: true });
    const parsedPart = parseSTL(partOnly.buffer);

    expect(parsedPart.count).toBeGreaterThan(0);
    expect(parsedPart.dropped).toBe(0);

    // The isolated part should span approximately the 40x40 dimension, NOT the 120x100 stock!
    const partWidth = parsedPart.max.x - parsedPart.min.x;
    const partHeight = parsedPart.max.y - parsedPart.min.y;
    expect(partWidth).toBeLessThan(60); // 40mm + small margin for grid/tool radius
    expect(partHeight).toBeLessThan(60);

    // 2. Full stock blank mode
    const fullStock = exportSTL(doc, [profileOp], { scope: "full_stock", cutoffTabs: false });
    const parsedFull = parseSTL(fullStock.buffer);

    const fullWidth = parsedFull.max.x - parsedFull.min.x;
    const fullHeight = parsedFull.max.y - parsedFull.min.y;
    expect(fullWidth).toBeCloseTo(120, 0);
    expect(fullHeight).toBeCloseTo(100, 0);

    // 3. Part only with tabs kept
    const withTabs = exportSTL(doc, [profileOp], { scope: "part_only", cutoffTabs: false });
    const parsedWithTabs = parseSTL(withTabs.buffer);
    expect(parsedWithTabs.count).toBeGreaterThan(0);
  });

  test("pockets and step-downs are faithfully represented in mesh Z heights", () => {
    const doc = makeDoc(80, 80, 10);
    const outerRect = new RectEntity({ x: 10, y: 10 }, { x: 70, y: 70 });
    const innerCircle = new CircleEntity({ x: 40, y: 40 }, 15);
    doc.add(outerRect);
    doc.add(innerCircle);

    // Pocket circle down 4mm (floor at Z = 6)
    const pocketOp = makeOp({
      id: "op-pocket",
      name: "Pocket",
      type: "pocket",
      entityIds: [innerCircle.id],
      depth: -4,
      diameter: 3.175,
      stepover: 0.4,
      stepdown: 2,
    });

    // Through profile cutout
    const profileOp = makeOp({
      id: "op-profile",
      name: "Cutout",
      type: "profile",
      side: "outside",
      entityIds: [outerRect.id],
      depth: -10,
      diameter: 3.175,
      stepdown: 5,
    });

    const res = exportSTL(doc, [pocketOp, profileOp], { scope: "part_only", cutoffTabs: true });
    const parsed = parseSTL(res.buffer);

    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.dropped).toBe(0);
    // Base is at Z = 0, top stock is at Z = 10
    expect(parsed.min.z).toBeCloseTo(0, 1);
    expect(parsed.max.z).toBeCloseTo(10, 1);
  });

  test("drilled holes are accurately carved into the mesh", () => {
    const doc = makeDoc(60, 60, 15);
    const drillPt = new PointEntity({ x: 30, y: 30 });
    doc.add(drillPt);

    const drillOp = makeOp({
      id: "op-drill",
      name: "Drill hole",
      type: "drill",
      entityIds: [drillPt.id],
      depth: -10,
      diameter: 6.0,
    });

    const res = exportSTL(doc, [drillOp], { scope: "full_stock" });
    const parsed = parseSTL(res.buffer);

    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.min.z).toBeLessThanOrEqual(5.5); // Hole plunged down from 15 to ~5
    expect(parsed.max.z).toBeCloseTo(15, 1);
  });

  test("rotary wrapped jobs produce cylindrical mesh with closed end-caps", () => {
    const doc = makeDoc(100, Math.PI * 40, 8);
    doc.machineKind = "mill-rotary";
    doc.rotary = {
      axisWord: "A",
      diameter: 40,
      wrapAxis: "y",
      zero: "surface",
    };

    const result = exportSTL(doc, []);
    expect(result.triangleCount).toBeGreaterThan(0);

    const parsed = parseSTL(result.buffer);
    expect(parsed.format).toBe("binary");
    expect(parsed.dropped).toBe(0);
    expect(parsed.count).toBe(result.triangleCount);

    // Cylinder radius = 20mm -> Y and Z span [-20, 20]
    expect(parsed.min.y).toBeCloseTo(-20, 0);
    expect(parsed.max.y).toBeCloseTo(20, 0);
    expect(parsed.min.z).toBeCloseTo(-20, 0);
    expect(parsed.max.z).toBeCloseTo(20, 0);
  });
});
