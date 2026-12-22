/**
 * Tabs keep off finger joints, in the posted program AND in the 3-D preview.
 *
 * Spaced evenly round an outline, a tab on a finger-jointed panel lands on a
 * joint face (sanded off a mating surface) or across an inside corner of the
 * comb, where the cutter splits it into two scraps holding nothing. The bundled
 * drawer only dodged that by a lucky choice of count and width at its shipped
 * sizes; these tests resize it and vary the tabs, which is where it broke.
 *
 * The convention (Vectric, Fusion): tabs go where they are cheap to clean up.
 * On a jointed panel that is the edges with no joint — a drawer wall's open top.
 * A panel jointed all round (the drawer bottom) has no such edge; its tabs then
 * each sit on one straight run, never across a corner.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkProgram, tabMismatch } from "../src/cam/drawingCheck";
import { generateGCode } from "../src/cam/gcode";
import { type RasterEventSpec, rasterizeStock } from "../src/cam/stockRasterizer";
import { planTabs } from "../src/cam/tabs";
import type { CAMOperation } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { applyFile } from "../src/io/fileio";
import { builtinContext, CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { evaluateAll } from "../src/model/variables";
import { solve } from "../src/solver/solver";
import { bridges, mid, programMoves, type Seg } from "./helpers/tabBridges";

const IN = 25.4;
const WALLS = ["ent-front", "ent-back", "ent-left", "ent-right"];

/** The five panels (every document also carries a hidden origin point). */
const panels = (doc: CADDocument): RectEntity[] =>
  doc.entities.filter((e): e is RectEntity => e instanceof RectEntity);

function load(size?: { boxW?: number; boxD?: number; boxH?: number }): CADDocument {
  const f = JSON.parse(readFileSync("examples/finger-joint-drawer.rcam", "utf8"));
  const doc = new CADDocument({ width: 10, height: 10 }, "mm");
  applyFile(doc, f);
  for (const [name, inches] of Object.entries(size ?? {})) {
    doc.variables.find((v) => v.name === name)!.expr = String(inches);
  }
  evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);
  solve(doc);
  doc.syncJoints();
  return doc;
}

function withTabs(doc: CADDocument, count: number, widthIn: number): CAMOperation {
  const op = doc.operations.find((o) => o.id === "op-cut-panels")!;
  op.tabs = { ...op.tabs!, enabled: true, count, width: widthIn * IN };
  return op;
}

function tabZ(doc: CADDocument, op: CAMOperation): number {
  return planTabs(op.tabs, op.depth, doc.stockThickness).floorZ;
}

