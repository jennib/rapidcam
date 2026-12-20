/**
 * Nesting a part that carries a pattern: the pattern's DEFINITION must turn
 * with the part, not just its copies.
 *
 * A pattern stores its spacing in world X/Y. The nester rotated a side panel
 * and its 14 holes correctly but left the definition behind, so the pattern
 * read as stale — and regenerating it (offered by the status bar) re-laid the
 * holes with the OLD X/Y spacing in the NEW frame: two columns along the panel
 * instead of across it. Every hole stayed inside the outline, so no pre-flight
 * check could see it, and the drill op drilled them.
 *
 * The oracle is regeneration itself: after the nest, forcing every pattern to
 * rebuild from its definition must move nothing.
 */
import { describe, expect, it } from "vitest";
import { nestParts } from "../src/cam/nest/nestEngine";
import { applyNest, nestItemsOf, scanParts, type SheetLayout } from "../src/cam/nest/nestDoc";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import {
  createCircularPattern,
  createHexPattern,
  createLinearPattern,
  isParamStale,
  isSourceStale,
  regenerateAllStalePatterns,
} from "../src/model/patternEngine";
import type { PatternDef } from "../src/model/patterns";

const layout: SheetLayout = { origin: { x: 0, y: 0 }, sheetW: 1219, sheetH: 610, gap: 50 };

/** A 250 × 900 side panel drawn upright: on a 1219 × 610 sheet it only fits turned. */
function sidePanel() {
  const doc = new CADDocument({ width: 2000, height: 2000 });
  doc.stockThickness = 18;
  doc.stockRect = { x: 0, y: 0, width: 1219, height: 610 };
  const panel = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 350, y: 1000 }));
  const hole = doc.add(new CircleEntity({ x: 137, y: 300 }, 2.5));
  return { doc, panel, hole };
}

function renest(doc: CADDocument, rotations = [0, 90, 180, 270]) {
  const scan = scanParts(doc);
  const opts = { sheetW: 1219, sheetH: 610, spacing: 6, margin: 10, rotations };
  const items = nestItemsOf(scan, doc);
  const res = nestParts(items, opts);
  const report = applyNest(doc, scan, res.placements, layout);
  return { scan, items, res, report };
}

const centres = (doc: CADDocument, pat: PatternDef) =>
  pat.instanceIds.flat().map((id) => {
    const b = doc.entities.find((e) => e.id === id)!.bounds();
    return { id, x: b.min.x, y: b.min.y, x1: b.max.x, y1: b.max.y };
  });

function expectRegenerateMovesNothing(doc: CADDocument, pat: PatternDef) {
  expect(isSourceStale(doc, pat)).toBe(false);
  expect(isParamStale(doc, pat)).toBe(false);
  const before = centres(doc, pat);
  // Forced: rebuild from the stored definition whether or not it reads stale.
  regenerateAllStalePatterns(doc, new Set([pat.id]));
  const live = doc.patterns.find((p) => p.id === pat.id)!;
  const after = centres(doc, live);
  expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
  for (let i = 0; i < before.length; i++) {
    expect(after[i].x).toBeCloseTo(before[i].x, 6);
    expect(after[i].y).toBeCloseTo(before[i].y, 6);
    expect(after[i].x1).toBeCloseTo(before[i].x1, 6);
    expect(after[i].y1).toBeCloseTo(before[i].y1, 6);
  }
}

