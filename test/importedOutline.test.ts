// @vitest-environment happy-dom
/**
 * An imported outline stays one outline when it is dimensioned.
 *
 * v3 benchmark job 9: a DXF part of separate lines, one slot dimensioned to the
 * plywood on hand. Only the dimensioned line moved, which left 0.15 mm gaps no
 * one could see. Profile (outside) then read the outline as an open line and cut
 * to the LEFT of it, 1.5 mm inside the part all round, and pre-flight was clean.
 *
 * Two halves, both here: the import joins the corners so the gap never opens,
 * and a gap from anywhere else (a file from before, lines drawn close, "Keep
 * as-is") is named before it is cut.
 */
import { afterEach, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { buildLintContext, lintDocumentFast, outlineGapFinding } from "../src/cam/lint";
import { collectClosedLoops, nearlyClosedOutlines } from "../src/cam/loops";
import { programCutBounds } from "../src/cam/tileClip";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { joinImportedCorners } from "../src/io/dxfRepair";
import { ProjectManager } from "../src/io/projectManager";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  type Entity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { solve } from "../src/solver/solver";
import { closeAllModals } from "../src/ui/modal";

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

/** A 300 × 200 part with an 18 mm slot in its top edge, 60 deep. */
const PART: Vec2[] = [
  { x: 0, y: 0 },
  { x: 300, y: 0 },
  { x: 300, y: 200 },
  { x: 159, y: 200 },
  { x: 159, y: 140 },
  { x: 141, y: 140 },
  { x: 141, y: 200 },
  { x: 0, y: 200 },
];
/** Which of PART's sides are the slot's two walls. */
const RIGHT_WALL = 3;
const LEFT_WALL = 5;

function dxf(pts: Vec2[]): string {
  const out = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC"];
  out.push("0", "SECTION", "2", "ENTITIES");
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    out.push("0", "LINE", "8", "CUT", "10", `${p.x}`, "20", `${p.y}`, "11", `${q.x}`, "21", `${q.y}`);
  });
  out.push("0", "ENDSEC", "0", "EOF");
  return out.join("\n");
}

function project(): { doc: CADDocument; pm: ProjectManager } {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  doc.stockThickness = 17.6;
  const pm = new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
  return { doc, pm };
}

async function imported(): Promise<CADDocument> {
  const { doc, pm } = project();
  await pm.dxfImport(new File([dxf(PART)], "part.dxf"));
  return doc;
}

const linesOf = (doc: CADDocument) =>
  doc.entities.filter((e): e is LineEntity => e instanceof LineEntity);

/** Dimension the slot to 17.7 mm across its walls, as clicking them does. */
function dimensionSlot(doc: CADDocument): void {
  const lines = linesOf(doc);
  doc.dimensions.push(
    makeDimension("line-distance", {
      entities: [lines[RIGHT_WALL].id, lines[LEFT_WALL].id],
      value: 17.7,
      offset: 0,
    }),
  );
  solve(doc);
}

const profile = (ents: Entity[], over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    ...DEFAULTS,
    id: "op1",
    name: "Cut out",
    type: "profile",
    side: "outside",
    toolType: "end-mill",
    diameter: 3,
    depth: -3,
    entityIds: ents.map((e) => e.id),
    ...over,
  }) as CAMOperation;

const gaps = (doc: CADDocument) =>
  lintDocumentFast(buildLintContext(doc)).filter((f) => f.code === "outline-gap");

/** The cutter's reach in world X, from the posted program. */
function cutX(doc: CADDocument): { min: number; max: number } {
  const b = programCutBounds(parseProgram(generateGCode(doc.operations, doc)))!;
  return { min: b.min.x, max: b.max.x };
}

