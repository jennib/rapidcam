/**
 * Do two finger-jointed boards go together as they are CUT?
 *
 * The other joint tests look at the drawing, and the drawing was right. The program was
 * not: a corner relief the bit's own size is a way in with no room to spare, and its arc,
 * drawn as short straight lines, was a few hundredths narrower than the bit. The bit
 * turned back early and left 0.13 mm of wood in every inside corner of the inch defaults,
 * against 0.127 mm of clearance, and nothing said so.
 *
 * So this follows the bit's centre through the posted program, and asks whether it has
 * cleared the place each corner of the other board's fingers goes to.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { profileOffset } from "../src/cam/profileOffset";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
import { defaultJointSettings, type FingerJointSettings, fingerLayout } from "../src/model/fingerJoint";
import { bakeJoints } from "../src/model/fingerJointEdit";

const T = 6;
const L = 101.6;
/** The joint edges: board A's right side, board B's left. */
const AX = 80;
const BX = 120;
const Y0 = 40;

function boards(settings: Partial<FingerJointSettings>) {
  const doc = new CADDocument({ width: 300, height: 300 }, "mm");
  doc.stockThickness = T;
  const a = doc.add(new RectEntity({ x: AX - 40, y: Y0 }, { x: AX, y: Y0 + L }));
  const b = doc.add(new RectEntity({ x: BX, y: Y0 }, { x: BX + 40, y: Y0 + L }));
  const s = { ...defaultJointSettings("in", T), ...settings };
  doc.fingerJoints.push({
    id: "fj",
    ...s,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  expect([...doc.fingerJointProblems]).toEqual([]);
  return { doc, ids: [a.id, b.id], s };
}

const cut = (entityIds: string[], diameter: number, over: Partial<CAMOperation> = {}): CAMOperation => ({
  ...(DEFAULTS as unknown as CAMOperation),
  id: "op",
  name: "Cut",
  type: "profile",
  side: "outside",
  entityIds,
  diameter,
  depth: -T,
  stepdown: 3,
  toolNumber: 1,
  ...over,
});

/** The straight and curved moves at full depth, as short straight ones. */
function fullDepth(gcode: string): [Vec2, Vec2][] {
  let [x, y, z] = [0, 0, 9];
  const out: [Vec2, Vec2][] = [];
  for (const line of gcode.split("\n")) {
    const code = line.replace(/;.*/, "");
    const word = (c: string, was: number) => Number(new RegExp(`${c}(-?[\\d.]+)`).exec(code)?.[1] ?? was);
    const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
    if (/^G[123]\b/.test(code) && z <= -T && nz <= -T) {
      if (/^G1/.test(code)) out.push([{ x, y }, { x: nx, y: ny }]);
      else {
        const [cx, cy] = [x + word("I", 0), y + word("J", 0)];
        const r = Math.hypot(x - cx, y - cy);
        const from = Math.atan2(y - cy, x - cx);
        let turn = Math.atan2(ny - cy, nx - cx) - from;
        if (/^G2/.test(code) && turn >= 0) turn -= 2 * Math.PI;
        if (/^G3/.test(code) && turn <= 0) turn += 2 * Math.PI;
        const n = Math.max(2, Math.ceil((Math.abs(turn) * r) / 0.05));
        const at = (k: number) => ({
          x: cx + r * Math.cos(from + (turn * k) / n),
          y: cy + r * Math.sin(from + (turn * k) / n),
        });
        for (let k = 0; k < n; k++) out.push([at(k), at(k + 1)]);
      }
    }
    [x, y, z] = [nx, ny, nz];
  }
  return out;
}

function distance(p: Vec2, moves: readonly [Vec2, Vec2][]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const [a, b] of moves) {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** Where the corners of the other board's fingers sit when the joint is closed, on each board. */
function corners(s: FingerJointSettings) {
  const lay = fingerLayout(L, s);
  if (!lay) throw new Error("no fingers");
  const q = s.allowance / 4;
  const starts = Array.from({ length: lay.count }, (_, i) => Y0 + lay.first + i * lay.pitch);
  return {
    inA: starts.flatMap((y) => [y - q, y + s.fingerW + q]).map((y) => ({ x: AX - s.depthA, y })),
    inB: starts.flatMap((y) => [y + q, y + s.fingerW - q]).map((y) => ({ x: BX + s.depthB, y })),
  };
}

/** The most wood, mm, left where a corner of the other board has to go. */
function clash(doc: CADDocument, ids: string[], s: FingerJointSettings, bit: number, over: Partial<CAMOperation> = {}) {
  const at = corners(s);
  return Math.max(
    ...([ids[0], ids[1]] as const).map((id, k) => {
      const moves = fullDepth(generateGCode([cut([id], bit, over)], doc, {}));
      expect(moves.length, "it cut something").toBeGreaterThan(10);
      return Math.max(...(k === 0 ? at.inA : at.inB).map((p) => distance(p, moves) - bit / 2));
    }),
  );
}

/** What a hundredth of a millimetre of offset tolerance can leave. */
const NOTHING = 0.01;

const BITS: [bit: number, reliefs: number[]][] = [
  [2, [1, 1.01]],
  [3, [1.5, 1.6]],
  [3.175, [1.5875, 1.59, 1.6, 1.7]],
  [6, [3, 3.05]],
];
const cases = BITS.flatMap(([bit, radii]) =>
  radii.flatMap((r) => (["dogbone", "tbone-base", "tbone-finger"] as const).map((f) => [bit, r, f] as const)),
);

describe("a finger joint, as cut", () => {
  it("CONTROL: with no relief the corners do keep their wood, and this sees it", () => {
    const { doc, ids, s } = boards({ fillet: "none", allowance: 0 });
    expect(clash(doc, ids, s, 3.175)).toBeGreaterThan(0.6);
  });

  it.each(["mm", "in"] as const)("the %s defaults close with a 1/8 inch bit", (unit) => {
    const { doc, ids, s } = boards(defaultJointSettings(unit, T));
    expect(clash(doc, ids, s, 3.175)).toBeLessThan(NOTHING);
  });

  // No clearance at all, so that nothing but the relief makes the room.
  it.each(cases)("⌀%s bit, R%s %s: every corner is clear", (bit, filletR, fillet) => {
    const w = Math.max(6.35, filletR * 5);
    const depth = Math.max(T, filletR * 2.2);
    const { doc, ids, s } = boards({
      fillet,
      filletR,
      fingerW: w,
      gapW: w,
      allowance: 0,
      depthFromSheet: false,
      depthA: depth,
      depthB: depth,
    });
    expect(clash(doc, ids, s, bit)).toBeLessThan(NOTHING);
  });

  // Rounded to a hundredth on the way, one relief in seventy was shut. Which one depends
  // on where the board lies, and on whole millimetres it is none of them.
  it("wherever the board lies", () => {
    const short: string[] = [];
    let reliefs = 0;
    for (const filletR of [1.5, 1.5875, 3])
      for (let k = 0; k < 25; k++) {
        const [dx, dy] = [(k * 0.618034) % 1, (k * 0.414214) % 1];
        const depth = Math.max(T, 2.2 * filletR);
        const { doc, ids } = boards({
          filletR,
          allowance: 0,
          fingerW: 5 * filletR + dx,
          gapW: 5 * filletR + dy,
          depthFromSheet: false,
          depthA: depth,
          depthB: depth,
        });
        const board = doc.entities.find((e) => e.id === ids[0]) as RectEntity;
        board.p0 = { x: board.p0.x + dx, y: board.p0.y + dy };
        board.p1 = { x: board.p1.x + dx, y: board.p1.y + dy };
        const path = profileOffset(board.outlinePoints(), "outside", filletR).flatMap((ring) =>
          ring.map((p, i): [Vec2, Vec2] => [p, ring[(i + 1) % ring.length]]),
        );
        for (const p of board.outlineParts()) {
          if (p.kind !== "arc") continue;
          reliefs++;
          const by = distance(p.center, path);
          if (by > NOTHING) short.push(`R${filletR} board ${k}: ${by.toFixed(3)} mm`);
        }
      }
    expect(reliefs).toBeGreaterThan(400);
    expect(short).toEqual([]);
  });

  it("with a finishing pass too", () => {
    const { doc, ids, s } = boards({ allowance: 0 });
    const skim = { finishPass: true, finishAllowance: 0.3 };
    expect(clash(doc, ids, s, 3.175, skim)).toBeLessThan(NOTHING);
  });

  it("and baked, when the joint is an ordinary outline", () => {
    const { doc, ids, s } = boards({ allowance: 0 });
    bakeJoints(doc, ["fj"]);
    expect(doc.entities.find((e) => e.id === ids[0])).toBeInstanceOf(PolylineEntity);
    expect(clash(doc, ids, s, 3.175)).toBeLessThan(NOTHING);
  });

  it("does not cut into the fingers to get there", () => {
    const { doc, ids, s } = boards({ allowance: 0 });
    const lay = fingerLayout(L, s);
    if (!lay) throw new Error("no fingers");
    const moves = fullDepth(generateGCode([cut([ids[0]], 3.175)], doc, {}));
    // Up each finger's side, from above its reliefs to near its tip.
    for (let i = 0; i < lay.count; i++)
      for (const side of [0, s.fingerW])
        for (const x of [AX - 3, AX - 1]) {
          const left = distance({ x, y: Y0 + lay.first + i * lay.pitch + side }, moves) - 3.175 / 2;
          expect(Math.abs(left)).toBeLessThan(0.012);
        }
  });
});
