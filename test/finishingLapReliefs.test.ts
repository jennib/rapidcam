/**
 * A finishing pass on a part with corner reliefs, such as a finger joint's.
 *
 * Roughing leaves a little wood on the wall and the last lap skims it off, which is
 * what brings a part to size when a loaded bit bends off its line. The bit fits a
 * relief exactly, so roughing, a finishing allowance farther out, could not get in.
 * That was taken for a notch the last lap would meet in solid wood, and the WHOLE
 * part was roughed to size: at the default allowance a finger joint got no skim.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { NO_ROOM_FOR_ALLOWANCE } from "../src/cam/profileOffset";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { FingerFillet } from "../src/model/fingerJoint";

const BIT = 3.175;
const DEPTH = 6;
const STEP = 1.9;
const ALLOWANCES = [0.05, 0.1, 0.2, 0.254, 0.3, 0.5];
const FILLETS = ["dogbone", "tbone-base", "tbone-finger"] as const;

interface Pt {
  x: number;
  y: number;
}

/** Two boards with a finger joint between them, both profiled with a finishing pass. */
function joint(fillet: FingerFillet, extra: Partial<CAMOperation>) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = DEPTH;
  const a = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 71, y: 107 })) as RectEntity;
  const b = doc.add(new RectEntity({ x: 90, y: 40 }, { x: 116, y: 107 })) as RectEntity;
  doc.fingerJoints.push({
    id: "fj",
    fingerW: 12.7,
    gapW: 12.7,
    borderW: 6.35,
    allowance: 0.2,
    depthA: DEPTH,
    depthB: DEPTH,
    depthFromSheet: true,
    fillet,
    filletR: BIT / 2,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  doc.operations.push({
    ...DEFAULTS,
    id: "op",
    name: "Cut",
    type: "profile",
    side: "outside",
    entityIds: [a.id, b.id],
    diameter: BIT,
    depth: -DEPTH,
    stepdown: STEP,
    toolNumber: 1,
    ...extra,
  } as CAMOperation);
  return { doc, parts: [a, b] };
}

/** Every point the bit feeds through, 0.05 mm apart, with its depth, in order. */
function fed(gcode: string): (Pt & { z: number })[] {
  let [x, y, z] = [0, 0, 9];
  const out: (Pt & { z: number })[] = [];
  for (const line of gcode.split("\n")) {
    const code = line.replace(/;.*/, "");
    const word = (c: string, was: number) =>
      Number(new RegExp(`${c}(-?[\\d.]+)`).exec(code)?.[1] ?? was);
    const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
    if (/^G[123]\b/.test(code)) {
      const [cx, cy] = [x + word("I", 0), y + word("J", 0)];
      const r = Math.hypot(x - cx, y - cy);
      const from = Math.atan2(y - cy, x - cx);
      let turn = Math.atan2(ny - cy, nx - cx) - from;
      if (code.startsWith("G2") && turn >= 0) turn -= 2 * Math.PI;
      if (code.startsWith("G3") && turn <= 0) turn += 2 * Math.PI;
      const arc = !code.startsWith("G1");
      const len = arc ? Math.abs(turn) * r : Math.hypot(nx - x, ny - y);
      const n = Math.max(1, Math.ceil(len / 0.05));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        out.push({
          x: arc ? cx + r * Math.cos(from + turn * t) : x + (nx - x) * t,
          y: arc ? cy + r * Math.sin(from + turn * t) : y + (ny - y) * t,
          z: z + (nz - z) * t,
        });
      }
    }
    [x, y, z] = [nx, ny, nz];
  }
  return out;
}

function toOutline(p: Pt, v: readonly Pt[]): number {
  let best = Number.POSITIVE_INFINITY;
  v.forEach((a, i) => {
    const b = v[(i + 1) % v.length];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1);
    const c = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(p.x - a.x - c * dx, p.y - a.y - c * dy));
  });
  return best;
}

const cases = FILLETS.flatMap((f) => ALLOWANCES.map((a) => [f, a] as const));