/** The panel whose outline the point is nearest. */
function ownerOf(doc: CADDocument, p: Vec2): RectEntity {
  let best: RectEntity | null = null;
  let bestD = Infinity;
  for (const e of panels(doc)) {
    const d = e.distanceTo(p);
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best!;
}

/** Every tab bridge sits on a wall's open top edge, or (on the bottom) on one straight run. */
function expectTabsOffJoints(doc: CADDocument, tabs: Seg[], op: CAMOperation) {
  const toolR = op.diameter / 2;
  const T = doc.stockThickness;
  for (const t of tabs) {
    const p = mid(t);
    const panel = ownerOf(doc, p);
    const c = panel.corners();
    if (WALLS.includes(panel.id)) {
      const top = c[3].y;
      const where = `${panel.name} tab at (${(p.x / IN).toFixed(2)}, ${(p.y / IN).toFixed(2)}) in`;
      expect(Math.abs(t.a.y - (top + toolR)), where).toBeLessThan(0.01);
      expect(Math.abs(t.b.y - (top + toolR)), where).toBeLessThan(0.01);
      for (const x of [t.a.x, t.b.x]) {
        expect(x, where).toBeGreaterThan(c[0].x + T + toolR);
        expect(x, where).toBeLessThan(c[1].x - T - toolR);
      }
    } else {
      // The bottom is jointed all round: its tabs ride the outermost line of
      // the comb (the drawn edge, a tool radius out) — never down in a slot,
      // whose floor a wall's finger has to seat against.
      const drawn = Math.min(
        ...[0, 1, 2, 3].map((i) => {
          const a = c[i];
          const b = c[(i + 1) % 4];
          return Math.abs(a.x === b.x ? p.x - a.x : p.y - a.y);
        }),
      );
      // 0.02 mm: the program writes three decimals.
      const where = `${panel.name} tab at (${(p.x / IN).toFixed(2)}, ${(p.y / IN).toFixed(2)}) in`;
      expect(Math.abs(drawn - toolR), where).toBeLessThan(0.02);
    }
  }
}

describe("tabs on a finger-jointed panel keep off the joints", () => {
  // Each count/width pair is one a user could pick; 0.4 in straddled a corner
  // at the shipped size, and the resize moves every joint.
  const sizes = [
    { label: "as shipped", size: undefined },
    { label: "resized to 15 wide × 7 tall", size: { boxW: 15, boxH: 7 } },
  ];
  const tabSets = [
    [4, 0.5],
    [4, 0.4],
    [3, 0.6],
    [6, 0.5],
  ] as const;

  // Reading the posted program is cheap, so every size and setting is checked.
  for (const { label, size } of sizes) {
    it(`${label}: every tab is one straight bridge, and none is on a joint`, () => {
      const doc = load(size);
      for (const [count, width] of tabSets) {
        const op = withTabs(doc, count, width);
        const gcode = generateGCode([op], doc, { postProcessor: "grbl" });
        const tabs = bridges(programMoves(doc, gcode), tabZ(doc, op));
        // One bridge per tab per panel: a tab split by a corner would be two moves.
        expect(tabs, `${count} tabs at ${width} in`).toHaveLength(count * panels(doc).length);
        expectTabsOffJoints(doc, tabs, op);
      }
    });
  }

  // The cut oracle simulates the whole sheet (seconds each), so it runs on two
  // settings that each left a tab cut in two before tabs kept off joints.
  for (const [label, size, count, width] of [
    ["as shipped", undefined, 4, 0.4],
    ["resized to 15 wide × 7 tall", { boxW: 15, boxH: 7 }, 6, 0.5],
  ] as const) {
    it(`${label}, ${count} tabs at ${width} in: the cut oracle finds every tab standing`, () => {
      const doc = load(size);
      const op = withTabs(doc, count, width);
      const [report] = checkProgram(doc, generateGCode([op], doc, { postProcessor: "grbl" }), [op]);
      expect(report.status).toBe("checked");
      expect(tabMismatch(report), JSON.stringify(report.tabs)).toBe(false);
    });
  }

  it("the 3-D preview leaves the same bridges the program does, after a resize", () => {
    const doc = load({ boxW: 15, boxH: 7 });
    const op = withTabs(doc, 4, 0.4);
    const posted = bridges(programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" })), tabZ(doc, op));

    const rec: RasterEventSpec[] = [];
    rasterizeStock([op], doc, rec);
    const stockT = doc.stockThickness;
    const sweeps: Seg[] = rec
      .filter((s): s is Extract<RasterEventSpec, { kind: "sweep" }> => s.kind === "sweep")
      .map((s) => ({ a: { x: s.x0, y: s.y0 }, b: { x: s.x1, y: s.y1 }, z: s.tip - stockT }));
    const previewed = bridges(sweeps, tabZ(doc, op));

    // Instrument check: the preview recorded bridges at all.
    expect(previewed.length).toBe(4 * panels(doc).length);
    const key = (s: Seg) =>
      [mid(s).x, mid(s).y].map((v) => v.toFixed(1)).join(",");
    expect(previewed.map(key).sort()).toEqual(posted.map(key).sort());
    expectTabsOffJoints(doc, previewed, op);
  });

  it("CONTROL: a panel with no joints keeps its evenly spaced tabs", () => {
    const doc = load();
    for (const j of [...doc.fingerJoints]) doc.fingerJoints.splice(doc.fingerJoints.indexOf(j), 1);
    doc.syncJoints();
    const op = withTabs(doc, 4, 0.5);
    const tabs = bridges(
      programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" })),
      tabZ(doc, op),
    );
    // Even spacing round a wall puts tabs on its sides and bottom too — the
    // behaviour every unjointed file has always had, and keeps.
    const front = doc.entities.find((e) => e.id === "ent-front") as RectEntity;
    const top = front.corners()[3].y + op.diameter / 2;
    const onFront = tabs.filter((t) => ownerOf(doc, mid(t)).id === "ent-front");
    expect(onFront).toHaveLength(4);
    expect(onFront.filter((t) => Math.abs(mid(t).y - top) > 0.01).length).toBeGreaterThan(0);
  });
});
