/**
 * Controls for the cut oracle. The oracle is only worth trusting once these
 * pass: each defect class from the notes must be flagged, its fixed form must
 * pass, and the oracle must notice a program that has been changed underneath it.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import type { CAMOperation } from "../../src/cam/types";
import { CADDocument } from "../../src/model/document";
import { CircleEntity, PolylineEntity, RectEntity } from "../../src/model/entities";
import { inflatePathsD, JoinType, EndType } from "clipper2-ts";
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
    depth: -10, // through the 10 mm stock: a profile that stops short is an attached finding
    stepdown: 1.5,
    stepover: 0.4,
    ...o,
  };
}

function newDoc(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  return doc;
}

function check(doc: CADDocument, program?: string): OpReport[] {
  const text = program ?? generateGCode(doc.operations, doc, { postProcessor: "grbl" });
  return checkProgram(doc, text);
}

describe("cut oracle: the clipper convention it relies on", () => {
  it("grows a counter-clockwise disc outward by its offset", () => {
    const disc: { x: number; y: number }[] = [];
    for (let k = 0; k < 96; k++) {
      const a = (2 * Math.PI * k) / 96;
      disc.push({ x: 50 + 5 * Math.cos(a), y: 40 + 5 * Math.sin(a) });
    }
    const grown = inflatePathsD([disc], 1, JoinType.Round, EndType.Polygon);
    expect(grown.length).toBe(1);
    let area = 0;
    const r = grown[0];
    for (let i = 0; i < r.length; i++) {
      const p = r[i];
      const q = r[(i + 1) % r.length];
      area += p.x * q.y - q.x * p.y;
    }
    // A disc of radius 6, not 4 and not 5: the offset went out, not in.
    expect(Math.abs(area / 2 - Math.PI * 36)).toBeLessThan(1);
  });
});

describe("cut oracle: clean programs read as clean", () => {
  // A miter centre path leaves no uncut material at a convex corner, but it does
  // cut about 1.2 mm past the 2R kerf there. That is the finding, and it is real:
  // see cutOracle.ts profileIntent for the geometry.
  it("an outside profile of a rectangle overshoots its corners: information, not a finding", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
    doc.operations = [op("outline", { entityIds: [r.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(rep.missing).toBeLessThan(MIN_CELLS);
    expect(rep.outside).toBeLessThan(MIN_CELLS);
    expect(rep.overshoot).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
    // The overshoot sits at the corners, near 14.9 mm out from the drawn corner
    // (R + R·√2 = 7.2 mm along the diagonal, against 6.4 mm allowed), so the
    // outermost cut is around 14 mm, not the 13.6 mm the allowed band would give.
    const at = rep.overshootAt!;
    expect(at.x0).toBeGreaterThan(13);
    expect(at.x0).toBeLessThan(15);
  });

  it("an inside profile of a square hole matches its drawing, corners as reachable", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 30, y: 25 }, { x: 70, y: 55 }));
    doc.operations = [op("hole", { side: "inside", entityIds: [r.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(isFinding(rep)).toBe(false);
  });

  it("an outside profile of a circle (arcs in the program) matches its drawing", () => {
    const doc = newDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 40 }, 10));
    doc.operations = [op("ring", { entityIds: [c.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(isFinding(rep)).toBe(false);
  });

  it("a drill in a circle the same size as its tool matches its drawing", () => {
    const doc = newDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 40 }, 3));
    doc.operations = [op("hole", { type: "drill", toolType: "drill", side: "inside", entityIds: [c.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(isFinding(rep)).toBe(false);
  });
});

describe("cut oracle: the defect classes from the notes are flagged", () => {
  // The #409 class: a pocket of a rectangle with a circle inside it clears the
  // circle. Before the fix the generator did this and pre-flight warned only.
  it("a pocket that clears a circle it should have left is flagged", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 70 }));
    const circle = doc.add(new CircleEntity({ x: 50, y: 40 }, 5));
    doc.operations = [op("pocket", { type: "pocket", side: "inside", entityIds: [rect.id, circle.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(rep.outside).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(true);
    // The cut sits where the circle is, and nowhere else.
    const at = rep.outsideAt;
    expect(at).toBeDefined();
    expect(at!.x0).toBeGreaterThanOrEqual(44);
    expect(at!.x1).toBeLessThanOrEqual(56);
    expect(at!.y0).toBeGreaterThanOrEqual(34);
    expect(at!.y1).toBeLessThanOrEqual(46);
  });

  it("the same pocket with the circle named as an island is clean", () => {
    const doc = newDoc();
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 70 }));
    const circle = doc.add(new CircleEntity({ x: 50, y: 40 }, 5));
    doc.operations = [
      op("pocket", { type: "pocket", side: "inside", entityIds: [rect.id, circle.id], islandIds: [circle.id] }),
    ];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(rep.outside).toBeLessThan(MIN_CELLS);
    expect(rep.missing).toBeLessThan(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
  });

  // The #411 class: a Drill makes a hole as wide as the tool, not the circle.
  it("a 10 mm circle drilled with a 6 mm bit is flagged as a hole the wrong size", () => {
    const doc = newDoc();
    const c = doc.add(new CircleEntity({ x: 50, y: 40 }, 5));
    doc.operations = [op("hole", { type: "drill", toolType: "drill", side: "inside", entityIds: [c.id] })];
    const [rep] = check(doc);
    expect(rep.status).toBe("checked");
    expect(rep.missing).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(true);
    const at = rep.missingAt;
    expect(at).toBeDefined();
    expect(at!.x0).toBeGreaterThanOrEqual(44);
    expect(at!.x1).toBeLessThanOrEqual(56);
  });
});

describe("cut oracle: it notices when the program is changed underneath it", () => {
  function profileProgram(): { doc: CADDocument; text: string } {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
    doc.operations = [op("outline", { entityIds: [r.id] })];
    return { doc, text: generateGCode(doc.operations, doc, { postProcessor: "grbl" }) };
  }

  it("a narrower cutter in the program is caught as a tool mismatch and a missing kerf", () => {
    const { doc, text } = profileProgram();
    // Only the op header: the program's own "; Tools: T1 dia 6mm" note comes first.
    const changed = text
      .split("\n")
      .map((l) => (l.startsWith("; --- ") ? l.replace("dia 6mm", "dia 2mm") : l))
      .join("\n");
    expect(changed).not.toBe(text);
    const [rep] = check(doc, changed);
    expect(rep.programTool).toBe(2);
    expect(isFinding(rep)).toBe(true);
    expect(rep.missing).toBeGreaterThanOrEqual(MIN_CELLS);
  });

  it("the whole program moved 1 mm in X is caught as cuts in the wrong place", () => {
    const { doc, text } = profileProgram();
    const shifted = text.replace(/X(-?\d+(?:\.\d+)?)/g, (_m, n: string) => `X${Number(n) + 1}`);
    expect(shifted).not.toBe(text);
    const [rep] = check(doc, shifted);
    expect(isFinding(rep)).toBe(true);
  });
});

describe("cut oracle: the corner overshoot is a sharp-corner effect", () => {
  // A miter centre path overshoots only where the outline turns sharply. The
  // same rectangle with 5 mm corner radii has no sharp corners, so its outside
  // profile should be clean, and that is the control for the explanation.
  it("the same outline with 5 mm corner radii does not overshoot", () => {
    const doc = newDoc();
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    r.cornerRadii = [5, 5, 5, 5];
    doc.operations = [op("outline", { entityIds: [r.id] })];
    const [rep] = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
    expect(rep.status).toBe("checked");
    expect(rep.outside).toBeLessThan(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
  });
});

describe("cut oracle: a T-bone relief is the drawing's intent, not an overshoot", () => {
  // A notch in a panel: the inner corners of the notch floor are where a round
  // cutter leaves a fillet. The drawing asks for a T-bone spur there (box-joint
  // -tab-slot.rcam does, and its note says the joint needs it). With the spur the
  // corner is cut square and the spur is allowed; without it the corner keeps a
  // sliver of waste, which is missing material.
  const NOTCH = [
    { x: 20, y: 20 }, { x: 180, y: 20 }, { x: 180, y: 60 }, { x: 160, y: 60 }, { x: 160, y: 66 },
    { x: 140, y: 66 }, { x: 140, y: 60 }, { x: 120, y: 60 }, { x: 120, y: 66 }, { x: 100, y: 66 },
    { x: 100, y: 60 }, { x: 20, y: 60 },
  ];

  function notchDoc(cornerStyle: "none" | "tbone"): CADDocument {
    const doc = new CADDocument({ width: 200, height: 120 });
    doc.stockThickness = 10;
    const pl = doc.add(new PolylineEntity(NOTCH, true));
    doc.operations = [op("outline", { entityIds: [pl.id], diameter: 3, depth: -10, stepdown: 2.5, cornerStyle })];
    return doc;
  }

  it("with a T-bone relief the notch corners are cut square, and the spur is not a finding", () => {
    const [rep] = check(notchDoc("tbone"));
    expect(rep.missing).toBeLessThan(MIN_CELLS);
    expect(rep.outside).toBeLessThan(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
  });

  it("without the relief the same notch keeps waste in its inner corners: a finding", () => {
    const [rep] = check(notchDoc("none"));
    expect(rep.missing).toBeGreaterThanOrEqual(MIN_CELLS);
    expect(isFinding(rep)).toBe(true);
  });
});
