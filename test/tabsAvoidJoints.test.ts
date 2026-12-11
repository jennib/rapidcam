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
import { builtinContext, CADDocument, resolveOrigin } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { evaluateAll } from "../src/model/variables";
import { solve } from "../src/solver/solver";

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

interface Seg {
  a: Vec2;
  b: Vec2;
  z: number;
}

/**
 * The tab bridges in an ordered run of cutting moves: a move at the tab height
 * next to one cut deeper. (A whole lap at the tab height is a stepdown pass, not
 * a bridge.) Deduplicated, since each pass below the tabs rides the same ones.
 */
function bridges(raw: Seg[], tabZ: number): Seg[] {
  const moves = mergeRuns(raw);
  const out: Seg[] = [];
  const seen = new Set<string>();
  const at = (i: number) => moves[i] && Math.abs(moves[i].z - tabZ) < 1e-3;
  const below = (i: number) => moves[i] && moves[i].z < tabZ - 1e-3;
  for (let i = 0; i < moves.length; i++) {
    if (!at(i)) continue;
    // Walk the run of tab-height moves and check it is bounded by deeper cuts.
    let j = i;
    while (at(j + 1)) j++;
    if (below(i - 1) && below(j + 1)) {
      for (let k = i; k <= j; k++) {
        const m = moves[k];
        const key = [m.a.x, m.a.y, m.b.x, m.b.y].map((v) => v.toFixed(2)).join(",");
        if (!seen.has(key)) {
          seen.add(key);
          out.push(m);
        }
      }
    }
    i = j;
  }
  return out;
}

/**
 * Join consecutive collinear moves at one Z: the preview records a sweep in
 * short chunks, the program as one move.
 */
function mergeRuns(moves: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.z - m.z) < 1e-6 && Math.hypot(last.b.x - m.a.x, last.b.y - m.a.y) < 1e-6) {
      const cross = (last.b.x - last.a.x) * (m.b.y - m.a.y) - (last.b.y - last.a.y) * (m.b.x - m.a.x);
      const dot = (last.b.x - last.a.x) * (m.b.x - m.a.x) + (last.b.y - last.a.y) * (m.b.y - m.a.y);
      if (Math.abs(cross) < 1e-6 * Math.max(1, Math.abs(dot)) && dot > 0) {
        out[out.length - 1] = { a: last.a, b: m.b, z: m.z };
        continue;
      }
    }
    out.push({ ...m });
  }
  return out;
}

/** World-space feed moves (XY changing) from a posted program, with their Z. */
function programMoves(doc: CADDocument, gcode: string): Seg[] {
  const { ox, oy, zOffset } = resolveOrigin(doc);
  const out: Seg[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  for (const raw of gcode.split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, "").replace(/\([^)]*\)/g, "").trim();
    const g = /^G([0-3])\b/.exec(line);
    if (!g) continue;
    const word = (c: string) => {
      const m = new RegExp(`${c}(-?[\\d.]+)`).exec(line);
      return m ? Number(m[1]) : null;
    };
    const nx = word("X") ?? x;
    const ny = word("Y") ?? y;
    const nz = word("Z") ?? z;
    if (g[1] !== "0" && (nx !== x || ny !== y) && nz === z)
      out.push({ a: { x: x + ox, y: y + oy }, b: { x: nx + ox, y: ny + oy }, z: z - zOffset });
    x = nx;
    y = ny;
    z = nz;
  }
  return out;
}

function tabZ(doc: CADDocument, op: CAMOperation): number {
  return planTabs(op.tabs, op.depth, doc.stockThickness).floorZ;
}

const mid = (s: Seg): Vec2 => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });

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
