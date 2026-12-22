// @vitest-environment happy-dom
/**
 * The Closed Box: finger joints on every edge and nothing cut part way through,
 * so a laser can make it (benchmark job 7).
 *
 * Its panels are stood up where the finished box puts them, written here from
 * what a box is and not read back out of the generator, and checked in 3D
 * (test/helpers/assemblyFit.ts). Then the laser's side of it: the kerf typed in
 * the dialog reaches the cut, and the cut leaves parts the size they are drawn.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { laserOpItems } from "../src/cam/laser/laserGeometry";
import { StorageKeys } from "../src/core/storageKeys";
import type { Vec2 } from "../src/core/vec2";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import type { ToolDef } from "../src/cam/types";
import { buildOp } from "../src/generators/suggestOps";
import { closedBox } from "../src/generators/closedBox";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { layoutParts } from "../src/generators/keepPlacement";
import { Sketch } from "../src/generators/sketch";
import { CADDocument, stockBox } from "../src/model/document";
import type { PolylineEntity } from "../src/model/entities";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import {
  clashes,
  describeClashes,
  fill,
  type FlatPart,
  keyedOutline,
  local,
  minCorner,
  neg,
  type PlacedPart,
  placed,
  v3,
  worldBounds,
  X,
  Y,
  Z,
} from "./helpers/assemblyFit";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  localStorage.clear();
});

/** Sample pitch, mm. Every joint is cut square and right through, so this finds any misplaced finger. */
const H = 1;

/** The box stands on z 0 with its front at y 0; every size here is an outside one. */
function assemble(params: Record<string, number>) {
  const s = new Sketch({ params });
  closedBox.build(s);
  const value = (n: string) => s.params.find((p) => p.name === n)!.value;
  const t = value("thickness");
  const lid = value("lid") === 1;
  const more = value("sizeMode") === 1 ? 1 : 0;
  const L = value("length") + more * 2 * t;
  const W = value("width") + more * 2 * t;
  const Ht = value("height") + more * (lid ? 2 : 1) * t;
  const part = (name: string): FlatPart => {
    const o = keyedOutline(s, name);
    return { name, outline: local(o, minCorner(o)), holes: [], pockets: [], thickness: t };
  };
  const parts: PlacedPart[] = [
    placed(part("front-wall"), { origin: v3(L, t, 0), u: neg(X), v: Z, w: neg(Y) }),
    placed(part("back-wall"), { origin: v3(0, W - t, 0), u: X, v: Z, w: Y }),
    placed(part("left-wall"), { origin: v3(t, 0, 0), u: Y, v: Z, w: neg(X) }),
    placed(part("right-wall"), { origin: v3(L - t, W, 0), u: neg(Y), v: Z, w: X }),
    placed(part("bottom"), { origin: v3(0, 0, t), u: X, v: Y, w: neg(Z) }),
  ];
  if (lid) parts.push(placed(part("lid"), { origin: v3(0, 0, Ht), u: X, v: Y, w: neg(Z) }));
  return { s, parts, L, W, Ht, t, lid };
}

const CASES: Record<string, number>[] = [
  {},
  { length: 120, width: 80, height: 50, thickness: 2.9 },
  { length: 160, width: 90, height: 55, thickness: 9, fingerWidth: 14, sizeMode: 0 },
  { lid: 0 },
  { lid: 0, sizeMode: 0, length: 70, width: 100, height: 40, thickness: 6, fingerWidth: 6 },
  // Short sides: as few fingers as there can be.
  { length: 40, width: 20, height: 12, thickness: 3, fingerWidth: 25 },
];

