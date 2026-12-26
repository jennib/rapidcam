import { describe, expect, it } from "vitest";
import {
  type FingerJointSettings,
  type LocalPart,
  defaultJointSettings,
  fingerLayout,
  jointProfile,
  profileToWorld,
} from "../src/model/fingerJoint";

const IN = 25.4;

/** The settings Vectric's tutorial uses: ¼" fingers/gaps/border, 0.005" allowance. */
function vectric(over: Partial<FingerJointSettings> = {}): FingerJointSettings {
  return {
    fingerW: 0.25 * IN,
    gapW: 0.25 * IN,
    borderW: 0.25 * IN,
    allowance: 0.005 * IN,
    depthA: 0.2362 * IN,
    depthB: 0.2362 * IN,
    depthFromSheet: true,
    fillet: "none",
    filletR: IN / 16,
    ...over,
  };
}

/** Flatten a local profile to points, arcs sampled finely, in traversal order. */
function sample(parts: LocalPart[], steps = 64): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const p of parts) {
    if (p.kind === "line") {
      out.push(p.a, p.b);
      continue;
    }
    const a0 = Math.atan2(p.a.y - p.center.y, p.a.x - p.center.x);
    const a1 = Math.atan2(p.b.y - p.center.y, p.b.x - p.center.x);
    const TAU = Math.PI * 2;
    let sweep = (((a1 - a0) % TAU) + TAU) % TAU;
    if (!p.ccw) sweep -= TAU;
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (sweep * k) / steps;
      out.push({ x: p.center.x + p.radius * Math.cos(a), y: p.center.y + p.radius * Math.sin(a) });
    }
  }
  return out;
}

/** Area cut away below the drawn line (y > 0 is into the part): ∫ y dx along the profile. */
function removedArea(parts: LocalPart[]): number {
  const pts = sample(parts, 2000);
  let a = 0;
  for (let i = 0; i + 1 < pts.length; i++) a += ((pts[i].y + pts[i + 1].y) / 2) * (pts[i + 1].x - pts[i].x);
  return a;
}

/** The x-intervals where the profile sits at level y (within tol), for a fillet-free comb. */
function runsAt(parts: LocalPart[], y: number): [number, number][] {
  return parts
    .filter((p) => p.kind === "line" && Math.abs(p.a.y - y) < 1e-9 && Math.abs(p.b.y - y) < 1e-9)
    .map((p) => [Math.min(p.a.x, p.b.x), Math.max(p.a.x, p.b.x)] as [number, number]);
}

function ok(r: ReturnType<typeof jointProfile>) {
  if (!r.ok) throw new Error(`profile failed: ${r.problem}`);
  return r;
}

describe("fingerLayout", () => {
  it("fits whole fingers with a gap at each end and centres them (the tutorial's 4in edge)", () => {
    const L = 4 * IN;
    const lay = fingerLayout(L, vectric());
    expect(lay).not.toBeNull();
    // usable = 4 − 0.5 = 3.5in; n = floor((3.5 − .25) / .5) = 6
    expect(lay!.count).toBe(6);
    const lastEnd = lay!.first + (lay!.count - 1) * lay!.pitch + 0.25 * IN;
    // Leftover split equally: the pattern is symmetric end for end.
    expect(lay!.first).toBeCloseTo(L - lastEnd, 9);
    // And there is at least a border plus a gap at each end.
    expect(lay!.first).toBeGreaterThanOrEqual(0.5 * IN - 1e-9);
  });

  it("refuses an edge that cannot hold one finger", () => {
    expect(fingerLayout(0.9 * IN, vectric())).toBeNull(); // needs 2b + 2g + f = 1.25in
    expect(fingerLayout(1.25 * IN, vectric())?.count).toBe(1);
  });
});

