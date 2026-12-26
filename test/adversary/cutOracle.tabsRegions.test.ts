/**
 * Controls for the parts of the oracle added with tabs, region pockets and depth.
 * Each mutation builds the program from one document and checks it against the
 * drawing of another, so the oracle sees a program that disagrees with the design.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import type { CAMOperation } from "../../src/cam/types";
import { CADDocument } from "../../src/model/document";
import { CircleEntity, RectEntity } from "../../src/model/entities";
import { checkProgram, isFinding, MIN_CELLS, type OpReport } from "../../src/cam/drawingCheck";

function op(name: string, o: Partial<CAMOperation>): CAMOperation {
  return {
    id: name,
    name,
    type: "profile",
    side: "outside",
    entityIds: [],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10,
    stepdown: 1.5,
    stepover: 0.4,
    ...o,
  };
}

/** A 200 × 120 sheet with a 10 mm stock: room for a tabbed outline and its kerf. */
function newDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 10;
  return doc;
}

function programOf(doc: CADDocument): string {
  return generateGCode(doc.operations, doc, { postProcessor: "grbl" });
}

function check(doc: CADDocument, program?: string): OpReport {
  const [rep] = checkProgram(doc, program ?? programOf(doc));
  return rep;
}

const TABS = { enabled: true, count: 4, width: 10, height: 2 };

describe("cut oracle: tabs", () => {
  it("a tabbed outline leaves the four bridges the spec asks for", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    doc.operations = [op("cut", { entityIds: [r.id], depth: -11, stepdown: 2.5, tabs: TABS })];
    const rep = check(doc);
    expect(rep.tabs).toEqual({ found: 4, expected: 4, least: 4, most: 4 });
    expect(rep.missing).toBeLessThan(MIN_CELLS);
  });

  it("a program that leaves one tab out is flagged", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    doc.operations = [op("cut", { entityIds: [r.id], depth: -11, stepdown: 2.5, tabs: TABS })];
    // Generated from the same outline with one tab fewer: the design still has four.
    const lessTabs = newDoc();
    const r2 = lessTabs.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    lessTabs.operations = [op("cut", { entityIds: [r2.id], depth: -11, stepdown: 2.5, tabs: { ...TABS, count: 3 } })];
    const rep = check(doc, programOf(lessTabs));
    expect(rep.tabs?.found).toBe(3);
    expect(rep.tabs?.expected).toBe(4);
    expect(isFinding(rep)).toBe(true);
  });

  it("a tab left at the wrong height is flagged, not counted as a tab", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    doc.operations = [op("cut", { entityIds: [r.id], depth: -11, stepdown: 2.5, tabs: TABS })];
    const lowTabs = newDoc();
    const r2 = lowTabs.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    lowTabs.operations = [op("cut", { entityIds: [r2.id], depth: -11, stepdown: 2.5, tabs: { ...TABS, height: 1 } })];
    const rep = check(doc, programOf(lowTabs));
    expect(rep.tabs?.found).toBe(0);
    expect(rep.missing).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(true);
  });
});

describe("cut oracle: depth", () => {
  it("a program that stops short of the drawn depth is flagged", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    doc.operations = [op("cut", { entityIds: [r.id], depth: -11, stepdown: 2.5 })];
    const shallow = newDoc();
    const r2 = shallow.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    shallow.operations = [op("cut", { entityIds: [r2.id], depth: -10, stepdown: 2.5 })];
    const rep = check(doc, programOf(shallow));
    expect(rep.programDepth).toBe(-10);
    expect(rep.designDepth).toBe(-11);
    expect(isFinding(rep)).toBe(true);
    expect(rep.missing).toBeGreaterThanOrEqual(MIN_CELLS);
  });
});

describe("cut oracle: region pockets", () => {
  function regionDoc(withIsland: boolean): CADDocument {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 90 }));
    const ids = [rect.id];
    if (withIsland) {
      // Inside the rectangle, but NOT named by the region: an island, left standing.
      const boss = doc.add(new CircleEntity({ x: 70, y: 55 }, 8));
      ids.push(boss.id);
    }
    doc.operations = [
      op("pocket", {
        type: "pocket",
        side: "inside",
        entityIds: [],
        depth: -4,
        regions: [{ containingLoops: [[rect.id]] }],
      }),
    ];
    void ids;
    return doc;
  }

  it("a region pocket clears its rectangle to depth", () => {
    const rep = check(regionDoc(false));
    expect(rep.status).toBe("checked");
    expect(isFinding(rep)).toBe(false);
  });

  it("a region pocket leaves the island it is drawn around standing", () => {
    const rep = check(regionDoc(true));
    expect(rep.status).toBe("checked");
    expect(rep.outside).toBeLessThan(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
  });

  it("a program that clears the island is flagged, with the cut where the island is", () => {
    // The program comes from the drawing without the boss (so it clears the whole
    // rectangle), and is checked against the drawing with the boss.
    const withBoss = regionDoc(true);
    const withoutBoss = regionDoc(false);
    const rep = check(withBoss, programOf(withoutBoss));
    expect(rep.outside).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(true);
    const at = rep.outsideAt!;
    expect(at.x0).toBeGreaterThanOrEqual(61);
    expect(at.x1).toBeLessThanOrEqual(79);
    expect(at.y0).toBeGreaterThanOrEqual(46);
    expect(at.y1).toBeLessThanOrEqual(64);
  });
});