describe("the panels make a box", () => {
  test.each(CASES)("no two claim the same wood, and every wall and joint is solid: %o", (params) => {
    const { parts, L, W, Ht, t, lid } = assemble(params);
    const cs = clashes(parts, H);
    expect(cs, describeClashes(cs)).toEqual([]);

    // The shell, face by face, edges and corners included, in one sheet half way
    // through each board: the panels are the same all the way through. A missing
    // finger, or a corner no panel owns, is a gap in one of these.
    const lo = t / 2 - 0.55 * H; // one sample deep
    const hi = t / 2 + 0.55 * H;
    const shell = {
      front: [v3(0, lo, 0), v3(L, hi, Ht)],
      back: [v3(0, W - hi, 0), v3(L, W - lo, Ht)],
      left: [v3(lo, 0, 0), v3(hi, W, Ht)],
      right: [v3(L - hi, 0, 0), v3(L - lo, W, Ht)],
      bottom: [v3(0, 0, lo), v3(L, W, hi)],
      ...(lid ? { lid: [v3(0, 0, Ht - hi), v3(L, W, Ht - lo)] } : {}),
    };
    for (const [face, [min, max]] of Object.entries(shell)) {
      const f = fill(parts, { min, max }, H);
      expect(f.single, face).toBeGreaterThan(0);
      expect(f.empty, `${face}: gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
    }
  });

  test("with a clearance nothing binds", () => {
    const { parts } = assemble({ jointClearance: 0.4 });
    const cs = clashes(parts, H);
    expect(cs, describeClashes(cs)).toEqual([]);
  });

  test.each(CASES)("the box is the size asked for, outside and in: %o", (params) => {
    const { parts, L, W, Ht, t, lid } = assemble(params);
    const boxes = parts.map(worldBounds);
    for (const [k, size] of [["x", L], ["y", W], ["z", Ht]] as const) {
      expect(Math.min(...boxes.map((b) => b.min[k])), k).toBeCloseTo(0, 6);
      expect(Math.max(...boxes.map((b) => b.max[k])), k).toBeCloseTo(size, 6);
    }
    const inside = fill(parts, { min: v3(t, t, t), max: v3(L - t, W - t, lid ? Ht - t : Ht) }, 3);
    expect(inside.single + inside.multi, "something inside the box").toBe(0);
    expect(inside.empty).toBeGreaterThan(0);
  });

  // 120 / 10 is as near to 11 fingers as to 13. The front's edge came to
  // 120.00000000000001 and the bottom's to 119.99999999999999, one of each, and
  // the box did not go together: found on benchmark job 7's own 2.9 mm ply.
  test("mating edges have the same fingers, whatever the board", () => {
    const steps = (pts: Vec2[], on: (p: Vec2) => boolean) => pts.filter(on).length;
    for (let i = 0; i < 200; i++) {
      const thickness = 2 + i * 0.05;
      const s = new Sketch({ params: { length: 120, width: 80, height: 60, thickness, fingerWidth: 10 } });
      closedBox.build(s);
      const front = keyedOutline(s, "front-wall");
      const side = keyedOutline(s, "left-wall");
      const floor = keyedOutline(s, "bottom");
      const at = (pts: Vec2[], k: "x" | "y", d: number) => {
        const v = Math.min(...pts.map((p) => p[k])) + d;
        return steps(pts, (p) => Math.abs(p[k] - v) < 1e-6);
      };
      // Corners on the line of the tabs' ends, and of the notches' floors.
      expect(at(floor, "y", 0), `length, ${thickness}`).toBe(at(front, "y", thickness));
      expect(at(side, "x", 0), `height, ${thickness}`).toBe(at(front, "x", thickness));
      expect(at(floor, "x", 0), `width, ${thickness}`).toBe(at(side, "y", thickness));
    }
  });

  test("every panel is one piece with no corner hanging by a point", () => {
    for (const params of CASES) {
      const { s } = assemble(params);
      for (const key of s.entityKeys as string[]) {
        const pts = keyedOutline(s, key);
        const seen = new Set(pts.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`));
        expect(seen.size, `${key} touches itself`).toBe(pts.length);
      }
    }
  });

  test("the sizes are inside ones unless told otherwise, and both are stated", () => {
    const { s } = assemble({ length: 120, width: 80, height: 50, thickness: 3 });
    expect(s.noteMessages.find((n) => n.key === "boxSizes")?.params).toEqual({
      inside: "120.00 mm × 80.00 mm × 50.00 mm",
      outside: "126.00 mm × 86.00 mm × 56.00 mm",
    });
    // An open box has one board in its height, not two.
    const open = assemble({ length: 120, width: 80, height: 50, thickness: 3, lid: 0 });
    expect(open.s.entityKeys).not.toContain("lid");
    expect(open.s.noteMessages.find((n) => n.key === "boxSizes")?.params?.outside).toBe(
      "126.00 mm × 86.00 mm × 53.00 mm",
    );
  });

  test("boards too thick for the box are said, and still draw", () => {
    const s = new Sketch({ params: { sizeMode: 0, length: 20, width: 20, height: 20, thickness: 12 } });
    closedBox.build(s);
    expect(s.noteMessages.some((n) => n.key === "boxNoRoom")).toBe(true);
    for (const e of s.entities) {
      const b = e.bounds();
      expect(b.max.x - b.min.x).toBeGreaterThan(0);
      expect(b.max.y - b.min.y).toBeGreaterThan(0);
    }
  });
});

function sheet(kind: CADDocument["machineKind"], width: number, height: number, thickness = 3): CADDocument {
  const doc = new CADDocument({ width: width + 100, height: height + 100 });
  doc.machineKind = kind;
  doc.stockRect = { x: 30, y: 40, width, height };
  doc.stockThickness = thickness;
  return doc;
}

