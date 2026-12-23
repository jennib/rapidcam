/**
 * Re-nesting a 4×8 layout onto a smaller sheet, end to end on a real document.
 *
 * The oracle for "the kerf was respected" is NOT the nest engine's own check:
 * it is the profile-collision pre-flight (issue #27), which knows nothing about
 * nesting and measures the cutter's actual reach. A control test proves that
 * oracle sees a nest at all — packed tighter than the bit, it fires.
 */
import { describe, expect, it } from "vitest";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { nestParts } from "../src/cam/nest/nestEngine";
import {
  applyNest,
  defaultSpacing,
  nestItemsOf,
  partsMovedRigidly,
  scanParts,
  type SheetLayout,
} from "../src/cam/nest/nestDoc";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { collectClosedLoops } from "../src/cam/loops";
import { resolveRegion } from "../src/cam/regions";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { programCutBounds } from "../src/cam/tileClip";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { setNestSheets, sheetDocument, sheetRects } from "../src/cam/nest/nestSheets";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { solve } from "../src/solver/solver";

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    ...DEFAULTS,
    id: `op-${over.name}`,
    side: "outside",
    diameter: 6.35,
    depth: -18,
    ...over,
  }) as CAMOperation;

/** A 4×8 nest as it might arrive from someone else's file. */
function fourByEight() {
  const doc = new CADDocument({ width: 1300, height: 2500 });
  doc.stockThickness = 18;
  doc.stockRect = { x: 0, y: 0, width: 1220, height: 2440 };
  const sheet = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 1220, y: 2440 }));
  const outlines: string[] = [];
  const holes: string[] = [];
  const holeOf = new Map<string, string>();
  for (let k = 0; k < 6; k++) {
    const x = 20 + (k % 2) * 310;
    const y = 20 + Math.floor(k / 2) * 510;
    const r = doc.add(new RectEntity({ x, y }, { x: x + 300, y: y + 500 }));
    const c = doc.add(new CircleEntity({ x: x + 150, y: y + 250 }, 30));
    outlines.push(r.id);
    holes.push(c.id);
    holeOf.set(c.id, r.id);
  }
  // A long rail drawn with the line tool's constraints: 900 long, so on a
  // 600-wide sheet it only fits standing up — and its "horizontal" lines
  // become vertical.
  const [x0, y0, x1, y1] = [20, 1580, 920, 1780];
  const pts = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  const rail = pts.map((p, i) => doc.add(new LineEntity({ ...p }, { ...pts[(i + 1) % 4] })));
  for (let i = 0; i < 4; i++) {
    doc.constraints.push(
      makeConstraint("coincident", {
        points: [
          { entityId: rail[i].id, key: "b" },
          { entityId: rail[(i + 1) % 4].id, key: "a" },
        ],
      }),
    );
  }
  doc.constraints.push(makeConstraint("horizontal", { entities: [rail[0].id] }));
  doc.constraints.push(makeConstraint("vertical", { entities: [rail[1].id] }));
  doc.constraints.push(makeConstraint("horizontal", { entities: [rail[2].id] }));
  doc.constraints.push(makeConstraint("vertical", { entities: [rail[3].id] }));
  outlines.push(...rail.map((l) => l.id));
  const ell = doc.add(
    new PolylineEntity(
      [
        { x: 700, y: 400 },
        { x: 1100, y: 400 },
        { x: 1100, y: 500 },
        { x: 800, y: 500 },
        { x: 800, y: 900 },
        { x: 700, y: 900 },
      ],
      true,
    ),
  );
  outlines.push(ell.id);
  const stray = doc.add(new PointEntity({ x: 1180, y: 2400 }));
  doc.operations.push(op({ name: "holes", type: "profile", side: "inside", entityIds: holes }));
  doc.operations.push(op({ name: "cutout", type: "profile", entityIds: outlines }));
  return { doc, sheet, holeOf, rail, ell, stray };
}

const collisions = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "profile-collision");

const layout: SheetLayout = { origin: { x: 0, y: 0 }, sheetW: 600, sheetH: 1200, gap: 50 };

function renest(doc: CADDocument, spacing: number, at: SheetLayout = layout) {
  const scan = scanParts(doc);
  const opts = { sheetW: 600, sheetH: 1200, spacing, margin: 10, rotations: [0, 90, 180, 270] };
  const res = nestParts(nestItemsOf(scan, doc), opts);
  const report = applyNest(doc, scan, res.placements, at);
  solve(doc);
  return { scan, res, report, opts };
}