describe("jointProfile — the two sides mesh", () => {
  const L = 4 * IN;
  const s = vectric();

  it("fingers stand on the line; slots are cut where the fingers go", () => {
    const A = ok(jointProfile(L, s, "fingers"));
    const B = ok(jointProfile(L, s, "slots"));
    const fingers = runsAt(A.parts, 0);
    const slots = runsAt(B.parts, s.depthB);
    expect(fingers).toHaveLength(6);
    expect(slots).toHaveLength(6);
    for (let i = 0; i < 6; i++) {
      const [f0, f1] = fingers[i];
      const [s0, s1] = slots[i];
      // Same centre…
      expect((f0 + f1) / 2).toBeCloseTo((s0 + s1) / 2, 9);
      // …and the slot is wider than the finger by exactly the allowance.
      expect(s1 - s0 - (f1 - f0)).toBeCloseTo(s.allowance, 9);
      expect(f1 - f0).toBeCloseTo(s.fingerW - s.allowance / 2, 9);
    }
  });

  it("removes exactly the material the layout says (fillet-free)", () => {
    const A = ok(jointProfile(L, s, "fingers"));
    const B = ok(jointProfile(L, s, "slots"));
    const n = 6;
    expect(removedArea(A.parts)).toBeCloseTo(s.depthA * (L - n * (s.fingerW - s.allowance / 2)), 6);
    expect(removedArea(B.parts)).toBeCloseTo(s.depthB * n * (s.fingerW + s.allowance / 2), 6);
  });

  it("runs from x = 0 to x = L without a break", () => {
    for (const role of ["fingers", "slots"] as const) {
      for (const fillet of ["none", "dogbone", "tbone-base", "tbone-finger"] as const) {
        const r = ok(jointProfile(L, vectric({ fillet }), role));
        expect(r.parts[0].a.x).toBeCloseTo(0, 12);
        expect(r.parts[r.parts.length - 1].b.x).toBeCloseTo(L, 9);
        for (let i = 0; i + 1 < r.parts.length; i++) {
          expect(r.parts[i].b.x).toBeCloseTo(r.parts[i + 1].a.x, 9);
          expect(r.parts[i].b.y).toBeCloseTo(r.parts[i + 1].a.y, 9);
        }
      }
    }
  });

  it("is symmetric end for end, so it does not matter which way the mating edges run", () => {
    const A = ok(jointProfile(L, s, "fingers"));
    const fingers = runsAt(A.parts, 0);
    const mirrored = fingers.map(([a, b]) => [L - b, L - a] as [number, number]).reverse();
    for (let i = 0; i < fingers.length; i++) {
      expect(mirrored[i][0]).toBeCloseTo(fingers[i][0], 9);
      expect(mirrored[i][1]).toBeCloseTo(fingers[i][1], 9);
    }
  });

  it("keeps the edge clear by the border on the slots side", () => {
    const B = ok(jointProfile(L, s, "slots"));
    const slots = runsAt(B.parts, s.depthB);
    expect(slots[0][0]).toBeGreaterThanOrEqual(s.borderW + s.gapW - s.allowance / 4 - 1e-9);
  });
});

