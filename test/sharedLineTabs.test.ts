import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram, type GMoveEvent } from "../src/cam/gcodeMotion";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";

/**
 * Parts nested exactly one cutter apart share a cut line: each one's outside
 * profile runs half a tool outside its own edge, so the two laps lie on top of
 * each other. Each part placed its tabs by its own perimeter, so every tab one
 * part left on that line, the neighbour's full-depth pass cut straight through.
 *
 * Found on a real kitchen-carcass sheet (four 18mm panels, ⅛" bit): of the
 * tabs in its first tile, only the ones on the last part's outer edge survived.
 * Three of four panels were held by nothing on the final pass.
 */

const D = 3.175;
const STOCK = 18;
const TAB_H = 3;
const TAB_Z = -STOCK + TAB_H;

type P3 = { x: number; y: number; z: number };

function program(gap: number, count = 3): string {
  const doc = new CADDocument({ width: 600, height: 500 });
  doc.stockThickness = STOCK;
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const x0 = 10 + i * (100 + gap);
    ids.push(doc.add(new RectEntity({ x: x0, y: 10 }, { x: x0 + 100, y: 410 })).id);
  }
  const op = {
    ...DEFAULTS,
    id: "p",
    name: "Profile parts out",
    type: "profile",
    side: "outside",
    toolType: "end-mill",
    diameter: D,
    depth: -STOCK,
    stepdown: 6,
    entityIds: ids,
    tabs: { enabled: true, count: 4, width: 12, height: TAB_H },
  } as CAMOperation;
  doc.operations.push(op);
  return generateGCode([op], doc);
}

/** Feed segments in the material, replayed from posted G-code. */
function cutSegments(gcode: string): [P3, P3][] {
  const segs: [P3, P3][] = [];
  let cur: P3 = { x: 0, y: 0, z: 0 };
  for (const e of parseProgram(gcode).events) {
    if (e.kind !== "move") continue;
    const m = e as GMoveEvent;
    const next = { x: m.x, y: m.y, z: m.z };
    if (m.motion === 1 && (cur.z < 0 || next.z < 0)) segs.push([cur, next]);
    cur = next;
  }
  return segs;
}

/**
 * Deepest Z of any cut whose centreline passes within `within` of `q` — that
 * is, whose cutter reaches into material at `q` — or null if none does.
 */
function floorAt(segs: [P3, P3][], q: { x: number; y: number }, within = 1e-3): number | null {
  let best: number | null = null;
  for (const [a, b] of segs) {
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) continue; // vertical moves sit at a tab END, never mid-tab
    const t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2;
    if (t < -1e-9 || t > 1 + 1e-9) continue;
    if (Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y) > within) continue;
    const z = a.z + (b.z - a.z) * t;
    if (best === null || z < best) best = z;
  }
  return best;
}

/** The spans the program rides over at tab height: what is meant to stay standing. */
const tabSpans = (segs: [P3, P3][]): [P3, P3][] =>
  segs.filter(
    ([a, b]) =>
      Math.abs(a.z - TAB_Z) < 1e-6 &&
      Math.abs(b.z - TAB_Z) < 1e-6 &&
      Math.hypot(b.x - a.x, b.y - a.y) > 1,
  );

/** Distinct tab spans, as rounded XY keys (a tab is ridden once per pass below it). */
const distinctTabs = (segs: [P3, P3][]) =>
  new Set(
    tabSpans(segs).map(([a, b]) => {
      const [p, q] = a.x + a.y <= b.x + b.y ? [a, b] : [b, a];
      return [p.x, p.y, q.x, q.y].map((v) => v.toFixed(2)).join(",");
    }),
  );

describe("tabs on a cut line two parts share", () => {
  // D: the laps coincide. 1.5D: they overlap without coinciding — a neighbour's
  // full-depth cut still eats half of each tab unless it rides over it.
  it.each([D, 1.5 * D])("no pass cuts through a tab any other pass left standing (gap %f)", (gap) => {
    const segs = cutSegments(program(gap));
    const tabs = tabSpans(segs);
    // Control: there ARE tabs, or this proves nothing.
    expect(tabs.length).toBeGreaterThan(0);
    let checked = 0;
    for (const [a, b] of tabs) {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let d = 0.5; d < len - 0.5; d += 0.5) {
        const q = { x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len };
        // Any cutter reaching the tab's centreline, not just one riding it: a
        // neighbour's lap half a tool away still eats half the tab.
        expect(floorAt(segs, q, D - 0.05), `tab at ${q.x.toFixed(2)},${q.y.toFixed(2)}`).toBeCloseTo(
          TAB_Z,
          6,
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("a part keeps its own tabs and gains its neighbour's on the shared line", () => {
    // Three parts, 4 tabs each. Apart (2D: the cuts only just touch), 12 tabs.
    expect(distinctTabs(cutSegments(program(2 * D))).size).toBe(12);
    // Two on each upright side when apart. A shared line carries both parts', and both
    // laps ride over all four, at the same place.
    const segs = cutSegments(program(D));
    const onLine = (x: number) => tabSpans(segs).filter(([a, b]) => [a, b].every((p) => Math.abs(p.x - x) < 0.002));
    const lines = [0, 1, 2, 3].map((i) => 10 - D / 2 + i * (100 + D));
    expect(lines.map((x) => distinctTabs(onLine(x)).size)).toEqual([2, 4, 4, 2]);
    expect(lines.map((x) => onLine(x).length)).toEqual([2, 8, 8, 2]);
  });

  it("parts far apart post exactly as before: no tab is borrowed across a real gap", () => {
    const far = cutSegments(program(20));
    expect(distinctTabs(far).size).toBe(12);
  });
});
