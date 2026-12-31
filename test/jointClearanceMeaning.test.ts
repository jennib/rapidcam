import { describe, expect, test } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import type { PolylineEntity } from "../src/model/entities";
import { defaultJointSettings, jointProfile } from "../src/model/fingerJoint";

/**
 * Joint clearance means ONE thing everywhere: how much wider a slot is than the
 * part that goes into it, in total. Measured here off what each generator
 * actually draws, at a clearance of C.
 *
 * It did not always. The finger box's corners, the sliding box's corners and
 * the box-joint panel left C at EACH face of a finger (2C in all), while the
 * same boxes' grooves, the shelf's dados and the Finger Joint tool left C in
 * all. Nothing measured it, so one project-wide Joint clearance gave two
 * different fits, and a fit-test coupon could only be right for half of them.
 */

const C = 0.24;
const EPS = 1e-6;

/** The points of the closed polyline a generator keyed `key`. */
function keyed(s: Sketch, key: string): Vec2[] {
  const i = s.entityKeys.indexOf(key);
  if (i < 0) throw new Error(`no entity keyed ${key}`);
  return (s.entities[i] as PolylineEntity).points;
}

function build(id: string, params: Record<string, number>): Sketch {
  const s = new Sketch({ params });
  GENERATORS[id].build(s);
  return s;
}

type Span = [number, number];

/** The vertical edges of a closed outline lying on x = `x`, as y spans, bottom first. */
function verticalRunsAt(pts: Vec2[], x: number): Span[] {
  const out: Span[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (Math.abs(a.x - x) < EPS && Math.abs(b.x - x) < EPS && Math.abs(a.y - b.y) > EPS)
      out.push([Math.min(a.y, b.y), Math.max(a.y, b.y)]);
  }
  return out.sort((p, q) => p[0] - q[0]);
}

/** The horizontal edges of a closed outline lying on y = `y`, as x spans, left first. */
function horizontalRunsAt(pts: Vec2[], y: number): Span[] {
  const out: Span[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (Math.abs(a.y - y) < EPS && Math.abs(b.y - y) < EPS && Math.abs(a.x - b.x) > EPS)
      out.push([Math.min(a.x, b.x), Math.max(a.x, b.x)]);
  }
  return out.sort((p, q) => p[0] - q[0]);
}

const len = ([a, b]: Span) => b - a;
const minX = (pts: Vec2[]) => Math.min(...pts.map((p) => p.x));
const maxX = (pts: Vec2[]) => Math.max(...pts.map((p) => p.x));
const minY = (pts: Vec2[]) => Math.min(...pts.map((p) => p.y));
const maxY = (pts: Vec2[]) => Math.max(...pts.map((p) => p.y));
const from = (spans: Span[], o: number): Span[] => spans.map(([a, b]) => [a - o, b - o]);
const relY = (spans: Span[], y0: number): Span[] => spans.map(([a, b]) => [a - y0, b - y0]);

/**
 * A corner of a finger-jointed box, measured: the tabs on one wall's edge (its
 * outer line) against the notches on the mating wall's edge (`t` in), matched
 * by height. Returns each pair's slot − tab and whether the tab is interior
 * (two faces) or at the rim (one face).
 */
function cornerFits(tabWall: Vec2[], notchWall: Vec2[], notchX: number, t: number, H: number) {
  const tabs = relY(verticalRunsAt(tabWall, minX(tabWall)), minY(tabWall));
  const notches = relY(verticalRunsAt(notchWall, notchX), minY(notchWall));
  expect(tabs.length, "tabs found").toBeGreaterThan(2);
  return tabs.map((tab) => {
    const notch = notches.find(([a, b]) => a < tab[1] - EPS && b > tab[0] + EPS);
    if (!notch) throw new Error(`no notch meets the tab at ${tab.join("..")} (t ${t})`);
    const interior = tab[0] > EPS && tab[1] < H - EPS;
    return { slack: len(notch) - len(tab), interior };
  });
}

