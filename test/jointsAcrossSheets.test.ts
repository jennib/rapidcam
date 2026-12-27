/**
 * Two finger-jointed panels nested on two sheets: each sheet's program cuts its panel with
 * its fingers. The program is written by a worker from the sheet sent to it as a file, and a
 * joint with one panel missing is dropped on opening, so the edge came out plain.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { partDocument, sheetDocument } from "../src/cam/nest/nestSheets";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";

const T = 6;

function job() {
  const doc = new CADDocument({ width: 1000, height: 300 });
  doc.stockThickness = T;
  doc.stockRect = { x: 0, y: 0, width: 300, height: 300 };
  doc.nestSheets = { count: 2, gap: 50 };
  const a = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 120, y: 141.6 })) as RectEntity;
  const b = doc.add(new RectEntity({ x: 400, y: 60 }, { x: 460, y: 161.6 })) as RectEntity;
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("in", T),
    depthFromSheet: true,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  expect([...doc.fingerJointProblems], "control: the joint is drawn").toEqual([]);
  doc.operations = [
    {
      ...(DEFAULTS as unknown as CAMOperation),
      id: "cut",
      name: "Cut out",
      type: "profile",
      side: "outside",
      entityIds: [a.id, b.id],
      diameter: 3.175,
      depth: -T,
      stepdown: T,
    },
  ];
  return { doc, a, b };
}

/** What the G-code worker works from: the document as a file, opened again. */
function inWorker(doc: CADDocument): CADDocument {
  const copy = new CADDocument({ width: 10, height: 10 });
  applyFile(copy, parseRcam(JSON.stringify(serializeDoc(doc, "sheet"))));
  return copy;
}
const outline = (doc: CADDocument, id: string) =>
  (doc.entities.find((e) => e.id === id) as RectEntity).outlinePoints(0.01);

describe("a joint whose panels are on different sheets", () => {
  for (const k of [0, 1])
    test(`sheet ${k + 1} cuts its panel as it is drawn`, () => {
      const { doc, a, b } = job();
      const mine = k === 0 ? a : b;
      const other = k === 0 ? b : a;
      const plain = mine.corners().length;
      const sheet = inWorker(sheetDocument(doc, k));
      expect(outline(doc, mine.id).length, "control").toBeGreaterThan(plain);
      expect(outline(sheet, mine.id)).toEqual(outline(doc, mine.id));
      expect(sheet.operations[0].entityIds).toEqual([mine.id]);
      // The other panel is there for the joint alone. Nothing cuts it, or says it is not cut.
      const gcode = generateGCode(sheet.operations, sheet);
      const alone = sheetDocument(doc, k);
      alone.entities = alone.entities.filter((e) => e.id !== other.id);
      expect(gcode).toBe(generateGCode(alone.operations, alone));
      const said = lintGCode(gcode, buildLintContext(sheet)).flatMap((f) => f.entityIds ?? []);
      expect(said).not.toContain(other.id);
    });

  test("one part cut again keeps its fingers too", () => {
    const { doc, a } = job();
    const one = inWorker(partDocument(doc, { entityIds: [a.id], outline: [a.corners()] }, 10));
    expect(outline(one, a.id)).toEqual(outline(doc, a.id));
  });

  test("on a board of another thickness the joint is as deep as it is drawn", () => {
    const { doc, b } = job();
    doc.nestSheets = null;
    doc.boards = [{ id: "thin", x: 350, y: 0, width: 300, height: 300, thickness: 3 }] as never;
    const sheet = inWorker(sheetDocument(doc, 1));
    expect(sheet.stockThickness, "control").toBe(3);
    expect(outline(sheet, b.id)).toEqual(outline(doc, b.id));
  });

  test("the drawing is not touched", () => {
    const { doc } = job();
    const before = JSON.stringify(doc.snapshot());
    sheetDocument(doc, 0);
    expect(JSON.stringify(doc.snapshot())).toBe(before);
  });
});