describe("on a laser", () => {
  const KERF = 0.15;

  test("one cut, over by half the kerf: every part comes out the size it is drawn", () => {
    const doc = sheet("laser", 600, 400);
    const { group } = runGenerator(doc, closedBox, {}, { createOps: true, kerfWidth: KERF });
    expect(doc.operations).toHaveLength(1);
    const op = doc.operations[0];
    expect(op).toMatchObject({ type: "profile", side: "outside", kerfWidth: KERF });
    const paths = laserOpItems(op, doc).flatMap((i) => (i.kind === "poly" ? [i.pts] : []));
    expect(paths).toHaveLength(6);
    // Each finger's edge, not only the outline's: the beam's path has the same
    // steps as the drawing, every one of them half a kerf to the waste side.
    group.entityIds.forEach((id) => {
      const drawn = (doc.entities.find((e) => e.id === id) as PolylineEntity).points;
      const path = paths.find((p) => distTo(p, drawn[0]) < 1)!;
      for (let i = 0; i < drawn.length; i++) {
        const a = drawn[i];
        const b = drawn[(i + 1) % drawn.length];
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        // Drawing and offset are each rounded to a hundredth of a millimetre.
        expect(Math.abs(distTo(path, m) - KERF / 2)).toBeLessThan(0.0101);
      }
    });
  });

  test("a job 7 box goes on a small laser sheet, whole and apart", () => {
    const doc = sheet("laser", 360, 200, 2.9);
    const params = { length: 120, width: 80, height: 50, thickness: 2.9 };
    const { fits, group } = runGenerator(doc, closedBox, params, { createOps: true });
    expect(fits).toBe(true);
    const ents = group.entityIds.map((id) => doc.entities.find((e) => e.id === id)!);
    const boxes = layoutParts(ents).map((p) => ents[p.outline].bounds());
    expect(boxes).toHaveLength(6);
    const st = stockBox(doc);
    for (const b of boxes) {
      expect(b.min.x).toBeGreaterThan(st.x);
      expect(b.min.y).toBeGreaterThan(st.y);
      expect(b.max.x).toBeLessThan(st.x + st.width);
      expect(b.max.y).toBeLessThan(st.y + st.height);
    }
    for (let i = 0; i < 6; i++)
      for (let j = i + 1; j < 6; j++) {
        const dx = Math.max(boxes[i].min.x - boxes[j].max.x, boxes[j].min.x - boxes[i].max.x);
        const dy = Math.max(boxes[i].min.y - boxes[j].max.y, boxes[j].min.y - boxes[i].max.y);
        expect(Math.max(dx, dy)).toBeGreaterThan(1);
      }
    // The same sheet on a router has no room for the bit between them.
    const mill = sheet("mill", 360, 200, 2.9);
    expect(runGenerator(mill, closedBox, params).fits).toBe(false);
  });
});

function distTo(path: readonly Vec2[], p: Vec2): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    const b = path[(i + 1) % path.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy));
  }
  return best;
}

test("on a router it cuts clean: pre-flight has nothing to say", () => {
  const doc = sheet("mill", 800, 600, 12);
  const params = { length: 200, width: 150, height: 100, thickness: 12, fingerWidth: 25 };
  const { fits } = runGenerator(doc, closedBox, params, { createOps: true });
  expect(fits).toBe(true);
  const found = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
  expect(found.map((f) => f.message)).toEqual([]);
});

test("the bit has to get into the narrowest slot, whatever the library holds", () => {
  const bit = (id: string, diameter: number): ToolDef => ({
    id,
    name: id,
    toolType: "end-mill",
    diameter,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  });
  const doc = sheet("mill", 900, 600, 3);
  // Slots 5.9 mm wide: a quarter inch bit is the nearer size and will not go in.
  const params = { length: 100, width: 100, height: 55, thickness: 3, fingerWidth: 6 };
  runGenerator(doc, closedBox, params, { createOps: true, library: [bit("quarter", 6.35), bit("eighth", 3.175)] });
  expect(doc.operations.map((o) => o.diameter)).toEqual([3.175]);
});

test("the kerf goes on cuts, not on engraving", () => {
  const doc = sheet("laser", 600, 400);
  const build = (kind: "profile-inside" | "engrave") =>
    buildOp(doc, { name: kind, kind, depth: "through" }, [], { kerfWidth: 0.15 });
  expect(build("profile-inside")?.kerfWidth).toBe(0.15);
  expect(build("engrave")?.kerfWidth).toBeUndefined();
});

