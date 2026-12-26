/**
 * A tab is there to be standing when the program ends. On a gear, a tab that fell between
 * two teeth was cut off again on the cutter's way out of the gap; and on a small hole the
 * tabs met, so the cutter rode over the whole lap and never went through.
 *
 * Read off the posted program: where it rides at the tabs' height, and whether any deeper
 * move comes within the cutter's radius of there.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { distToSeg, pathLengths, sameTabsOn } from "../src/cam/tabs";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity } from "../src/model/entities";

const D = 6;
const STOCK = 12;
const TAB = 3;
const TOP = TAB - STOCK;

function withProfile(doc: CADDocument, id: string, extra: Partial<CAMOperation>): CADDocument {
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "op", name: "P", type: "profile", diameter: D, depth: -STOCK, stepdown: 4 },
    ...{ entityIds: [id], tabs: { enabled: true, count: 4, width: 10, height: TAB } },
    ...extra,
  } as CAMOperation);
  return doc;
}

function gearDoc(teeth: number, extra: Partial<CAMOperation> = {}): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = STOCK;
  runGenerator(doc, GENERATORS["spur-gear"], { teeth, module: 4 }, {});
  const body = doc.entities.find((e) => e instanceof PolylineEntity)!;
  return withProfile(doc, body.id, { side: "outside", ...extra });
}

const post = (doc: CADDocument): string => generateGCode(doc.operations, doc, {});

/** Each ride over a tab, and every stretch cut below the tabs' height. */
function tabsAndCuts(code: string): { rides: Vec2[][]; deep: [Vec2, Vec2][] } {
  const rides: Vec2[][] = [];
  const deep: [Vec2, Vec2][] = [];
  let at = { x: 0, y: 0, z: 0 };
  let ride: Vec2[] | null = null;
  for (const ev of parseProgram(code).events) {
    if (ev.kind !== "move") continue;
    const to = { x: ev.x, y: ev.y, z: ev.z };
    const sideways = Math.hypot(to.x - at.x, to.y - at.y) > 1e-6;
    const flat = Math.abs(to.z - TOP) < 1e-6 && Math.abs(at.z - TOP) < 1e-6;
    if (sideways && flat && ev.motion === 1) {
      if (!ride) {
        ride = [at];
        rides.push(ride);
      }
      ride.push(to);
    } else ride = null;
    if (Math.min(at.z, to.z) < TOP - 1e-6) {
      const c = { x: at.x + (ev.i ?? 0), y: at.y + (ev.j ?? 0) };
      const r = Math.hypot(at.x - c.x, at.y - c.y);
      const a0 = Math.atan2(at.y - c.y, at.x - c.x);
      let turn = Math.atan2(to.y - c.y, to.x - c.x) - a0;
      if (ev.motion === 3) while (turn <= 1e-9) turn += 2 * Math.PI;
      if (ev.motion === 2) while (turn >= -1e-9) turn -= 2 * Math.PI;
      const steps = ev.motion >= 2 ? 24 : 1;
      let p: Vec2 = at;
      for (let i = 1; i <= steps; i++) {
        const a = a0 + (turn * i) / steps;
        const q = ev.motion >= 2 ? { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) } : to;
        deep.push([p, q]);
        p = q;
      }
    }
    at = to;
  }
  return { rides, deep };
}

/** The middle of a ride, along its length. */
function middle(ride: Vec2[]): Vec2 {
  const lens = [0];
  for (let i = 1; i < ride.length; i++)
    lens.push(lens[i - 1] + Math.hypot(ride[i].x - ride[i - 1].x, ride[i].y - ride[i - 1].y));
  const half = lens[lens.length - 1] / 2;
  const i = lens.findIndex((l) => l >= half);
  const t = (half - lens[i - 1]) / (lens[i] - lens[i - 1]);
  return {
    x: ride[i - 1].x + t * (ride[i].x - ride[i - 1].x),
    y: ride[i - 1].y + t * (ride[i].y - ride[i - 1].y),
  };
}

/** The tabs in a program, each with its clearance from anything cut deeper. */
function tabsOf(code: string): { at: Vec2; clear: number }[] {
  const { rides, deep } = tabsAndCuts(code);
  const out: { at: Vec2; clear: number }[] = [];
  for (const ride of rides) {
    const at = middle(ride);
    if (out.some((t) => Math.hypot(t.at.x - at.x, t.at.y - at.y) < 3)) continue;
    out.push({ at, clear: Math.min(...deep.map(([a, b]) => distToSeg(at, a, b))) });
  }
  return out;
}

const variants: [string, Partial<CAMOperation>][] = [
  ["plain", {}],
  ["with a finishing lap", { finishPass: true }],
  ["with an allowance", { finishPass: true, finishAllowance: 0.5 }],
  ["climb", { cutDirection: "climb", leadIn: { type: "arc", length: 2 } }],
];

describe("tabs on a gear", () => {
  for (const [name, extra] of variants)
    it(`are still standing when it is cut (${name})`, () => {
      for (const teeth of [24, 27, 31]) {
        const tabs = tabsOf(post(gearDoc(teeth, extra)));
        expect(tabs, `${teeth} teeth`).toHaveLength(4);
        // A tab's corner may be shaved; its middle stands.
        for (const t of tabs) expect(t.clear, `${teeth} teeth`).toBeGreaterThan(D / 2 - 0.2);
      }
    });

  it("stand in the 3D view where the program leaves them", () => {
    for (const [, extra] of variants) {
      const doc = gearDoc(27, extra);
      const hm = rasterizeStock(doc.operations, doc);
      for (const { at } of tabsOf(post(doc))) {
        const col = Math.round((at.x / hm.stockW) * (hm.gridW - 1));
        const row = Math.round((at.y / hm.stockH) * (hm.gridH - 1));
        expect(hm.data[row * hm.gridW + col]).toBeCloseTo(TAB, 2);
      }
    }
  });
});

describe("tabs in a small hole", () => {
  const hole = (radius: number) => {
    const doc = new CADDocument({ width: 100, height: 100 }, "mm");
    doc.stockThickness = STOCK;
    const id = doc.add(new CircleEntity({ x: 50, y: 50 }, radius)).id;
    return tabsAndCuts(post(withProfile(doc, id, { side: "inside" })));
  };

  it("are fewer where four would meet, so the cut still goes through", () => {
    // A lap 31 mm long, and four tabs of 10.
    const { rides, deep } = hole(8);
    expect(rides.length).toBeGreaterThan(0);
    expect(deep.length).toBeGreaterThan(10);
  });

  it("are left out where the cutter leaves nothing in the middle", () => {
    const { rides, deep } = hole(5);
    expect(rides).toHaveLength(0);
    expect(deep.length).toBeGreaterThan(10);
  });
});

it("carries a tab over to a lap farther out, beside where it was", () => {
  const square = (r: number): Vec2[] => [
    { x: -r, y: -r },
    { x: r, y: -r },
    { x: r, y: r },
    { x: -r, y: r },
  ];
  const [tab] = sameTabsOn(square(21), square(20), [{ sStart: 45, sEnd: 55 }]);
  // 50 along the inner lap is (20, -10): 42 + 11 along the outer one.
  expect(tab).toEqual({ sStart: 48, sEnd: 58 });
  expect(pathLengths(square(21))[4]).toBe(168);
});
