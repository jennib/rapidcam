/**
 * Do a generator's parts FIT EACH OTHER? Each multi-part generator is built,
 * its flat parts are stood up where the finished piece puts them, and the
 * assembly is checked in 3D: no two parts may claim the same material, and the
 * joints that should be solid must be filled.
 *
 * The placements below are written from what the piece IS (a box's front wall
 * stands at the front, its grooved face inward), not read back out of the
 * generator — an assembly derived from the generator's own layout would agree
 * with any mistake in it. See test/helpers/assemblyFit.ts for the model.
 *
 * Every assembly is paired with a control in the other direction, so a check
 * that reads nothing cannot pass: the joints must be FILLED, not merely free of
 * clashes, which an assembly of parts floating apart would also be.
 */
import { describe, expect, test } from "vitest";
import { box } from "../src/generators/box";
import { boxJoint } from "../src/generators/boxJoint";
import { shelf } from "../src/generators/shelf";
import { slidingBox } from "../src/generators/slidingBox";
import { Sketch } from "../src/generators/sketch";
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
  type V3,
  v3,
  worldBounds,
  X,
  Y,
  Z,
} from "./helpers/assemblyFit";

/** A parameter's resolved value after a build (the generator's default when not given). */
function param(s: Sketch, name: string): number {
  const p = s.params.find((q) => q.name === name);
  if (!p) throw new Error(`no parameter "${name}"`);
  return p.value;
}

/** How thick the bottom is: the walls' thickness unless it was given its own. */
const bottomOf = (s: Sketch, walls: number): number =>
  s.params.find((q) => q.name === "bottomThickness")?.value ?? walls;

/** Sample pitch, mm. Fine against a 4–6 mm board; joints are judged on volume. */
const H = 0.5;

/** Is some part's material at `p`? — "does this panel reach into that groove". */
function reaches(parts: readonly PlacedPart[], p: V3, who: string): void {
  const r = 0.1;
  const f = fill(parts, { min: v3(p.x - r, p.y - r, p.z - r), max: v3(p.x + r, p.y + r, p.z + r) }, 0.2);
  expect(f.single, `${who} does not reach (${p.x}, ${p.y}, ${p.z})`).toBeGreaterThan(0);
}

/** A bottom from a thinner board than the walls. */
const THIN = { bottomBoard: 1, bottomThickness: 3 };