describe("nesting a patterned part", () => {
  it("a linear pattern turns with its part: regenerating after a quarter-turn moves nothing", () => {
    const { doc, panel, hole } = sidePanel();
    const pat = createLinearPattern(doc, [hole.id], {
      countX: 2,
      countY: 7,
      spacingX: 176,
      spacingY: 32,
    });
    const { res } = renest(doc);
    expect(res.tooBig).toEqual([]);
    expect([90, 270]).toContain(res.placements[0].angle);
    // The panel really did turn: it now lies along X.
    const b = doc.entities.find((e) => e.id === panel.id)!.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(900, 6);
    expectRegenerateMovesNothing(doc, pat);
  });

  it("a spacing expression turns too, and keeps following its variable", () => {
    const { doc, hole } = sidePanel();
    doc.variables.push({ id: "v1", name: "pitch", expr: "32", value: 32 } as never);
    const pat = createLinearPattern(doc, [hole.id], {
      countX: 2,
      countY: 7,
      spacingX: 176,
      spacingY: 32,
      spacingYExpr: "pitch",
    });
    renest(doc);
    expectRegenerateMovesNothing(doc, pat);
    expect(JSON.stringify(doc.patterns[0].params)).toContain("pitch");
  });

  it("a mirrored linear pattern turns with its part: the mirrored columns become mirrored rows", () => {
    // One flag only: with both set, swapping them is invisible.
    // A circle off-centre in a slot: flipped, the circle lands at the slot's other end.
    const { doc, hole } = sidePanel();
    const slot = doc.add(new RectEntity({ x: 130, y: 290 }, { x: 160, y: 310 }));
    const pat = createLinearPattern(doc, [hole.id, slot.id], {
      countX: 2,
      countY: 7,
      spacingX: 176,
      spacingY: 32,
      mirrorCols: true,
    });
    renest(doc);
    expect(doc.patterns[0].params).toMatchObject({ mirrorRows: true });
    expect("mirrorCols" in doc.patterns[0].params).toBe(false);
    expectRegenerateMovesNothing(doc, pat);
  });

  for (const angle of [90, 180, 270]) {
    it(`linear, circular and hex definitions follow a forced ${angle}° turn`, () => {
      for (const make of ["linear", "circular", "hex"] as const) {
        if (make === "hex" && angle !== 180) continue;
        const doc = new CADDocument({ width: 2000, height: 2000 });
        doc.add(new RectEntity({ x: 100, y: 100 }, { x: 400, y: 400 }));
        const hole = doc.add(new CircleEntity({ x: 150, y: 150 }, 2.5));
        const pat =
          make === "linear"
            ? createLinearPattern(doc, [hole.id], {
                countX: 4,
                countY: 3,
                spacingX: 32,
                spacingY: 50,
              })
            : make === "hex"
              ? createHexPattern(doc, [hole.id], {
                  cols: 6,
                  rows: 3,
                  spacing: 20,
                  orientation: "row",
                })
              : createCircularPattern(doc, [hole.id], {
                  count: 6,
                  cx: 250,
                  cy: 250,
                  totalAngle: 2 * Math.PI,
                });
        const scan = scanParts(doc);
        applyNest(doc, scan, [{ id: scan.parts[0].id, sheet: 0, angle, x: 700, y: 400 }], layout);
        expectRegenerateMovesNothing(doc, pat);
      }
    });
  }

  it("a part whose pattern cannot express a quarter-turn is never given one", () => {
    // A gap-spaced pattern's step is the motif's own width plus the gap, and a
    // hex lattice's stagger has no sign to flip: neither can point the other way.
    const { doc, hole } = sidePanel();
    createLinearPattern(doc, [hole.id], {
      countX: 2,
      countY: 7,
      spacingX: 4,
      spacingY: 4,
      spacingMode: "gap",
    });
    const { items, res } = renest(doc);
    expect(items[0].rotations).toEqual([0]);
    expect(res.placements).toEqual([]);
    expect(res.tooBig).toEqual([items[0].id]);
  });

  it("a pattern spread over two parts cannot survive them moving apart: it is dissolved, and counted", () => {
    const doc = new CADDocument({ width: 2000, height: 2000 });
    const a = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 200, y: 200 }));
    // A pattern OF parts: the copy is a second, separate panel.
    const pat = createLinearPattern(doc, [a.id], {
      countX: 2,
      countY: 1,
      spacingX: 400,
      spacingY: 0,
    });
    const copyId = pat.instanceIds[0][0];
    const { report } = renest(doc);
    expect(report.removedPatterns).toBe(1);
    expect(doc.patterns).toEqual([]);
    // The geometry itself stays: dissolving forgets the link, not the panel.
    expect(doc.entities.some((e) => e.id === copyId)).toBe(true);
  });
});
