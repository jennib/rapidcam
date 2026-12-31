/**
 * A toolpath on a pattern cuts every copy: it is given one hole and follows the
 * rest while the pattern lasts. Nest ends a pattern whose copies land in
 * different parts, and a sheet is a drawing without the pattern's other copies,
 * so in both the toolpath used to be left holding one shape. The others were
 * not cut, and nothing said so.
 *
 * The oracle is the G-code: how many places the bit goes down.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { applyNest, nestItemsOf, scanParts, type SheetLayout } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { setNestSheets, sheetDocument } from "../src/cam/nest/nestSheets";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({ ...DEFAULTS, id: `op-${over.name}`, side: "outside", diameter: 6, depth: -18, ...over }) as CAMOperation;

/** Four panels, one drawn and three copied, and a hole in each made the same way. */
function patterned(followPattern?: boolean) {
  const doc = new CADDocument({ width: 2000, height: 1000 });
  doc.stockThickness = 18;
  doc.stockRect = { x: 0, y: 0, width: 1800, height: 500 };
  const panel = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 320, y: 420 }));
  const hole = doc.add(new CircleEntity({ x: 170, y: 220 }, 3));
  for (const e of [panel, hole])
    createLinearPattern(doc, [e.id], { countX: 4, countY: 1, spacingX: 330, spacingY: 0 });
  doc.operations = [
    op({ name: "holes", type: "drill", entityIds: [hole.id], followPattern }),
    op({ name: "cutout", type: "profile", entityIds: [panel.id] }),
  ];
  return doc;
}

const layout: SheetLayout = { origin: { x: 0, y: 0 }, sheetW: 700, sheetH: 450, gap: 50 };

function renest(doc: CADDocument): number {
  const scan = scanParts(doc);
  const items = nestItemsOf(scan, doc);
  const res = nestParts(items, { sheetW: 700, sheetH: 450, spacing: 7, margin: 10, rotations: [0] });
  applyNest(doc, scan, res.placements, layout);
  setNestSheets(doc, layout, res.sheets);
  return res.sheets;
}

/** How many separate places the program drills, or laps. */
function places(doc: CADDocument, name: string): number {
  const ops = doc.operations.filter((o) => o.name === name);
  if (ops.length === 0) return 0;
  const at = new Set<string>();
  let x = "";
  let y = "";
  for (const line of generateGCode(ops, doc).split("\n")) {
    x = /X(-?[\d.]+)/.exec(line)?.[1] ?? x;
    y = /Y(-?[\d.]+)/.exec(line)?.[1] ?? y;
    if (/Z-/.test(line)) at.add(`${x},${y}`);
  }
  return at.size;
}

describe("a toolpath that follows a pattern, once the parts are nested", () => {
  it("control: drills all four before", () => {
    expect(places(patterned(), "holes")).toBe(4);
    expect(places(patterned(false), "holes")).toBe(1);
  });

  it("still drills all four on the nested sheets, two to a sheet", () => {
    const doc = patterned();
    expect(renest(doc)).toBe(2);
    expect([0, 1].map((k) => places(sheetDocument(doc, k), "holes"))).toEqual([2, 2]);
    expect([0, 1].map((k) => sheetDocument(doc, k).operations.length)).toEqual([2, 2]);
  });

  it("deleting the master hole removes linked drilling but keeps the panels", () => {
    const doc = patterned();
    const first = doc.operations[0].entityIds[0];
    const before = places(doc, "cutout");
    doc.entities = doc.entities.filter((e) => e.id !== first);
    doc.pruneReferences();
    expect(doc.patterns, "control: that pattern is gone").toHaveLength(1);
    expect(places(doc, "holes")).toBe(0);
    expect(places(doc, "cutout")).toBe(before);
  });

  it("and still only the one when it was told not to follow", () => {
    const doc = patterned(false);
    renest(doc);
    expect([0, 1].reduce((n, k) => n + places(sheetDocument(doc, k), "holes"), 0)).toBe(1);
  });
});