describe("jointProfile — corner relief", () => {
  const L = 4 * IN;
  const r = IN / 16;

  it("dog-bone: every arc passes through the square inside corner it relieves", () => {
    const s = vectric({ fillet: "dogbone", filletR: r });
    for (const role of ["fingers", "slots"] as const) {
      const p = ok(jointProfile(L, s, role));
      const arcs = p.parts.filter((x) => x.kind === "arc");
      // fingers: 2 inside corners per finger (recess floor meets finger wall).
      // slots: 2 per slot.
      expect(arcs).toHaveLength(12);
      // The square comb's inside corners are among its vertices.
      const square = ok(jointProfile(L, vectric(), role)).parts;
      const corners = square.flatMap((q) => [q.a, q.b]);
      for (const a of arcs) {
        if (a.kind !== "arc") continue;
        // The circle runs through one of the square corners, so the tool reaches it.
        const through = corners.some(
          (c) => Math.abs(Math.hypot(c.x - a.center.x, c.y - a.center.y) - r) < 1e-9,
        );
        expect(through).toBe(true);
        expect(Math.hypot(a.a.x - a.center.x, a.a.y - a.center.y)).toBeCloseTo(r, 9);
        expect(Math.hypot(a.b.x - a.center.x, a.b.y - a.center.y)).toBeCloseTo(r, 9);
      }
    }
  });

  it("dog-bone cuts MORE than the square comb (it only ever removes material)", () => {
    const sq = removedArea(ok(jointProfile(L, vectric(), "slots")).parts);
    const db = removedArea(ok(jointProfile(L, vectric({ fillet: "dogbone", filletR: r }), "slots")).parts);
    expect(db).toBeGreaterThan(sq);
  });

  it("T-bone (base) dips past the floor by the radius; T-bone (finger) never goes below it", () => {
    for (const role of ["fingers", "slots"] as const) {
      const depth = role === "fingers" ? vectric().depthA : vectric().depthB;
      const base = sample(ok(jointProfile(L, vectric({ fillet: "tbone-base", filletR: r }), role)).parts, 400);
      const fing = sample(ok(jointProfile(L, vectric({ fillet: "tbone-finger", filletR: r }), role)).parts, 400);
      expect(Math.max(...base.map((p) => p.y))).toBeCloseTo(depth + r, 5);
      expect(Math.max(...fing.map((p) => p.y))).toBeCloseTo(depth, 9);
    }
  });

  it("T-bone (finger) bites sideways into the finger wall by the radius", () => {
    const s = vectric({ fillet: "tbone-finger", filletR: r });
    const sq = runsAt(ok(jointProfile(L, vectric(), "slots")).parts, s.depthB);
    const pts = sample(ok(jointProfile(L, s, "slots")).parts, 400);
    // First slot: the cut reaches r beyond each slot wall, just above the floor.
    const nearFloor = pts.filter((p) => p.y > s.depthB - r - 1e-6 && p.y <= s.depthB + 1e-9);
    const minX = Math.min(...nearFloor.filter((p) => p.x < sq[0][1]).map((p) => p.x));
    expect(minX).toBeCloseTo(sq[0][0] - r, 5);
  });

  it("refuses a fillet too big for the finger it sits beside", () => {
    // A dog-bone takes r·√2 of each leg, so two in one ¼" gap need r < ~0.0875".
    const r2 = ok(jointProfile(L, vectric({ fillet: "dogbone", filletR: 0.08 * IN }), "fingers"));
    expect(r2.ok).toBe(true);
    const big = jointProfile(L, vectric({ fillet: "dogbone", filletR: 0.1 * IN }), "fingers");
    expect(big).toEqual({ ok: false, problem: "fillet-too-big" });
  });
});

