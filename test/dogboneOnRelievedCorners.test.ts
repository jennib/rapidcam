/**
 * A toolpath's dog-bone on a shape whose corners are already relieved.
 *
 * Reported 2026-12-26: a finger joint draws a dog-bone into each inside corner, and the
 * toolpath's own Corner overcut was on as well. In the round relief the cutter's path
 * has a sharp turn with no corner of the part in front of it. It was taken for a 25°
 * corner, and the program drove 5.8 mm into the fingers to reach its tip.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { checkMachinability } from "../src/cam/machinability";
import { collectClosedLoops } from "../src/cam/loops";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { resolveOrigin } from "../src/model/document";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings, type FingerFillet } from "../src/model/fingerJoint";

const DIA = 3.175;
const R = DIA / 2;

type Corner = CAMOperation["cornerStyle"];

/** The reported design. */
function joined(fillet: FingerFillet, filletR: number, cornerStyle: Corner, over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  doc.stockThickness = 6;
  const a = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 70, y: 120 }));
  const b = doc.add(new RectEntity({ x: 80, y: 50 }, { x: 100, y: 120 }));
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("mm", 6),
    fingerW: 8,
    gapW: 8,
    borderW: 6,
    allowance: 0.4,
    fillet,
    filletR,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  expect(doc.fingerJointProblems.size).toBe(0);
  doc.operations.push({
    id: "op",
    name: "Profile",
    type: "profile",
    side: "outside",
    entityIds: [a.id, b.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: DIA,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -6,
    stepdown: 6,
    stepover: 0.4,
    cornerStyle,
    ...over,
  });
  return doc;
}

const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};

const inside = (p: Vec2, ring: Vec2[]): boolean => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
};

/** Where the posted program sends the cutter's centre, in the drawing. */
function postedPoints(doc: CADDocument): Vec2[] {
  const { ox, oy } = resolveOrigin(doc);
  const pts = generateGCode(doc.operations, doc)
    .split("\n")
    .map((l) => /^G[123] X(-?[\d.]+) Y(-?[\d.]+)/.exec(l))
    .filter((m) => m !== null)
    .map((m) => ({ x: Number(m[1]) + ox, y: Number(m[2]) + oy }));
  expect(pts.length).toBeGreaterThan(20); // CONTROL: the program was read
  return pts;
}

/** How far the cutter goes past the drawn outlines, at its worst, in the posted program. */
function deepestGouge(doc: CADDocument, keepInside = true): number {
  const rings = collectClosedLoops(doc.entities).map((l) => l.verts);
  expect(rings.length).toBe(doc.fingerJoints.length ? 2 : 1);
  const pts = postedPoints(doc);
  let worst = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    for (const ring of rings) {
      const d = Math.min(...ring.map((v, i) => distToSeg(p, v, ring[(i + 1) % ring.length])));
      const inPart = inside(p, ring) === keepInside;
      // Only the outline the cutter is at: for an inside cut the other part is elsewhere.
      if (!keepInside && d > 2 * DIA) continue;
      worst = Math.max(worst, inPart ? R + d : R - d);
    }
  }
  return worst;
}

describe("a dog-bone toolpath on a joint that is already relieved", () => {
  it("the reported design stays out of the fingers", () => {
    expect(deepestGouge(joined("dogbone", 1.6, "dogbone"))).toBeLessThan(0.05);
  });

  // Reliefs the bit fits: its own radius, just over it, and well over it.
  for (const fillet of ["dogbone", "tbone-base", "tbone-finger"] as const)
    for (const filletR of [1.5875, 1.6, 1.75, 2])
      for (const style of ["dogbone", "tbone"] as const)
        it(`${fillet} R${filletR} in the joint, ${style} on the toolpath`, () => {
          const plain = deepestGouge(joined(fillet, filletR, "none"));
          expect(plain).toBeLessThan(0.05); // CONTROL: the measure is right without it
          expect(deepestGouge(joined(fillet, filletR, style))).toBeLessThan(0.1);
        });

  // A relief the bit cannot get into is no relief: the corner is as closed to it as a
  // square one, and gets the overcut a square one gets.
  describe("a relief too small for the bit", () => {
    /** Wood left between the cutter and the first gap's inside corner. */
    const left = (doc: CADDocument): number =>
      Math.min(...postedPoints(doc).map((p) => Math.hypot(p.x - 64, p.y - 65.1))) - R;

    for (const fillet of ["dogbone", "tbone-base", "tbone-finger"] as const)
      for (const filletR of [0.3, 0.6, 0.9, 1.2, 1.4, 1.5, 1.55])
        it(`${fillet} R${filletR}: the toolpath's overcut clears the corner, and cuts no more than in a square one`, () => {
          expect(left(joined(fillet, filletR, "none")), "CONTROL: without it").toBeGreaterThan(0.6);
          for (const style of ["dogbone", "tbone"] as const) {
            const doc = joined(fillet, filletR, style);
            expect(left(doc), style).toBeLessThan(0.01);
            expect(deepestGouge(doc), style).toBeLessThan(deepestGouge(joined("none", 0, style)) + 0.01);
            expect(checkMachinability(doc), `${style}: it closes, so nothing is said`).toEqual([]);
          }
          expect(checkMachinability(joined(fillet, filletR, "none")).map((f) => f.code)).toEqual([
            "finger-joint-relief-tighter-than-tool",
          ]);
        });
  });

  it("with a finishing allowance too", () => {
    const over = { finishPass: true, finishAllowance: 0.3 };
    expect(deepestGouge(joined("dogbone", 1.6, "dogbone", over))).toBeLessThan(0.05);
  });

  it("CONTROL: a joint without relief of its own still gets it from the toolpath", () => {
    // R(1 − 1/√2): the cutter's edge at the square corner, its flanks in the two walls.
    const want = R * (1 - Math.SQRT1_2);
    expect(deepestGouge(joined("none", 0, "dogbone"))).toBeCloseTo(want, 1);
    const over = { finishPass: true, finishAllowance: 0.3 };
    expect(deepestGouge(joined("none", 0, "dogbone", over))).toBeCloseTo(want, 1);
  });

  it("the 3D preview shows the same", () => {
    const carved = (doc: CADDocument): number => {
      const hm = rasterizeStock(doc.operations, doc);
      let n = 0;
      for (const z of hm.data) if (z < hm.stockT - 1e-6) n++;
      return n;
    };
    const plain = carved(joined("dogbone", 1.6, "none"));
    expect(plain).toBeGreaterThan(0);
    expect(carved(joined("dogbone", 1.6, "dogbone"))).toBe(plain);
    expect(carved(joined("none", 0, "dogbone"))).toBeGreaterThan(carved(joined("none", 0, "none")));
  });
});

describe("a pocket and an inside profile of a jointed shape", () => {
  for (const type of ["pocket", "profile"] as const)
    it(`${type}: nothing is driven past the wall where the shape has no corner`, () => {
      const doc = joined("dogbone", 1.6, "dogbone", { type, side: "inside" });
      // Square outer corners are relieved; nothing goes farther than that.
      expect(deepestGouge(doc, false)).toBeLessThan(R * (1 - Math.SQRT1_2) + 0.05);
      expect(deepestGouge(doc, false)).toBeGreaterThan(0.3); // CONTROL: those are
    });
});
