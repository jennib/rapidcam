/**
 * The tray from Vectric's Finger Joint tutorial, FOLDED UP — the guard that
 * the parts fit each other, not just that each comb matches its own numbers.
 *
 * A 4in square base and four 4×2in walls, drawn flat around it at their
 * finished outside sizes, joined exactly as the tutorial joins them: each wall
 * to the base (wall = fingers, base = slots), and the walls to each other round
 * the ring, A to B. Each panel's drawn outline is then mapped into 3D as a slab
 * of stock thickness, and every point of the box's shell is sampled: exactly
 * one panel must own it. Two owners is a collision (the box won't close); none
 * is a hole (it won't be square, or won't hold). The three-panel corners are
 * where this goes wrong, and where every per-edge test is blind.
 *
 * Square corners and zero allowance here, on purpose: relief and clearance are
 * DELIBERATE gaps, tested on their own; this is about the layout composing.
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { type FingerJointSettings, defaultJointSettings } from "../src/model/fingerJoint";

const IN = 25.4;
const L = 4 * IN; // base side
const H = 2 * IN; // wall height
const T = 6; // stock

function inPoly(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** A panel: its drawn outline, and how a 3D point maps back to (u, v) on it if it lies in its slab. */
interface Panel {
  name: string;
  outline: () => Vec2[];
  toUV: (x: number, y: number, z: number) => Vec2 | null;
}

function buildTray(settings: Partial<FingerJointSettings> = {}) {
  const doc = new CADDocument({ width: 400, height: 400 }, "in");
  doc.stockThickness = T;
  const base = doc.add(new RectEntity({ x: 0, y: 0 }, { x: L, y: L })) as RectEntity;
  const front = doc.add(new RectEntity({ x: 0, y: -H }, { x: L, y: 0 })) as RectEntity;
  const back = doc.add(new RectEntity({ x: 0, y: L }, { x: L, y: L + H })) as RectEntity;
  const left = doc.add(new RectEntity({ x: -H, y: 0 }, { x: 0, y: L })) as RectEntity;
  const right = doc.add(new RectEntity({ x: L, y: 0 }, { x: L + H, y: L })) as RectEntity;
  const s = { ...defaultJointSettings("in", T), allowance: 0, fillet: "none" as const, ...settings };
  let n = 0;
  const join = (a: RectEntity, ak: string, b: RectEntity, bk: string) =>
    doc.fingerJoints.push({ id: `fj${n++}`, ...s, a: { entityId: a.id, edgeKey: ak }, b: { entityId: b.id, edgeKey: bk } });
  // Walls to base: walls get the fingers, the base the slots.
  join(front, "mid_t", base, "mid_b");
  join(back, "mid_b", base, "mid_t");
  join(left, "mid_r", base, "mid_l");
  join(right, "mid_l", base, "mid_r");
  // Round the ring, A to B: each wall has one fingered and one slotted end.
  join(front, "mid_l", left, "mid_b");
  join(left, "mid_t", back, "mid_l");
  join(back, "mid_r", right, "mid_t");
  join(right, "mid_b", front, "mid_r");
  doc.syncJoints();

  const slab = (c: number, lo: number) => c >= lo && c <= lo + T;
  const panels: Panel[] = [
    // Base lies flat, z ∈ [0, T]; drawn (u, v) = (x, y).
    { name: "base", outline: () => base.outlinePoints(), toUV: (x, y, z) => (slab(z, 0) ? { x, y } : null) },
    // Front wall stands at y ∈ [0, T]; drawn below the base, so v = −z.
    { name: "front", outline: () => front.outlinePoints(), toUV: (x, y, z) => (slab(y, 0) ? { x, y: -z } : null) },
    // Back wall at y ∈ [L−T, L]; drawn above the base, so v = L + z.
    { name: "back", outline: () => back.outlinePoints(), toUV: (x, y, z) => (slab(y, L - T) ? { x, y: L + z } : null) },
    // Left wall at x ∈ [0, T]; drawn left of the base, so u = −z.
    { name: "left", outline: () => left.outlinePoints(), toUV: (x, y, z) => (slab(x, 0) ? { x: -z, y } : null) },
    // Right wall at x ∈ [L−T, L]; drawn right of the base, so u = L + z.
    { name: "right", outline: () => right.outlinePoints(), toUV: (x, y, z) => (slab(x, L - T) ? { x: L + z, y } : null) },
  ];
  return { doc, panels };
}

/** Sample the box; return points with the wrong number of owners. */
function audit(panels: Panel[], h = 1) {
  const polys = panels.map((p) => p.outline());
  const bad: { at: [number, number, number]; owners: string[]; want: number }[] = [];
  let shell = 0;
  // Offsets chosen so samples never sit exactly on a comb boundary.
  const o = 0.37;
  for (let x = o; x < L; x += h) {
    for (let y = o; y < L; y += h) {
      for (let z = o; z < H; z += h) {
        const inShell = z < T || x < T || x > L - T || y < T || y > L - T;
        // The inside of the tray, and a margin of it, must be empty too.
        if (!inShell && z > T + 2 && x > T + 2 && x < L - T - 2 && y > T + 2 && y < L - T - 2) continue;
        if (inShell) shell++;
        const owners: string[] = [];
        for (let i = 0; i < panels.length; i++) {
          const uv = panels[i].toUV(x, y, z);
          if (uv && inPoly(uv, polys[i])) owners.push(panels[i].name);
        }
        const want = inShell ? 1 : 0;
        if (owners.length !== want && bad.length < 20) bad.push({ at: [x, y, z], owners, want });
      }
    }
  }
  return { bad, shell };
}

describe("the tutorial's tray, folded up", () => {
  it("builds every joint", () => {
    const { doc } = buildTray();
    expect([...doc.fingerJointProblems]).toEqual([]);
  });

  it("every point of the shell belongs to exactly one panel, nothing else is filled", () => {
    const { panels } = buildTray();
    const { bad, shell } = audit(panels);
    expect(shell).toBeGreaterThan(100_000); // the sample really covered the box
    expect(bad).toEqual([]);
  });

  it("CONTROL: the same panels with the base fingered instead of slotted collide", () => {
    // Prove the audit can fail: swap which side of one base joint gets fingers,
    // and the base's fingers now push into wall material that is still there.
    const { doc, panels } = buildTray();
    const j = doc.fingerJoints[0];
    [j.a, j.b] = [j.b, j.a];
    doc.syncJoints();
    const { bad } = audit(panels);
    expect(bad.length).toBeGreaterThan(0);
  });

  it("border + gap below the stock thickness lets corner fingers collide (why the border exists)", () => {
    // Vectric: "border width … keeps fingers off the corners, so this stops
    // fingers from running into a neighbouring joint". Here is that, measured.
    const { panels } = buildTray({ borderW: 0, gapW: 2, fingerW: 6 });
    expect(audit(panels).bad.length).toBeGreaterThan(0);
    // At border + gap = T exactly, it closes.
    const ok = buildTray({ borderW: T - 2, gapW: 2, fingerW: 6 });
    expect(audit(ok.panels).bad).toEqual([]);
  });

  it("still closes with unequal fingers and gaps and a wider border (perturbation)", () => {
    const { doc, panels } = buildTray({ fingerW: 10, gapW: 5, borderW: 8 });
    expect([...doc.fingerJointProblems]).toEqual([]);
    expect(audit(panels).bad).toEqual([]);
  });
});