describe("jointProfile — which size the edge keeps, and reversal", () => {
  const L = 4 * IN;
  const s = vectric();

  it("outside (default): nothing crosses the drawn line", () => {
    const pts = sample(ok(jointProfile(L, s, "fingers")).parts);
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(0, 12);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(s.depthA, 12);
  });

  it("inside: the recesses sit on the line and the fingers stand proud by the depth", () => {
    const pts = sample(ok(jointProfile(L, s, "fingers", "inside")).parts);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(0, 12);
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(-s.depthA, 12);
  });

  it("reversed mirrors the comb across the drawn line", () => {
    const fwd = sample(ok(jointProfile(L, s, "slots")).parts);
    const rev = sample(ok(jointProfile(L, s, "slots", "outside", true)).parts);
    expect(rev.map((p) => p.y)).toEqual(fwd.map((p) => -p.y));
  });

  // Reversed, what was a finger is a notch, and the clearance has to change sides with
  // it. It did not: the fingers grew and the slots shrank, and the parts clashed by
  // exactly the clearance asked for.
  it.each([
    ["outside", false],
    ["outside", true],
    ["inside", false],
    ["inside", true],
  ] as const)("the two sides have the clearance between them, and no clash (%s, reversed %s)", (keep, reversed) => {
    const set = vectric({ allowance: 0.5, fingerW: 9, gapW: 7 });
    /** Where this side stands out toward the other part, as spans along the edge. */
    const proud = (role: "fingers" | "slots") => {
      const flat = ok(jointProfile(L, set, role, keep, reversed)).parts.filter((p) => Math.abs(p.a.y - p.b.y) < 1e-9);
      const top = Math.min(...flat.map((p) => p.a.y));
      return flat.filter((p) => p.a.y === top).map((p) => [p.a.x, p.b.x] as const);
    };
    const a = proud("fingers");
    const b = proud("slots");
    expect(Math.min(a.length, b.length), "control").toBeGreaterThan(1);
    const spans = [...a.map((s) => ({ s, side: "a" })), ...b.map((s) => ({ s, side: "b" }))].sort(
      (p, q) => p.s[0] - q.s[0],
    );
    expect(spans[0].s[0]).toBeCloseTo(0, 9);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].side).not.toBe(spans[i - 1].side);
      // Half the clearance at each wall: a finger has two.
      expect(spans[i].s[0] - spans[i - 1].s[1]).toBeCloseTo(0.25, 9);
    }
  });

  it("reversed, refuses the clearance that would leave no finger", () => {
    const set = (over: Partial<FingerJointSettings>) => vectric({ allowance: 5, ...over });
    const bad = (r: ReturnType<typeof jointProfile>) => (r.ok ? "drawn" : r.problem);
    expect(bad(jointProfile(L, set({ gapW: 2 }), "fingers", "outside", true))).toBe("gap-too-narrow");
    expect(bad(jointProfile(L, set({ fingerW: 2 }), "slots", "outside", true))).toBe("finger-too-narrow");
  });
});

describe("jointProfile — refusals", () => {
  it("names why", () => {
    expect(jointProfile(10, vectric(), "fingers")).toEqual({ ok: false, problem: "too-short" });
    expect(jointProfile(100, vectric({ allowance: 13 }), "fingers")).toEqual({
      ok: false,
      problem: "finger-too-narrow",
    });
    expect(jointProfile(100, vectric({ allowance: 13 }), "slots")).toEqual({
      ok: false,
      problem: "gap-too-narrow",
    });
    expect(jointProfile(100, vectric({ depthA: 0 }), "fingers")).toEqual({ ok: false, problem: "bad-settings" });
    expect(jointProfile(100, vectric({ fingerW: Number.NaN }), "fingers")).toEqual({
      ok: false,
      problem: "bad-settings",
    });
  });
});

describe("profileToWorld", () => {
  it("cuts INTO the part on both a CCW and a CW ring", () => {
    const s = vectric();
    const p = ok(jointProfile(100, s, "slots"));
    // Bottom edge of a square, run left→right: interior is ABOVE (+y).
    const ccw = profileToWorld(p.parts, { x: 0, y: 0 }, { x: 100, y: 0 }, true);
    const ys = ccw.flatMap((q) => (q.kind === "line" ? [q.a.y, q.b.y] : []));
    expect(Math.max(...ys)).toBeCloseTo(s.depthB, 9);
    expect(Math.min(...ys)).toBeCloseTo(0, 9);
    // Same edge on a CW ring is run right→left with the interior on the RIGHT.
    const cw = profileToWorld(p.parts, { x: 100, y: 0 }, { x: 0, y: 0 }, false);
    const ys2 = cw.flatMap((q) => (q.kind === "line" ? [q.a.y, q.b.y] : []));
    expect(Math.max(...ys2)).toBeCloseTo(s.depthB, 9);
    expect(Math.min(...ys2)).toBeCloseTo(0, 9);
  });
});

describe("defaultJointSettings", () => {
  it("are Vectric's ¼-inch defaults in an inch job, and follow the sheet", () => {
    const d = defaultJointSettings("in", 6);
    expect(d.fingerW).toBeCloseTo(6.35, 9);
    expect(d.depthA).toBe(6);
    expect(d.depthFromSheet).toBe(true);
  });
});
