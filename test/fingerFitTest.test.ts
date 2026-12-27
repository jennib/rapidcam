// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintDocument } from "../src/cam/lint";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import type { PolylineEntity } from "../src/model/entities";
import { openGeneratorDialog } from "../src/ui/generatorDialog";

/**
 * The Finger Joint Fit Test (generators/fingerFitTest.ts): pairs of joined boards,
 * each pair with a little more clearance than the last and its number cut into both.
 * The first pair that goes together by hand gives the Joint clearance.
 */

const gen = GENERATORS["finger-fit-test"];
type P = { x: number; y: number };

function build(params: Record<string, number> = {}, displayUnit: "mm" | "in" = "mm"): Sketch {
  const s = new Sketch({ params, displayUnit });
  gen.build(s);
  return s;
}
/** What the reading helpers need: a build, or a document's feature (see `drawn`). */
type Drawn = Pick<Sketch, "entities" | "entityKeys">;
const pointsOf = (s: Drawn, key: string) => (s.entities[s.entityKeys.indexOf(key)] as PolylineEntity).points;
const pairs = (s: Drawn) => s.entityKeys.filter((k) => /^fingers-\d+$/.test(k ?? "")).length;
const minMax = (v: number[]) => [Math.min(...v), Math.max(...v)];

/** Where the wood is along the line x = `x`, as [from, to] pairs. */
function woodAt(pts: P[], x: number): [number, number][] {
  const ys: number[] = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (a.x > x !== b.x > x) ys.push(a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y));
  });
  ys.sort((a, b) => a - b);
  return Array.from({ length: ys.length / 2 }, (_, i) => [ys[2 * i], ys[2 * i + 1]]);
}

/** Pair `i`'s fingers and slots, each board measured from its own lower end. */
function joint(s: Drawn, i: number, t: number) {
  const own = (pts: P[], x: number) => {
    const y0 = Math.min(...pts.map((p) => p.y));
    return woodAt(pts, x).map(([p, q]) => [p - y0, q - y0]);
  };
  const a = pointsOf(s, `fingers-${i}`);
  const b = pointsOf(s, `slots-${i}`);
  const fingers = own(a, Math.max(...a.map((p) => p.x)) - t / 2);
  const posts = own(b, Math.min(...b.map((p) => p.x)) + t / 2);
  return { fingers, slots: posts.slice(1).map((p, k) => [posts[k][1], p[0]]) };
}
const roomIn = (s: Drawn, i: number, t: number) => {
  const { fingers, slots } = joint(s, i, t);
  return slots[0][1] - slots[0][0] - (fingers[0][1] - fingers[0][0]);
};

/** Bars lit in each digit of a seven-bar display: top, upper right, lower right, foot, lower left, upper left, middle. */
const BARS: Record<string, string> = {
  "1111110": "0",
  "1101101": "2",
  "1111001": "3",
  "0110011": "4",
  "1011011": "5",
  "1011111": "6",
  "1110000": "7",
  "1111111": "8",
  "1111011": "9",
};

/** The digit `pts` draws, seen with the joint (`side` 1: to the right) at its foot. */
function digitOf(pts: P[], closed: boolean, side: 1 | -1): string {
  const up = pts.map((p) => ({ u: side * p.y, v: -side * p.x }));
  const [u0, u1] = minMax(up.map((p) => p.u));
  const [v0, v1] = minMax(up.map((p) => p.v));
  if (u1 - u0 < 1e-6) return "1";
  const n = up.map((p) => ({ u: (p.u - u0) / (u1 - u0), v: (2 * (p.v - v0)) / (v1 - v0) }));
  if (closed) n.push(n[0]);
  const lit = (u: number, v: number) =>
    n.slice(1).some((b, i) => {
      const a = n[i];
      const len = Math.hypot(b.u - a.u, b.v - a.v);
      return Math.abs(Math.hypot(u - a.u, v - a.v) + Math.hypot(b.u - u, b.v - v) - len) < 1e-6;
    });
  const bars = [lit(0.5, 2), lit(1, 1.5), lit(1, 0.5), lit(0.5, 0), lit(0, 0.5), lit(0, 1.5), lit(0.5, 1)];
  return BARS[bars.map(Number).join("")] ?? "?";
}

/** The number cut into a board, read back off its strokes. */
function engraved(s: Drawn, board: string): string {
  return s.entities
    .filter((_, i) => s.entityKeys[i]?.startsWith(`${board}-digit-`))
    .map((e) => digitOf((e as PolylineEntity).points, (e as PolylineEntity).closed, board.startsWith("fingers") ? 1 : -1))
    .join("");
}

/** The test as it stands in the document, for the helpers above. */
function drawn(doc: CADDocument): Drawn {
  const keys = Object.entries(doc.features[0].keyIds ?? {});
  return { entities: keys.map(([, id]) => doc.entities.find((e) => e.id === id)!), entityKeys: keys.map(([k]) => k) };
}

afterEach(() => {
  for (const el of document.querySelectorAll(".tp-backdrop")) el.remove();
  vi.useRealTimers();
});