describe("finger-joint box", () => {
  function assemble(params: Record<string, number>) {
    const s = new Sketch({ params });
    box.build(s);
    const t = param(s, "thickness");
    const b = bottomOf(s, t);
    // Asked for the inside: a board each side, and under it the bottom, which
    // stands one board up from the walls' lower edge.
    const inside = param(s, "sizeMode") === 1;
    const more = inside ? 2 * t : 0;
    const L = param(s, "length") + more;
    const W = param(s, "width") + more;
    const Ht = param(s, "height") + (inside ? t + b : 0);

    // A wall's own coordinates: its outline's nominal corner is its bottom-left,
    // which is the outline's min corner because every corner comb RECEDES.
    const wall = (name: string, groove: string): FlatPart => {
      const outline = keyedOutline(s, name);
      const o = minCorner(outline);
      return {
        name,
        outline: local(outline, o),
        holes: [],
        pockets: [{ poly: local(keyedOutline(s, groove), o), depth: t / 2 }],
        thickness: t,
      };
    };
    const bottomOutline = keyedOutline(s, "bottom");
    const bottom: FlatPart = {
      name: "bottom",
      outline: local(bottomOutline, minCorner(bottomOutline)),
      holes: [],
      pockets: [],
      thickness: b,
    };

    // Box occupies x 0…L, y 0…W, z 0…Ht. Each wall stands on its bottom edge
    // (flat y = up), grooved face inward.
    const parts = [
      placed(wall("front-wall", "groove-front"), { origin: v3(L, t, 0), u: neg(X), v: Z, w: neg(Y) }),
      placed(wall("back-wall", "groove-back"), { origin: v3(0, W - t, 0), u: X, v: Z, w: Y }),
      placed(wall("left-wall", "groove-left"), { origin: v3(t, 0, 0), u: Y, v: Z, w: neg(X) }),
      placed(wall("right-wall", "groove-right"), { origin: v3(L - t, W, 0), u: neg(Y), v: Z, w: X }),
    ];
    // The bottom sits in the grooves: centred in plan, its underside on the
    // groove's lower wall, `t` above the box's base.
    const bw = Math.max(...bottom.outline.map((p) => p.x));
    const bd = Math.max(...bottom.outline.map((p) => p.y));
    parts.push(placed(bottom, { origin: v3((L - bw) / 2, (W - bd) / 2, t + b), u: X, v: Y, w: neg(Z) }));
    return { parts, L, W, Ht, t, b };
  }

  for (const params of <Record<string, number>[]>[
    {},
    { length: 160, width: 90, height: 55, thickness: 9, fingerWidth: 10 },
    { thickness: 6, jointClearance: 0.4 },
    { sizeMode: 1, length: 100, width: 60, height: 30, thickness: 6, fingerWidth: 12 },
    { length: 160, width: 90, height: 55, thickness: 12, fingerWidth: 12, ...THIN },
    { length: 160, width: 90, height: 55, thickness: 6, fingerWidth: 12, bottomBoard: 1, bottomThickness: 9 },
  ]) {
    test(`no two parts claim the same wood (${JSON.stringify(params)})`, () => {
      const cs = clashes(assemble(params).parts, H);
      expect(cs, describeClashes(cs)).toEqual([]);
    });
  }

  test("every corner joint is solid wood, top to bottom", () => {
    const { parts, L, W, Ht, t } = assemble({});
    // The four t×t corner columns are where the fingers interleave. Each must be
    // filled exactly once all the way up — a gap is a missing finger, a double a
    // finger landing on a finger.
    for (const [x0, y0] of [
      [0, 0],
      [L - t, 0],
      [0, W - t],
      [L - t, W - t],
    ]) {
      const f = fill(parts, { min: v3(x0, y0, 0), max: v3(x0 + t, y0 + t, Ht) }, H);
      expect(f.multi).toBe(0);
      expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
      expect(f.single).toBeGreaterThan(0);
    }
  });

  test("the bottom reaches into every groove", () => {
    for (const params of [{}, { thickness: 12, fingerWidth: 12, ...THIN }]) {
      const { parts, L, W, t, b } = assemble(params);
      // Halfway along each wall, inside the groove (between the wall's inner face
      // and the groove floor t/2 deeper), at the bottom's mid-thickness. Without
      // this the bottom could "fit" by being too small to reach.
      const z = t + b / 2;
      reaches(parts, v3(L / 2, 0.75 * t, z), "bottom (front groove)");
      reaches(parts, v3(L / 2, W - 0.75 * t, z), "bottom (back groove)");
      reaches(parts, v3(0.75 * t, W / 2, z), "bottom (left groove)");
      reaches(parts, v3(L - 0.75 * t, W / 2, z), "bottom (right groove)");
    }
  });

  test("the groove leaves the bottom its clearance and no more", () => {
    const { parts, t, b, L } = assemble({ thickness: 12, fingerWidth: 12, jointClearance: 0.2, ...THIN });
    // Just above the bottom and its clearance, the wall is whole again.
    reaches(parts, v3(L / 2, 0.75 * t, t + b + 0.2 + 0.15), "front wall above the groove");
    reaches(parts, v3(L / 2, 0.75 * t, t - 0.15), "front wall below the groove");
  });

  test("asked for the inside, the space inside is that size", () => {
    const t = 6;
    const { parts } = assemble({ sizeMode: 1, length: 100, width: 60, height: 30, thickness: t, fingerWidth: 12 });
    expectClearSpace(parts, v3(t, t, 2 * t), v3(t + 100, t + 60, 2 * t + 30), true);
    const thin = assemble({ sizeMode: 1, length: 100, width: 60, height: 30, thickness: t, fingerWidth: 12, ...THIN });
    expectClearSpace(thin.parts, v3(t, t, t + 3), v3(t + 100, t + 60, t + 3 + 30), true);
  });
});