describe("scanParts", () => {
  it("finds each part with what is inside it, and leaves the old sheet and strays alone", () => {
    const { doc, sheet, holeOf, rail, stray } = fourByEight();
    const scan = scanParts(doc);
    expect(scan.parts).toHaveLength(8);
    expect(scan.sheetOutline).toEqual([sheet.id]);
    expect(scan.loose).toEqual([stray.id]);
    for (const [hole, outline] of holeOf) {
      const part = scan.parts.find((p) => p.entityIds.includes(outline))!;
      expect(part.entityIds).toContain(hole);
      expect(part.shape.holes).toHaveLength(1);
    }
    const railPart = scan.parts.find((p) => p.entityIds.includes(rail[0].id))!;
    expect(new Set(railPart.entityIds)).toEqual(new Set(rail.map((l) => l.id)));
  });

  it("only the selected outlines when there is a selection — but with their insides", () => {
    const { doc, holeOf } = fourByEight();
    const [hole, outline] = [...holeOf][0];
    const scan = scanParts(doc, new Set([outline]));
    expect(scan.parts).toHaveLength(1);
    expect(scan.parts[0].entityIds.sort()).toEqual([hole, outline].sort());
  });
});

describe("applyNest", () => {
  it("defaults the gap to the bit plus the finish allowance it actually cuts", () => {
    const { doc } = fourByEight();
    // A new toolpath stores 0.2mm with the finishing pass OFF. That is not cut,
    // so the gap is the bit alone: one cut, so neighbours share a cut line.
    // Read raw, it spaced parts 0.2mm too wide, so the two cuts overlapped
    // instead of sharing a line.
    expect(defaultSpacing(doc)).toBeCloseTo(6.35, 6);
    for (const o of doc.operations) o.finishPass = true;
    expect(defaultSpacing(doc)).toBeCloseTo(6.35 + DEFAULTS.finishAllowance!, 6);
    expect(defaultSpacing(new CADDocument({ width: 100, height: 100 }))).toBe(6.35);
  });

  it("moves 4×8 parts onto 600×1200 sheets with the kerf between them, holes and all", () => {
    const { doc, holeOf, rail } = fourByEight();
    expect(collisions(doc)).toHaveLength(0);
    const { res, report } = renest(doc, defaultSpacing(doc));
    expect(res.tooBig).toEqual([]);
    expect(res.sheets).toBeGreaterThan(1);
    expect(report.removedConstraints).toBe(0);
    expect(partsMovedRigidly(doc, report.expected)).toBe(true);
    // Independent oracle: the cutter's real reach clears every neighbour.
    expect(collisions(doc)).toHaveLength(0);
    // Every hole still sits in its own part.
    for (const [hole, outline] of holeOf) {
      const c = doc.entities.find((e) => e.id === hole)! as CircleEntity;
      const b = doc.entities.find((e) => e.id === outline)!.bounds();
      expect(c.center.x).toBeGreaterThan(b.min.x);
      expect(c.center.x).toBeLessThan(b.max.x);
      expect(c.center.y).toBeGreaterThan(b.min.y);
      expect(c.center.y).toBeLessThan(b.max.y);
    }
    // The rail stood up, and its constraints turned with it rather than the
    // solver flattening it back.
    const l0 = doc.entities.find((e) => e.id === rail[0].id) as LineEntity;
    expect(Math.abs(l0.a.x - l0.b.x)).toBeLessThan(1e-6);
    expect(Math.abs(l0.a.y - l0.b.y)).toBeCloseTo(900, 6);
    expect(doc.constraints.find((c) => c.entities[0] === rail[0].id)!.type).toBe("vertical");
  });

  it("at its own default gap, the nest is one cut apart: pre-flight's 'nearly shared' warning stays quiet", () => {
    // The grid packer only promises AT LEAST the gap, and used to land about a
    // cell over it — 6.35 asked, 7.2 cut — which pre-flight rightly reads as
    // two passes down one strip, and answered "set the gap to 6.35mm": the
    // value already set. The parts must end up sharing the cut line.
    const { doc } = fourByEight();
    renest(doc, defaultSpacing(doc));
    expect(collisions(doc)).toHaveLength(0);
    const nearly = lintGCode("", buildLintContext(doc)).filter(
      (f) => f.code === "profile-gap-nearly-shared",
    );
    expect(nearly.map((f) => f.message)).toEqual([]);
  });

  it("control: nested tighter than the bit, the same oracle fires", () => {
    const { doc } = fourByEight();
    renest(doc, 2);
    expect(collisions(doc).length).toBeGreaterThan(0);
  });

  it("a pocket named by the old sheet's border still resolves on its new sheet", () => {
    const { doc, sheet, ell } = fourByEight();
    // What picking the L's face inside a 4×8 border records: both loops.
    doc.operations.push(
      op({
        name: "pocket",
        type: "pocket",
        entityIds: [],
        regions: [{ containingLoops: [[sheet.id], [ell.id]] }],
      }),
    );
    const before = resolveRegion(
      doc.operations.at(-1)!.regions![0],
      collectClosedLoops(doc.entities),
    )!;
    // Sheets laid out clear of the old border, so the L is certainly outside it.
    const { report } = renest(doc, defaultSpacing(doc), { ...layout, origin: { x: 1400, y: 0 } });
    expect(report.regionsFixed).toBe(1);
    const after = resolveRegion(
      doc.operations.at(-1)!.regions![0],
      collectClosedLoops(doc.entities),
    );
    expect(after).not.toBeNull();
    const area = (pts: { x: number; y: number }[]) =>
      Math.abs(
        pts.reduce(
          (a, p, i) => a + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y,
          0,
        ) / 2,
      );
    expect(area(after!.outer)).toBeCloseTo(area(before.outer), 3);
  });

  it("removes a constraint that ties two parts together, and says so", () => {
    const { doc, rail, ell } = fourByEight();
    doc.constraints.push(
      makeConstraint("coincident", {
        points: [
          { entityId: rail[0].id, key: "a" },
          { entityId: ell.id, key: "v0" },
        ],
      }),
    );
    const before = doc.constraints.length;
    const { report } = renest(doc, defaultSpacing(doc));
    expect(report.removedConstraints).toBe(1);
    expect(doc.constraints).toHaveLength(before - 1);
    expect(partsMovedRigidly(doc, report.expected)).toBe(true);
  });
});