describe("the range", () => {
  test("is the smallest, the largest and the step you set", () => {
    const s = build({ thickness: 6, minClearance: 0.3, maxClearance: 0.7, step: 0.1 });
    expect(pairs(s)).toBe(5);
    for (let i = 1; i <= 5; i++) {
      const { fingers, slots } = joint(s, i, 6);
      expect(fingers.length).toBeGreaterThanOrEqual(3);
      expect(slots.length).toBe(fingers.length);
      fingers.forEach(([a, b], k) => {
        const [p, q] = slots[k];
        expect(q - p - (b - a), `pair ${i}`).toBeCloseTo(0.2 + 0.1 * i, 9);
        expect(a - p, "the same room on both sides").toBeCloseTo(q - b, 9);
      });
    }
  });

  test("in an inch project starts out at 5 to 30 thousandths, in steps of 5", () => {
    const s = build({}, "in");
    expect(pairs(s)).toBe(6);
    expect([1, 2, 3, 4, 5, 6].map((i) => engraved(s, `fingers-${i}`))).toEqual(["5", "10", "15", "20", "25", "30"]);
    expect(roomIn(s, 6, 6)).toBeCloseTo(0.03 * 25.4, 9);
  });

  test("the wrong way round is the same range, and one number is one pair", () => {
    expect(pairs(build({ minClearance: 0.7, maxClearance: 0.3, step: 0.1 }))).toBe(5);
    expect(pairs(build({ minClearance: 0.4, maxClearance: 0.4, step: 0.1 }))).toBe(1);
  });

  test("a range with too many steps stops at 12 pairs, and says so", () => {
    const s = build({ minClearance: 0, maxClearance: 1, step: 0.01 });
    expect(pairs(s)).toBe(12);
    expect(s.notes.join(" ")).toContain("first 12 pairs");
    expect(build().notes.join(" ")).not.toContain("first 12 pairs");
  });
});

describe("the number cut into a board", () => {
  test("is that pair's clearance, on both boards, whatever the step", () => {
    const seen = new Set<string>();
    for (const [unit, per] of [
      ["mm", 0.01],
      ["in", 0.0254],
    ] as const) {
      const s = build({ minClearance: 0, maxClearance: 4.6, step: 0.4137 }, unit);
      expect(pairs(s)).toBe(12);
      for (let i = 1; i <= 12; i++) {
        for (const board of ["fingers", "slots"]) {
          const n = engraved(s, `${board}-${i}`);
          for (const c of n) seen.add(c);
          expect(Number(n) * per, `${unit} ${board} ${i}`).toBeCloseTo(roomIn(s, i, 6), 6);
        }
      }
    }
    expect([...seen].sort().join(""), "every digit was read").toBe("0123456789");
  });

  test("lies on the board, clear of the joint and the edges by a 6 mm bit", () => {
    for (const t of [3, 6, 18]) {
      const s = build({ thickness: t, minClearance: 4.8, maxClearance: 5, step: 0.1 });
      for (const board of ["fingers-1", "slots-1"]) {
        const o = pointsOf(s, board);
        const joinRight = board.startsWith("fingers");
        const [x0, x1] = minMax(o.map((p) => p.x));
        const [y0, y1] = minMax(o.map((p) => p.y));
        const digits = s.entities.filter((_, i) => s.entityKeys[i]?.startsWith(`${board}-digit-`));
        expect(digits).toHaveLength(3);
        for (const e of digits) {
          const b = e.bounds();
          expect(b.min.x - x0).toBeGreaterThan(3 + (joinRight ? 0 : t));
          expect(x1 - b.max.x).toBeGreaterThan(3 + (joinRight ? t : 0));
          expect(b.min.y - y0).toBeGreaterThan(3);
          expect(y1 - b.max.y).toBeGreaterThan(3);
        }
      }
    }
  });
});