function open(doc: CADDocument, id: string, editFeatureId?: string): HTMLElement {
  openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: GENERATORS[id], editFeatureId });
  return [...document.querySelectorAll<HTMLElement>(".tp-dialog")].at(-1)!;
}
const kerfRow = (d: HTMLElement) => d.querySelector<HTMLElement>(".gen-kerf");
const kerfField = (d: HTMLElement) => kerfRow(d)!.querySelector("input")!;
const type = (f: HTMLInputElement, v: string) => {
  f.value = v;
  f.dispatchEvent(new Event("input", { bubbles: true }));
  vi.advanceTimersByTime(200);
};
const apply = (d: HTMLElement) => d.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();

describe("the Insert dialog on a laser", () => {
  test("asks for the kerf, warns while there is none, and puts it on the cut", () => {
    vi.useFakeTimers();
    const doc = sheet("laser", 600, 400);
    const d = open(doc, "closed-box");
    expect(kerfField(d).value).toBe("0.00");
    expect(d.textContent).toContain("No kerf width");
    type(kerfField(d), "0.15");
    expect(d.textContent).not.toContain("No kerf width");
    apply(d);
    expect(doc.operations.map((o) => o.kerfWidth)).toEqual([0.15]);
    // The clearance follows the project here as on a router.
    expect(doc.features[0].paramExprs).toEqual({ thickness: "stock", jointClearance: "fit" });
  });

  test("offers the job's own kerf first, then the last one typed", () => {
    const doc = sheet("laser", 600, 400);
    localStorage.setItem(StorageKeys.laserKerf, "0.2");
    expect(kerfField(open(doc, "closed-box")).value).toBe("0.20");
    runGenerator(doc, closedBox, {}, { createOps: true, kerfWidth: 0.12 });
    expect(kerfField(open(doc, "closed-box")).value).toBe("0.12");
  });

  test("a kerf typed is remembered, an untouched one is not rounded", () => {
    localStorage.setItem(StorageKeys.laserKerf, "0.1234");
    const doc = sheet("laser", 600, 400);
    apply(open(doc, "closed-box"));
    expect(doc.operations[0].kerfWidth).toBe(0.1234);
    vi.useFakeTimers();
    const d = open(doc, "closed-box");
    type(kerfField(d), "0.18");
    apply(d);
    expect(localStorage.getItem(StorageKeys.laserKerf)).toBe("0.18");
  });

  test("a kerf that is not a size keeps the dialog open and inserts nothing", () => {
    vi.useFakeTimers();
    const doc = sheet("laser", 600, 400);
    const d = open(doc, "closed-box");
    for (const bad of ["wide", "-0.1"]) {
      type(kerfField(d), bad);
      apply(d);
      expect(d.isConnected, bad).toBe(true);
      expect(doc.features, bad).toHaveLength(0);
    }
  });

  test("with no toolpaths to put it on, it is not asked", () => {
    const doc = sheet("laser", 600, 400);
    const d = open(doc, "closed-box");
    kerfField(d).value = "nonsense";
    const check = d.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    check.checked = false;
    check.dispatchEvent(new Event("change", { bubbles: true }));
    expect(kerfRow(d)!.style.display).toBe("none");
    apply(d);
    expect(doc.features).toHaveLength(1);
    expect(doc.operations).toHaveLength(0);
  });

  test("a router is never asked", () => {
    expect(kerfRow(open(sheet("mill", 600, 400), "closed-box"))).toBeNull();
  });

  test("Edit… says when the toolpath that cuts the part has no kerf, and points there", () => {
    const doc = sheet("laser", 600, 400);
    const { feature } = runGenerator(doc, closedBox, {}, { createOps: true });
    const d = open(doc, "closed-box", feature.id);
    expect(kerfRow(d)).toBeNull();
    expect(d.textContent).toContain("Set Kerf width in that toolpath");
    doc.operations[0].kerfWidth = 0.15;
    expect(open(doc, "closed-box", feature.id).textContent).not.toContain("kerf width");
    // Nothing cuts it: nothing to say.
    doc.operations = [];
    expect(open(doc, "closed-box", feature.id).textContent).not.toContain("kerf width");
  });

  test("a box with grooves says a laser cannot cut them, and names the one it can", () => {
    const laser = sheet("laser", 600, 400);
    for (const id of ["finger-box", "sliding-box"])
      expect(open(laser, id).textContent, id).toMatch(/a laser cannot cut part way.*Closed Box/);
    expect(open(laser, "closed-box").textContent).not.toContain("cannot cut part way");
    expect(open(sheet("mill", 600, 400), "finger-box").textContent).not.toContain("cannot cut part way");
  });
});