describe("nested sheets", () => {
  function nested() {
    const f = fourByEight();
    const { res } = renest(f.doc, defaultSpacing(f.doc));
    setNestSheets(f.doc, layout, res.sheets);
    return { ...f, res };
  }

  it("records the sheets, and a save/load round trip keeps them", () => {
    const { doc, res } = nested();
    expect(doc.stockRect).toEqual({ x: 0, y: 0, width: 600, height: 1200 });
    expect(doc.nestSheets).toEqual({ count: res.sheets, gap: 50 });
    expect(sheetRects(doc)[1]).toMatchObject({ x: 650, y: 0, width: 600, height: 1200 });
    const back = new CADDocument({ width: 10, height: 10 });
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "t"))));
    expect(back.nestSheets).toEqual(doc.nestSheets);
  });

  it("cuts each sheet as its own program, zeroed on its own corner, every part exactly once", () => {
    const { doc, res } = nested();
    const cutOnce = new Map<string, number>();
    for (let k = 0; k < res.sheets; k++) {
      const sheet = sheetDocument(doc, k);
      for (const op of sheet.operations)
        for (const id of op.entityIds) cutOnce.set(id, (cutOnce.get(id) ?? 0) + 1);
      const b = programCutBounds(parseProgram(generateGCode(sheet.operations, sheet)))!;
      // Inside this sheet, measured from its own lower-left: the cutter may run
      // one radius past a part, never past the sheet.
      expect(b.min.x).toBeGreaterThanOrEqual(0);
      expect(b.min.y).toBeGreaterThanOrEqual(0);
      expect(b.max.x).toBeLessThanOrEqual(600);
      expect(b.max.y).toBeLessThanOrEqual(1200);
      expect(collisions(sheet)).toHaveLength(0);
    }
    const targets = new Set(doc.operations.flatMap((op) => op.entityIds));
    expect([...cutOnce.keys()].sort()).toEqual([...targets].sort());
    expect([...cutOnce.values()].every((n) => n === 1)).toBe(true);
  });
});