describe("a finishing pass on a finger joint with corner reliefs", () => {
  it.each(cases)("%s, %s mm: leaves its allowance on the walls", (fillet, allowance) => {
    const { doc, parts } = joint(fillet, { finishPass: true, finishAllowance: allowance });
    const gcode = generateGCode(doc.operations, doc, {});
    expect(gcode).not.toContain(NO_ROOM_FOR_ALLOWANCE);
    // The first board's left wall, away from the joint: roughed out, then to size.
    const left = parts[0].bounds().min.x - BIT / 2;
    const at = fed(gcode).filter((p) => p.y > 60 && p.y < 80 && p.x < left + 0.01);
    // Offsets are good to a hundredth, so the two laps are told apart, not matched exactly.
    const laps = at.map((p) => p.x - left);
    const near = (want: number) => laps.filter((d) => Math.abs(d - want) < 0.012).length;
    expect(near(0), "to size").toBeGreaterThan(0);
    expect(near(-allowance), "an allowance out").toBeGreaterThan(near(0));
    expect(near(0) + near(-allowance), "and nowhere else").toBe(laps.length);
  });

  it.each(cases)("%s, %s mm: the last lap meets no solid wood in a relief", (fillet, allowance) => {
    const { doc } = joint(fillet, { finishPass: true, finishAllowance: allowance });
    const pts = fed(generateGCode(doc.operations, doc, {}));
    const bottom = pts.filter((p) => p.z < -DEPTH + 1e-6);
    const above = pts.filter((p) => p.z > -DEPTH + 1e-6 && p.z < -DEPTH + STEP + 1e-6);
    const limit = Math.max(3 * allowance, BIT / 8) + 0.06;
    // The pass before, by 1 mm square, so each point is compared with its neighbours only.
    const cell = (x: number, y: number) => `${Math.floor(x)},${Math.floor(y)}`;
    const grid = new Map<string, Pt[]>();
    for (const p of above) {
      const key = cell(p.x, p.y);
      grid.set(key, [...(grid.get(key) ?? []), p]);
    }
    const around = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => [i, j]));
    const far = bottom.filter(
      (p) =>
        !around.some(([i, j]) =>
          grid.get(cell(p.x + i, p.y + j))?.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < limit),
        ),
    );
    expect(far).toEqual([]);
  });

  it.each(cases)("%s, %s mm: no pass cuts into the part", (fillet, allowance) => {
    const { doc, parts } = joint(fillet, { finishPass: true, finishAllowance: allowance });
    const outlines = parts.map((p) => p.outlinePoints());
    const nearest = (job: CADDocument) =>
      Math.min(
        ...fed(generateGCode(job.operations, job, {}))
          .filter((p) => p.z < -0.01)
          .map((p) => Math.min(...outlines.map((o) => toOutline(p, o)))),
      );
    // 0.05 mm is how far an arc may stray from the path it replaces (cam/arcfit.ts).
    const control = nearest(joint(fillet, {}).doc);
    expect(control, "control: without a finishing pass").toBeGreaterThan(BIT / 2 - 0.05);
    expect(control, "control: without a finishing pass").toBeLessThan(BIT / 2 + 0.01);
    expect(nearest(doc)).toBeGreaterThan(BIT / 2 - 0.05);
  });

  it("is still cut to the same size as without a finishing pass", () => {
    const reach = (extra: Partial<CAMOperation>) => {
      const { doc, parts } = joint("dogbone", extra);
      const o = parts[0].outlinePoints();
      const all = fed(generateGCode(doc.operations, doc, {}));
      // Per outline vertex, how close the bit ever came.
      return o.map((v) => Math.min(...all.map((p) => Math.hypot(p.x - v.x, p.y - v.y))));
    };
    const plain = reach({});
    const finished = reach({ finishPass: true, finishAllowance: 0.2 });
    for (const [i, d] of finished.entries()) expect(d, `corner ${i}`).toBeCloseTo(plain[i], 1);
  });
});