describe("a dimension on an imported outline", () => {
  it("takes the neighbouring lines with it, and the cut stays outside the part", async () => {
    const doc = await imported();
    expect(linesOf(doc)).toHaveLength(PART.length); // control: it really is loose lines
    dimensionSlot(doc);
    const [r, l] = [linesOf(doc)[RIGHT_WALL], linesOf(doc)[LEFT_WALL]];
    expect(r.a.x - l.a.x).toBeCloseTo(17.7, 3);
    expect(collectClosedLoops(doc.entities)).toHaveLength(1);
    doc.operations = [profile(linesOf(doc))];
    const x = cutX(doc);
    expect(x.min).toBeCloseTo(-1.5, 1);
    expect(x.max).toBeCloseTo(301.5, 1);
    expect(gaps(doc)).toHaveLength(0);
  });

  it("control: without the joins the outline opens and pre-flight names it", async () => {
    const doc = await imported();
    doc.constraints = [];
    dimensionSlot(doc);
    expect(collectClosedLoops(doc.entities)).toHaveLength(0);
    doc.operations = [profile(linesOf(doc))];
    // The benchmark's cut: inside the part on both sides.
    const x = cutX(doc);
    expect(x.min).toBeGreaterThan(1);
    expect(x.max).toBeLessThan(299);
    const f = gaps(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("error");
    expect(f[0].opId).toBe("op1");
    expect(f[0].params).toMatchObject({ name: "Cut out", count: 1 });
    // What the dialog shows before Apply is the same finding.
    expect(outlineGapFinding(doc, doc.operations[0])?.message).toBe(f[0].message);
  });
});

describe("joinImportedCorners", () => {
  it("joins lines, arcs and open polylines where they already meet", () => {
    const line = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 });
    const arc = new ArcEntity({ x: 10, y: 5 }, 5, -Math.PI / 2, Math.PI / 2);
    const poly = new PolylineEntity(
      [
        { x: 10, y: 10 },
        { x: 0, y: 10 },
        { x: 0, y: 0 },
      ],
      false,
    );
    const joins = joinImportedCorners([line, arc, poly]);
    expect(joins.map((c) => c.type)).toEqual(["coincident", "coincident", "coincident"]);
    // Every key names a real point, and the two it ties are the same place.
    const at = (ref: { entityId: string; key: string }) =>
      [line, arc, poly].find((e) => e.id === ref.entityId)!.getPoint(ref.key);
    for (const c of joins) {
      const [p, q] = c.points.map(at);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(1e-6);
    }
  });

  it("joins curves too, single and chained", () => {
    const line = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 });
    const curve = new BezierEntity({ x: 10, y: 0 }, { x: 14, y: 2 }, { x: 14, y: 8 }, { x: 10, y: 10 });
    const at = (x: number, y: number) => ({ x, y });
    const chain = new PolyBezierEntity([
      bezierNode("a", at(10, 10)),
      bezierNode("b", at(5, 12)),
      bezierNode("c", at(0, 0)),
    ]);
    const all = [line, curve, chain];
    const joins = joinImportedCorners(all);
    expect(joins).toHaveLength(3);
    for (const c of joins) {
      const [p, q] = c.points.map((r) => all.find((e) => e.id === r.entityId)!.getPoint(r.key));
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(1e-6);
    }
  });

  it("an SVG path with an arc in it arrives joined", async () => {
    const { doc, pm } = project();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">' +
      '<path d="M10 10 H80 A10 10 0 0 1 90 20 V50 H10 Z"/></svg>';
    await pm.svgImport(new File([svg], "part.svg"));
    expect(doc.entities.filter((e) => e instanceof ArcEntity)).toHaveLength(1); // control: in pieces
    expect(doc.constraints.map((c) => c.type)).toEqual(Array(3).fill("coincident"));
    expect(collectClosedLoops(doc.entities)).toHaveLength(1);
  });

  it("leaves a gap the user kept as it is", () => {
    const a = new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 });
    const b = new LineEntity({ x: 10.02, y: 0 }, { x: 10, y: 10 });
    expect(joinImportedCorners([a, b])).toHaveLength(0);
  });

  it("holds a corner of three lines with two joins, not three", () => {
    const from = { x: 5, y: 5 };
    const spokes = [0, 1, 2].map((k) => new LineEntity(from, { x: 20 * k, y: 40 }));
    expect(joinImportedCorners(spokes)).toHaveLength(2);
  });
});

describe("nearlyClosedOutlines", () => {
  /** PART as lines, with side `i` slid by (dx, dy). */
  const shifted = (i: number, dx: number, dy: number) => {
    const lines = PART.map((p, k) => new LineEntity(p, PART[(k + 1) % PART.length]));
    lines[i].translate({ x: dx, y: dy });
    return lines;
  };

  it("finds the outline and the lines beside its gaps", () => {
    const lines = shifted(LEFT_WALL, 0.15, 0);
    const [f, ...rest] = nearlyClosedOutlines(lines, 3);
    expect(rest).toHaveLength(0);
    expect(f.gap).toBeCloseTo(0.15, 6);
    expect(new Set(f.gapIds)).toEqual(
      new Set([lines[LEFT_WALL - 1].id, lines[LEFT_WALL].id, lines[LEFT_WALL + 1].id]),
    );
  });

  it("says nothing about a closed outline, or one with a real opening", () => {
    expect(nearlyClosedOutlines(shifted(0, 0, 0), 3)).toHaveLength(0);
    expect(nearlyClosedOutlines(shifted(0, 0, 0).slice(1), 3)).toHaveLength(0);
  });

  it("does not take hatch lines for a shape, though their ends are near each other", () => {
    const hatch = Array.from(
      { length: 20 },
      (_, i) => new LineEntity({ x: 0, y: 3 * i }, { x: 60, y: 3 * i }),
    );
    expect(nearlyClosedOutlines(hatch, 6)).toHaveLength(0);
  });

  it("one polyline that stops just short of its own start counts", () => {
    const pts = [...PART, { x: 0, y: 0.4 }];
    expect(nearlyClosedOutlines([new PolylineEntity(pts, false)], 3)).toHaveLength(1);
  });
});

describe("what the gap finding says for other cuts", () => {
  const gappy = () => {
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    const lines = PART.map((p, k) => doc.add(new LineEntity(p, PART[(k + 1) % PART.length])));
    lines[LEFT_WALL].translate({ x: 0.15, y: 0 });
    return { doc, lines };
  };

  it("a pocket leaves the shape out: a warning, not an error", () => {
    const { doc, lines } = gappy();
    doc.operations = [profile(lines, { type: "pocket", side: undefined })];
    const f = gaps(doc);
    expect(f.map((x) => x.severity)).toEqual(["warning"]);
    expect(f[0].message).toContain("left out");
  });

  it("on the line cuts where it was drawn, so there is nothing to say", () => {
    const { doc, lines } = gappy();
    doc.operations = [profile(lines, { side: "on" })];
    expect(gaps(doc)).toHaveLength(0);
  });

  it("a line that is meant to be open is left alone", () => {
    const { doc, lines } = gappy();
    doc.operations = [profile(lines.slice(0, 3))];
    expect(gaps(doc)).toHaveLength(0);
  });
});