describe("its toolpaths", () => {
  function inserted(params: Record<string, number> = {}, thickness = 6) {
    const doc = new CADDocument({ width: 900, height: 700 });
    doc.stockThickness = thickness;
    runGenerator(doc, gen, { thickness, ...params }, { createOps: true });
    return doc;
  }

  test("the numbers first, then every board cut free, with one bit", () => {
    const doc = inserted();
    expect(doc.operations.map((o) => o.type)).toEqual(["engrave", "profile"]);
    const [numbers, cut] = doc.operations;
    expect(numbers.diameter).toBe(cut.diameter);
    expect(numbers.toolNumber).toBe(cut.toolNumber);
    expect(numbers.depth).toBeGreaterThan(-1);
    expect(cut.side).toBe("outside");
    expect(cut.entityIds).toHaveLength(12);
  });

  test("pre-flight has nothing to say about it as inserted", () => {
    for (const t of [3, 6, 12.1, 18]) {
      const doc = inserted({}, t);
      expect(
        lintDocument(buildLintContext(doc)).map((f) => `${f.severity} ${f.code}`),
        `t ${t}`,
      ).toEqual([]);
    }
  });

  test("no tab stands in a slot or on a finger's walls", () => {
    for (const t of [3, 6, 12.1, 18]) {
      const doc = inserted({}, t);
      const cut = doc.operations[1];
      const tab = cut.tabs?.height ?? 0;
      expect(tab).toBeGreaterThan(0);
      cut.stepdown = 0.7 * t; // or a pass runs level with the tabs, half way down a thin board
      // Where tabs stand: the bit going along at the height of one.
      let [x, y, z] = [0, 0, 9];
      const rides: P[] = [];
      const atTab = (h: number) => Math.abs(h - tab) < 0.01 || Math.abs(h - (tab - t)) < 0.01;
      for (const line of (generateGCode([cut], doc) as string).split("\n")) {
        if (!/^G[0-3]\b/.test(line)) continue;
        const word = (c: string, was: number) => Number(new RegExp(`${c}(-?[\\d.]+)`).exec(line)?.[1] ?? was);
        const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
        if (line.startsWith("G1") && atTab(nz) && atTab(z) && Math.hypot(nx - x, ny - y) > 1)
          rides.push({ x: (x + nx) / 2, y: (y + ny) / 2 });
        [x, y, z] = [nx, ny, nz];
      }
      expect(rides.length, `t ${t}, control: there are tabs`).toBeGreaterThanOrEqual(24);

      let near = 0;
      const r = cut.diameter / 2 + 0.1;
      for (const [key, id] of Object.entries(doc.features[0].keyIds ?? {})) {
        if (!/^(fingers|slots)-\d+$/.test(key)) continue;
        const b = (doc.entities.find((e) => e.id === id) as PolylineEntity).bounds();
        for (const p of rides) {
          if (p.y < b.min.y - r || p.y > b.max.y + r || p.x < b.min.x - r || p.x > b.max.x + r) continue;
          near++;
          const fromJoint = key.startsWith("fingers") ? b.max.x - p.x : p.x - b.min.x;
          // Beside the fingers there may be one only past the board's two ends.
          const pastEnd = p.y < b.min.y || p.y > b.max.y;
          expect(pastEnd || fromJoint > t, `t ${t}, ${key}: a tab ${fromJoint.toFixed(2)} mm in`).toBe(true);
        }
      }
      expect(near, `t ${t}, control: every tab is some board's`).toBeGreaterThanOrEqual(rides.length);
    }
  });
});

describe("in the dialog", () => {
  test("follows the board, and never the Joint clearance it is there to measure", () => {
    const doc = new CADDocument({ width: 900, height: 700 });
    doc.stockThickness = 12.1;
    doc.fitAllowance = 0.15;
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen });
    (document.querySelector(".tp-dialog .tp-apply-btn") as HTMLButtonElement).click();
    const f = doc.features[0];
    expect(f.paramExprs).toEqual({ thickness: "stock" });
    expect([f.params.minClearance, f.params.maxClearance, f.params.step]).toEqual([0.1, 0.6, 0.1]);
  });

  test("another range later: every pair is marked and cut, with the settings you gave its toolpaths", () => {
    vi.useFakeTimers();
    const doc = new CADDocument({ width: 900, height: 700 });
    doc.stockThickness = 6;
    const dialog = (answers: Record<string, string>) => {
      const editFeatureId = doc.features[0]?.id;
      openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen, editFeatureId });
      const d = [...document.querySelectorAll<HTMLElement>(".tp-dialog")].at(-1)!;
      for (const [label, value] of Object.entries(answers)) {
        const row = [...d.querySelectorAll(".tp-field")].find((r) => r.textContent?.startsWith(label));
        const input = row!.querySelector("input")!;
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      vi.advanceTimersByTime(200);
      d.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    };
    dialog({});
    const [numbers, cut] = doc.operations;
    const mine = { toolNumber: 7, diameter: 3.175, stepdown: 1.9, finishPass: true, finishAllowance: 0.5 };
    Object.assign(cut, mine);

    for (const [from, to, step, marks] of [
      ["0.05", "0.85", "0.1", ["5", "15", "25", "35", "45", "55", "65", "75", "85"]], // more pairs
      ["0.3", "0.4", "0.1", ["30", "40"]], // fewer
      ["0.08", "1.08", "0.25", ["8", "33", "58", "83", "108"]], // one to three digits
    ] as const) {
      dialog({ "Smallest clearance": from, "Largest clearance": to, "Step between pairs": step });
      const now = drawn(doc);
      const nth = marks.map((_, i) => i + 1);
      expect(pairs(now)).toBe(marks.length);
      expect(nth.map((i) => engraved(now, `fingers-${i}`))).toEqual(marks);
      expect(nth.map((i) => engraved(now, `slots-${i}`))).toEqual(marks);
      for (const i of nth) expect(roomIn(now, i, 6)).toBeCloseTo(Number(marks[i - 1]) / 100, 6);

      const ids = (want: RegExp) => now.entities.filter((_, i) => want.test(now.entityKeys[i] ?? "")).map((e) => e.id);
      expect(doc.operations).toEqual([numbers, cut]);
      expect([...cut.entityIds].sort()).toEqual(ids(/^(fingers|slots)-\d+$/).sort());
      expect([...numbers.entityIds].sort()).toEqual(ids(/-digit-\d+$/).sort());
      expect(cut).toMatchObject(mine);
    }
  });
});