describe(`at a Joint clearance of ${C}, every slot is ${C} wider than what goes in it`, () => {
  test("finger box: each corner finger, and the bottom in its grooves", () => {
    const t = 6;
    const H = 60; // five fingers at 12: the middle one is interior, two faces
    const L = 100;
    const W = 60;
    const s = build("finger-box", { length: L, width: W, height: H, thickness: t, fingerWidth: 12, jointClearance: C });
    const fits = cornerFits(keyed(s, "front-wall"), keyed(s, "left-wall"), minX(keyed(s, "left-wall")) + t, t, H);
    expect(fits.some((f) => f.interior)).toBe(true);
    for (const f of fits) expect(f.slack).toBeCloseTo(f.interior ? C : C / 2, 9);

    // Board into groove: the groove is the board plus C.
    const groove = keyed(s, "groove-front");
    expect(maxY(groove) - minY(groove)).toBeCloseTo(t + C, 9);
    // The bottom reaches t/2 into a groove at each end of a cavity L − 2t:
    // L − t of room, and the bottom is C short of it.
    const bottom = keyed(s, "bottom");
    expect(maxX(bottom) - minX(bottom)).toBeCloseTo(L - t - C, 9);
    expect(maxY(bottom) - minY(bottom)).toBeCloseTo(W - t - C, 9);
  });

  test("drawer: each corner finger, and the bottom in its grooves with every corner joint", () => {
    const t = 12;
    const [L, W, H] = [200, 160, 90];
    const size = { openingWidth: L, sideGap: 0, openingDepth: W, rearGap: 0, openingHeight: H, verticalGap: 0 };
    for (const joinery of [0, 1, 2]) {
      const s = build("drawer", { ...size, thickness: t, fingerWidth: 18, joinery, jointClearance: C });
      if (joinery === 0) {
        const left = keyed(s, "left-wall");
        const fits = cornerFits(keyed(s, "front-wall"), left, minX(left) + t, t, H);
        expect(fits.some((f) => f.interior)).toBe(true);
        for (const f of fits) expect(f.slack).toBeCloseTo(f.interior ? C : C / 2, 9);
      }
      for (const key of ["groove-front", "groove-left"])
        expect(maxY(keyed(s, key)) - minY(keyed(s, key))).toBeCloseTo(t + C, 9);
      const bottom = keyed(s, "bottom");
      expect(maxX(bottom) - minX(bottom)).toBeCloseTo(L - t - C, 9);
      expect(maxY(bottom) - minY(bottom)).toBeCloseTo(W - t - C, 9);
    }
  });

  test("closed box: each finger, on all three kinds of edge", () => {
    const t = 6;
    const s = build("closed-box", { length: 100, width: 80, height: 60, thickness: t, fingerWidth: 12, jointClearance: C });
    const front = keyed(s, "front-wall");
    const side = keyed(s, "left-wall");
    const floor = keyed(s, "bottom");
    // Edges by the line they lie on: a tab's end stands a board out from its
    // panel, a notch's floor a board in.
    const pairs: [string, Span[], Span[]][] = [
      ["side into front", relY(verticalRunsAt(side, minX(side)), minY(side)), relY(verticalRunsAt(front, minX(front) + t), minY(front))],
      ["bottom into front", from(horizontalRunsAt(floor, minY(floor)), minX(floor)), from(horizontalRunsAt(front, minY(front) + t), minX(front))],
      ["bottom into side", relY(verticalRunsAt(floor, minX(floor)), minY(floor)), from(horizontalRunsAt(side, minY(side) + t), minX(side))],
    ];
    for (const [who, tabs, notches] of pairs) {
      expect(tabs.length, who).toBeGreaterThan(1);
      expect(notches, who).toHaveLength(tabs.length);
      tabs.forEach((tab, i) => {
        expect(len(notches[i]) - len(tab), who).toBeCloseTo(C, 9);
        // And centred: the same room at each face.
        expect(tab[0] - notches[i][0], who).toBeCloseTo(C / 2, 9);
      });
    }
  });

  test("sliding box: each corner finger, and the bottom's groove", () => {
    const t = 4;
    const s = build("sliding-box", { thickness: t, fingerW: 8, jointClearance: C });
    const back = keyed(s, "back-wall");
    const left = keyed(s, "left-wall");
    const H = maxY(back) - minY(back);
    // The back wall meets the side's back edge, its right-hand one here.
    const fits = cornerFits(back, left, maxX(left) - t, t, H);
    expect(fits.some((f) => f.interior)).toBe(true);
    for (const f of fits) expect(f.slack).toBeCloseTo(f.interior ? C : C / 2, 9);

    const groove = keyed(s, "groove-bottom-back");
    expect(maxY(groove) - minY(groove)).toBeCloseTo(t + C, 9);
  });

  test("box-joint panel: a slot against the tab of the flipped copy it mates with", () => {
    const t = 6;
    const height = 50;
    const s = build("box-joint", { width: 120, height, thickness: t, fingers: 6, jointClearance: C });
    const panel = keyed(s, "panel");
    const width = 120;
    // The runs along the top, left to right: tabs stand at the full height,
    // slots are cut down by the board.
    const runs = [
      ...horizontalRunsAt(panel, height).map((r) => ({ r, tab: true })),
      ...horizontalRunsAt(panel, height - t).map((r) => ({ r, tab: false })),
    ].sort((p, q) => p.r[0] - q.r[0]);
    expect(runs).toHaveLength(6);
    // The mate is this panel flipped over, which reads its top backwards: the
    // slot at run k takes the copy's run n−1−k. A pair in the middle meets at
    // two faces; the pair at the panel's ends meets at one, the other being the
    // panel's own end.
    let interiorPairs = 0;
    runs.forEach(({ r, tab }, k) => {
      if (tab) return;
      const mate = runs[runs.length - 1 - k];
      expect(mate.tab, `run ${k} meets a tab`).toBe(true);
      const atEnd = r[0] < EPS || r[1] > width - EPS;
      if (!atEnd) interiorPairs++;
      expect(len(r) - len(mate.r), `slot ${k}`).toBeCloseTo(atEnd ? C / 2 : C, 9);
    });
    expect(interiorPairs).toBeGreaterThan(0);
  });

  test("cabinet shelf: a dado is the shelf board plus C", () => {
    const t = 18;
    const s = build("cabinet-shelf", { thickness: t, jointClearance: C, topBottomRabbet: 0 });
    const dados = s.entityKeys.flatMap((k, i) => (k?.startsWith("dado-left-") ? [s.entities[i] as PolylineEntity] : []));
    expect(dados.length).toBeGreaterThan(0);
    for (const d of dados) expect(maxY(d.points) - minY(d.points)).toBeCloseTo(t + C, 9);
  });

  test("cross-lap boards: a slot is the board plus C, and two slots leave C between their floors", () => {
    const t = 12.1;
    const s = build("cross-lap", { height: 80, thickness: t, jointClearance: C });
    const down = keyed(s, "lengthwise-0");
    const up = keyed(s, "crosswise-0");
    // The slot's floor is the one level edge that is neither the top nor the bottom.
    const floor = (pts: Vec2[]) => {
      const y = pts.map((p) => p.y).find((v) => v > minY(pts) + EPS && v < maxY(pts) - EPS)!;
      return { y: y - minY(pts), w: Math.min(...horizontalRunsAt(pts, y).map(len)) };
    };
    expect(floor(down).w).toBeCloseTo(t + C, 9);
    expect(floor(up).w).toBeCloseTo(t + C, 9);
    expect(floor(up).y - floor(down).y).toBeCloseTo(C, 9);
  });

  test("bolted joint: a tab's slot is C more than the tab both ways, and a nut's slot C more than the nut", () => {
    const t = 12.1;
    const s = build("bolted-joint", { thickness: t, jointClearance: C, tabWidth: 20 });
    const slot = keyed(s, "slot-0");
    const xs = slot.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(t + C, 9);
    expect(maxY(slot) - minY(slot)).toBeCloseTo(20 + C, 9);
    // An M5's nut: 8 across its flats and 4.7 thick. Its seat is the widest part of the T.
    const pts = keyed(s, "upright");
    const seat = pts.filter((p) => Math.abs(Math.abs(p.x - 50) - (8 + C) / 2) < 1e-9);
    expect(seat).toHaveLength(4);
    expect(maxY(seat) - minY(seat)).toBeCloseTo(4.7 + C, 9);
  });

  test("Finger Joint tool: a slot is C wider than its finger", () => {
    const settings = { ...defaultJointSettings("mm", 6), allowance: C, fillet: "none" as const, filletR: 0 };
    const runs = (role: "fingers" | "slots", y: number): number[] => {
      const r = jointProfile(120, settings, role);
      if (!r.ok) throw new Error(r.problem);
      return r.parts.flatMap((p) =>
        p.kind === "line" && Math.abs(p.a.y - y) < EPS && Math.abs(p.b.y - y) < EPS ? [Math.abs(p.b.x - p.a.x)] : [],
      );
    };
    // A finger stands on the line (y 0); a slot is cut down to the depth.
    const fingers = runs("fingers", 0);
    const slots = runs("slots", settings.depthB).filter((w) => w < settings.fingerW + 1);
    expect(fingers.length).toBeGreaterThan(0);
    expect(slots).toHaveLength(fingers.length);
    for (let i = 0; i < fingers.length; i++) expect(slots[i] - fingers[i]).toBeCloseTo(C, 9);
  });

  test("fit-test coupon: each slot is the board plus its own gap, stepping from the first", () => {
    const t = 12.1;
    const s = build("fit-test", { thickness: t, firstGap: 0.05, step: 0.05, slots: 7 });
    for (let i = 0; i < 7; i++) {
      const slot = keyed(s, `slot-${i + 1}`);
      expect(maxX(slot) - minX(slot), `slot ${i + 1}`).toBeCloseTo(t + 0.05 + 0.05 * i, 9);
    }
  });

  test("every built-in generator with a Joint clearance is measured above", () => {
    // A new joint generator has to be added here, or its own idea of the
    // clearance goes unmeasured, which is how two meanings went unnoticed.
    const measured = new Set(["finger-box", "drawer", "closed-box", "sliding-box", "box-joint", "cross-lap", "bolted-joint", "cabinet-shelf"]);
    const declaring = Object.values(GENERATORS)
      .filter((g) => {
        const s = new Sketch();
        g.build(s);
        return s.params.some((p) => p.name === "jointClearance");
      })
      .map((g) => g.id);
    expect(new Set(declaring)).toEqual(measured);
  });
});