/** Nothing in the box between `lo` and `hi`, and wood just past each face named. */
function expectClearSpace(parts: readonly PlacedPart[], lo: V3, hi: V3, openTop = false): void {
  const f = fill(parts, { min: lo, max: hi }, 1);
  expect(f.single + f.multi, "something inside the box").toBe(0);
  const m = v3((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2);
  reaches(parts, v3(lo.x - 0.25, m.y, m.z), "left wall's inside face");
  reaches(parts, v3(hi.x + 0.25, m.y, m.z), "right wall's inside face");
  reaches(parts, v3(m.x, lo.y - 0.25, m.z), "front wall's inside face");
  reaches(parts, v3(m.x, hi.y + 0.25, m.z), "back wall's inside face");
  reaches(parts, v3(m.x, m.y, lo.z - 0.25), "bottom's top face");
  // An open box is as deep as its walls are tall: wood right up to the rim.
  if (openTop) reaches(parts, v3(lo.x - 0.25, m.y, hi.z - 0.25), "wall at the rim");
}

test("the finger box is the size asked for, inside or outside", () => {
  const size = { length: 100, width: 60, height: 30, thickness: 6, fingerWidth: 12 };
  const inner = new Sketch({ params: { ...size, sizeMode: 1 } });
  box.build(inner);
  const outer = new Sketch({ params: { ...size, length: 112, width: 72, height: 42 } });
  box.build(outer);
  // The same box, asked for both ways, is the same parts.
  for (const k of ["front-wall", "left-wall", "bottom", "groove-front"])
    expect(keyedOutline(inner, k), k).toEqual(keyedOutline(outer, k));
  expect(inner.noteMessages.find((n) => n.key === "boxSizes")?.params).toEqual({
    inside: "100.00 mm × 60.00 mm × 30.00 mm",
    outside: "112.00 mm × 72.00 mm × 42.00 mm",
  });
});

describe("sliding-lid box", () => {
  /**
   * Built like the finger box: the box occupies x 0…outerL, y 0…outerW (front
   * at y 0), z 0…its full height, each wall standing on its bottom edge with
   * its grooved face inward. The lid lies in its tracks, top face up, its front
   * edge (flat y 0) toward the front.
   */
  function assemble(params: Record<string, number>, lidOut = 0) {
    const s = new Sketch({ params });
    slidingBox.build(s);
    const t = param(s, "thickness");
    const b = bottomOf(s, t);
    const lc = param(s, "lidClearance");
    // Asked for the outside: take off a board each side, and in height the bottom
    // and the board under it, the lid's board and the play in its track.
    const outside = param(s, "sizeMode") === 0;
    const length = param(s, "length") - (outside ? 2 * t : 0);
    const width = param(s, "width") - (outside ? 2 * t : 0);
    const height = param(s, "height") - (outside ? 2 * t + b + lc : 0);
    const outerL = length + 2 * t;
    const outerW = width + 2 * t;

    const part = (name: string, pockets: string[], holes: string[] = []): FlatPart => {
      const o = minCorner(keyedOutline(s, name));
      return {
        name,
        outline: local(keyedOutline(s, name), o),
        holes: holes.map((h) => local(keyedOutline(s, h), o)),
        pockets: pockets.map((k) => ({ poly: local(keyedOutline(s, k), o), depth: t / 2 })),
        thickness: t,
      };
    };

    const parts: PlacedPart[] = [
      placed(part("front-wall", ["groove-bottom-front"]), { origin: v3(outerL, t, 0), u: neg(X), v: Z, w: neg(Y) }),
      placed(part("back-wall", ["groove-bottom-back", "groove-lid-back"]), {
        origin: v3(0, outerW - t, 0),
        u: X,
        v: Z,
        w: Y,
      }),
      placed(part("left-wall", ["groove-bottom-left", "groove-lid-left"]), { origin: v3(t, 0, 0), u: Y, v: Z, w: neg(X) }),
      placed(part("right-wall", ["groove-bottom-right", "groove-lid-right"]), {
        origin: v3(outerL - t, outerW, 0),
        u: neg(Y),
        v: Z,
        w: X,
      }),
    ];
    const totalH = Math.max(...keyedOutline(s, "back-wall").map((p) => p.y)) - minCorner(keyedOutline(s, "back-wall")).y;
    const frontH = Math.max(...keyedOutline(s, "front-wall").map((p) => p.y)) - minCorner(keyedOutline(s, "front-wall")).y;

    // The bottom rests on its grooves' lower wall, t above the base, centred.
    const bottom = { ...part("bottom-panel", []), thickness: b };
    const bw = Math.max(...bottom.outline.map((p) => p.x));
    const bd = Math.max(...bottom.outline.map((p) => p.y));
    parts.push(placed(bottom, { origin: v3(outerL / 2 - bw / 2, outerW / 2 - bd / 2, t + b), u: X, v: Y, w: neg(Z) }));

    // The lid rides in its tracks, which start where the front wall stops.
    // Pushed fully home its back edge is on the back track's floor; `lidOut`
    // slides it that far out toward the front.
    const has = (k: string) => s.entityKeys.includes(k);
    const lid = part("lid-panel", has("thumb-recess") ? ["thumb-recess"] : [], has("thumb-hole") ? ["thumb-hole"] : []);
    const lw = Math.max(...lid.outline.map((p) => p.x));
    const ld = Math.max(...lid.outline.map((p) => p.y));
    const trackLow = frontH;
    parts.push(
      placed(lid, {
        origin: v3(outerL / 2 - lw / 2, outerW - t / 2 - ld - lidOut, trackLow + t),
        u: X,
        v: Y,
        w: neg(Z),
      }),
    );
    return { parts, t, b, lc, length, width, height, outerL, outerW, totalH, frontH, trackLow, ld };
  }

  for (const params of <Record<string, number>[]>[
    {},
    { length: 200, width: 60, height: 40, thickness: 6, fingerW: 10 },
    { thumbPull: 2, jointClearance: 0, lidClearance: 0 },
    { thumbPull: 0, length: 90, width: 90, height: 30, thickness: 3, fingerW: 5 },
    { sizeMode: 0, length: 160, width: 90, height: 70, thickness: 6, fingerW: 10 },
    { length: 120, width: 90, height: 40, thickness: 9, fingerW: 10, ...THIN },
  ]) {
    test(`no two parts claim the same wood (${JSON.stringify(params)})`, () => {
      const cs = clashes(assemble(params).parts, H);
      expect(cs, describeClashes(cs)).toEqual([]);
    });
  }

  test("every corner joint is solid wood up to the top of its front or back wall", () => {
    const { parts, t, outerL, outerW, totalH, frontH } = assemble({ jointClearance: 0 });
    for (const [x0, y0, top] of [
      [0, 0, frontH],
      [outerL - t, 0, frontH],
      [0, outerW - t, totalH],
      [outerL - t, outerW - t, totalH],
    ]) {
      const f = fill(parts, { min: v3(x0, y0, 0), max: v3(x0 + t, y0 + t, top) }, H);
      expect(f.multi, `clash in the corner at x ${x0}, y ${y0}`).toBe(0);
      expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
    }
  });

  test("the bottom and the lid reach into every groove they ride in", () => {
    const { parts, t, b, outerL, outerW, trackLow } = assemble({ thickness: 9, ...THIN });
    const zb = t + b / 2;
    reaches(parts, v3(outerL / 2, 0.75 * t, zb), "bottom (front groove)");
    reaches(parts, v3(outerL / 2, outerW - 0.75 * t, zb), "bottom (back groove)");
    reaches(parts, v3(0.75 * t, outerW / 2, zb), "bottom (left groove)");
    reaches(parts, v3(outerL - 0.75 * t, outerW / 2, zb), "bottom (right groove)");
    const zl = trackLow + t / 2;
    reaches(parts, v3(outerL / 2, outerW - 0.75 * t, zl), "lid (back track)");
    reaches(parts, v3(0.75 * t, outerW / 2, zl), "lid (left track)");
    reaches(parts, v3(outerL - 0.75 * t, outerW / 2, zl), "lid (right track)");
  });

  test("asked for the outside, the closed box is that size", () => {
    const { parts } = assemble({ sizeMode: 0, length: 160, width: 90, height: 70, thickness: 6, fingerW: 10, ...THIN });
    const boxes = parts.map(worldBounds);
    const lo = (k: "x" | "y" | "z") => Math.min(...boxes.map((b) => b.min[k]));
    const hi = (k: "x" | "y" | "z") => Math.max(...boxes.map((b) => b.max[k]));
    expect(boxes.length).toBe(6);
    for (const [k, size] of [["x", 160], ["y", 90], ["z", 70]] as const) {
      expect(lo(k), k).toBeCloseTo(0, 6);
      expect(hi(k), k).toBeCloseTo(size, 6);
    }
  });

  test("the lid slides all the way out over the front wall without catching", () => {
    const { ld } = assemble({});
    // Every position from home to fully out: a stop anywhere is a lid that jams.
    for (let out = 0; out <= ld; out += 2) {
      const cs = clashes(assemble({}, out).parts, H);
      expect(cs, `lid ${out} mm out:\n${describeClashes(cs)}`).toEqual([]);
    }
  });

  test("the inside is the size asked for", () => {
    for (const params of <Record<string, number>[]>[
      {},
      { length: 200, width: 60, height: 40, thickness: 6, fingerW: 10 },
      { length: 200, width: 60, height: 40, thickness: 6, fingerW: 10, ...THIN },
    ]) {
      const { parts, t, b, length, width, height } = assemble(params);
      // Clear space: between the walls' inside faces, from the bottom's top face
      // (t + b up) to the lid's underside.
      const floor = t + b;
      const inside = { min: v3(t, t, floor), max: v3(t + length, t + width, floor + height) };
      const f = fill(parts, inside, 1);
      expect(f.single + f.multi, "something inside the box").toBe(0);
      // ...and it is no bigger: just past each face is wood.
      const mid = v3(t + length / 2, t + width / 2, floor + height / 2);
      reaches(parts, v3(t - 0.25, mid.y, mid.z), "left wall's inside face");
      reaches(parts, v3(t + length + 0.25, mid.y, mid.z), "right wall's inside face");
      reaches(parts, v3(mid.x, t - 0.25, t + 0.5), "front wall's inside face");
      reaches(parts, v3(mid.x, t + width + 0.25, mid.z), "back wall's inside face");
      reaches(parts, v3(mid.x, mid.y, floor - 0.25), "bottom's top face");
      reaches(parts, v3(mid.x, mid.y, floor + height + 0.25), "lid's underside");
    }
  });
});

describe("cabinet shelf / dado", () => {
  /**
   * Cabinet: x across (the sides' inside faces at 0 and at the shelf span), y
   * front to back (front at 0), z up. A side's dados are cut in its inside face
   * with the blind stop at the front (flat x = 0). The left side stands with its
   * flat bottom down; the right side is the same cut part turned end over end,
   * which keeps its front at the front and its dados inward — the only way one
   * cut part can serve as the other side without being mirrored.
   */
  function assemble(params: Record<string, number>) {
    const s = new Sketch({ params });
    shelf.build(s);
    const t = param(s, "thickness");
    const height = param(s, "height");
    const span = param(s, "shelfWidth");
    const dd = param(s, "dadoDepth");
    const depth = param(s, "depth");

    const keys = s.entityKeys.filter((k): k is string => k !== undefined);
    const dadoKeys = (side: string) => keys.filter((k) => k.startsWith(`dado-${side}-`));
    const sidePart = (name: string, side: string): FlatPart => {
      const o = minCorner(keyedOutline(s, name));
      return {
        name,
        outline: local(keyedOutline(s, name), o),
        holes: [],
        pockets: dadoKeys(side).map((k) => ({ poly: local(keyedOutline(s, k), o), depth: dd })),
        thickness: t,
      };
    };
    const parts: PlacedPart[] = [
      placed(sidePart("side-left", "left"), { origin: v3(0, 0, 0), u: Y, v: Z, w: neg(X) }),
      // Heights the user set are not the same from both ends, so that right side
      // is drawn as a mirror image: it stands on its own bottom edge, front (flat
      // x = depth) to the front.
      param(s, "shelfPlacement") === 1
        ? placed(sidePart("side-right", "right"), { origin: v3(span, depth, 0), u: neg(Y), v: Z, w: X })
        : placed(sidePart("side-right", "right"), { origin: v3(span, 0, height), u: Y, v: neg(Z), w: X }),
    ];
    // Each shelf sits in the dado of the same index, its notched edge (flat
    // y = depth) at the cabinet front, its ends dd into each side.
    const sideMin = minCorner(keyedOutline(s, "side-left"));
    const shelfKeys = keys.filter((k) => k.startsWith("shelf-") || k.startsWith("panel-"));
    const dados = dadoKeys("left");
    expect(shelfKeys.length).toBe(dados.length);
    shelfKeys.forEach((k, i) => {
      const o = minCorner(keyedOutline(s, k));
      const sy = minCorner(keyedOutline(s, dados[i])).y - sideMin.y;
      parts.push(
        placed(
          { name: k, outline: local(keyedOutline(s, k), o), holes: [], pockets: [], thickness: t },
          { origin: v3(-dd, depth, sy), u: X, v: neg(Y), w: Z },
        ),
      );
    });
    return { parts, span, dd, depth };
  }

  for (const params of <Record<string, number>[]>[
    {},
    { blindDado: 0 },
    { topBottomRabbet: 0 },
    { blindDado: 0, topBottomRabbet: 0, shelfCount: 4 },
    { shelfPlacement: 1, shelfAt1: 150, shelfAt2: 420 },
    { shelfPlacement: 1, shelfAt1: 150, shelfAt2: 420, blindDado: 0, jointClearance: 0.3 },
    { shelfSetback: 40 },
    { shelfSetback: 40, blindDado: 0 },
    { shelfSetback: 40, topBottomRabbet: 0 },
    { shelfSetback: 40, shelfPlacement: 1, shelfAt1: 150, shelfAt2: 420 },
  ]) {
    test(`no two parts claim the same wood (${JSON.stringify(params)})`, () => {
      const cs = clashes(assemble(params).parts, 1);
      expect(cs, describeClashes(cs)).toEqual([]);
    });
  }

  // The second set is lopsided on purpose: a right side turned end over end
  // would hold its shelves at 600 − 150 and 600 − 420.
  test.each([
    {},
    { shelfPlacement: 1, shelfAt1: 150, shelfAt2: 420 },
    { shelfSetback: 40 },
    { shelfSetback: 40, shelfPlacement: 1, shelfAt1: 150, shelfAt2: 420 },
  ])("every shelf end sits in its dado on both sides (%o)", (params) => {
    const { parts, dd, span, depth } = assemble(params as Record<string, number>);
    const shelves = parts.filter((p) => p.name.startsWith("shelf-") || p.name.startsWith("panel-"));
    expect(shelves.length).toBeGreaterThan(0);
    for (const sh of shelves) {
      const z = sh.frame.origin.z + sh.thickness / 2;
      reaches(parts, v3(-dd / 2, depth / 2, z), `${sh.name} (left dado)`);
      reaches(parts, v3(span + dd / 2, depth / 2, z), `${sh.name} (right dado)`);
    }
  });
});

describe("box-joint panel", () => {
  /**
   * Two copies meet at a right angle along their combed edges: A stands up (x
   * along the comb, the comb at the top), B lies flat on top of it, turned end
   * for end so its comb reads backwards. The t × t bar along the joint is where
   * the fingers interleave.
   */
  function assemble(params: Record<string, number>) {
    const s = new Sketch({ params });
    boxJoint.build(s);
    const t = param(s, "thickness");
    const W = param(s, "width");
    const Hh = param(s, "height");
    const outline = keyedOutline(s, "panel");
    const flat = (name: string): FlatPart => ({
      name,
      outline: local(outline, minCorner(outline)),
      holes: [],
      pockets: [],
      thickness: t,
    });
    const parts = [
      placed(flat("A"), { origin: v3(0, 0, 0), u: X, v: Z, w: Y }),
      placed(flat("B"), { origin: v3(W, Hh, Hh), u: neg(X), v: neg(Y), w: neg(Z) }),
    ];
    return { parts, t, W, Hh };
  }

  for (const params of <Record<string, number>[]>[{}, { fingers: 4, width: 80, thickness: 9 }, { fingers: 8, jointClearance: 0.3 }]) {
    test(`a flipped copy meshes without a clash (${JSON.stringify(params)})`, () => {
      const cs = clashes(assemble(params).parts, H);
      expect(cs, describeClashes(cs)).toEqual([]);
    });
  }

  test("the corner is solid wood along the whole joint", () => {
    const { parts, t, W, Hh } = assemble({});
    const f = fill(parts, { min: v3(0, 0, Hh - t), max: v3(W, t, Hh) }, H);
    expect(f.multi).toBe(0);
    expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
  });

  test("an odd count is the documented exception: tabs meet tabs", () => {
    // The generator warns about this rather than changing the count. The check
    // must see it, or it would not see a real mis-phased joint either.
    expect(clashes(assemble({ fingers: 5 }).parts, H).length).toBeGreaterThan(0);
  });
});
