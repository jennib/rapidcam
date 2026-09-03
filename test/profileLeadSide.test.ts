/**
 * A lead-in/out CUTS — the arc form swings `length` out along the normal — so
 * WHICH SIDE it swings to is a safety property, not a styling one. It has to
 * land in waste: outside the loop for an outside profile, inside it for an
 * inside profile.
 *
 * `leadInGeo` used to take that side from `op.side` alone (left normal outside,
 * right normal inside), which is only correct for a CW lap. `orientForCut` winds
 * the lap CW for climb-outside and conventional-inside and CCW for the other
 * two, and leaves it CCW when cut direction is unset — the default. So the lead
 * dived through the finished part on every CCW lap — four of the six side/cut-
 * direction combinations, and both sides at the default cut direction: an outside
 * profile's default lap rapided onto the part's own edge and bit a tool radius
 * out of it before the lap began, and an inside one's swung into the wall it was
 * about to finish. Reported from a real cut.
 *
 * Restoring the old `sg = side === "outside" ? 1 : -1` reddens seven of the nine
 * below and leaves exactly two green — climb-outside and conventional-inside,
 * the pair whose lap already ran CW. All three preview cases redden, because the
 * preview never runs `orientForCut`: its lap is CCW whatever the op asks for, so
 * the picture gouged the part in every cut direction. That is the control — the
 * guard fails for the combinations that were wrong, and only those.
 *
 * These assert the property (clearance from the keep-side, in mm) rather than a
 * shape or a hash, so they survive a re-baseline and still fail if the hand
 * flips back. The golden in golden.test.ts pins the enclosure fixture's bytes.
 */
import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";

const PART = { x0: 30, y0: 30, x1: 70, y1: 70 }; // the drawn rect, centred in 100×100
const TOOL_R = 3;
const LEAD = 4;

const leadOp = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "p",
  name: "profile",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: TOOL_R * 2,
  feedrate: 900,
  plungeRate: 250,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  leadIn: { type: "arc", length: LEAD },
  leadOut: { type: "arc", length: LEAD },
  ...over,
});

const docWithProfile = (over: Partial<CAMOperation>) => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const rect = doc.add(new RectEntity({ x: PART.x0, y: PART.y0 }, { x: PART.x1, y: PART.y1 }));
  const op = leadOp({ entityIds: [rect.id], ...over });
  return { doc, op };
};

/**
 * Signed distance from the part rectangle: positive outside, negative in.
 * The lap itself runs at exactly ±TOOL_R, so it sits on the boundary of what
 * these tests allow — anything closer is metal the cut was not meant to take.
 */
function sdRect(p: { x: number; y: number }): number {
  const dx = Math.max(PART.x0 - p.x, p.x - PART.x1);
  const dy = Math.max(PART.y0 - p.y, p.y - PART.y1);
  if (dx > 0 || dy > 0) return Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return Math.max(dx, dy); // both negative inside; the larger is the nearer wall
}

/**
 * Every tool-centre position the program cuts at, arcs discretised. A move
 * counts when either end is below Z0 — that catches a plunge (which cuts at a
 * fixed XY) and any rapid that forgot to lift, not just the lateral feeds.
 */
function cutPoints(gcode: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let prev = { x: 0, y: 0, z: 0 };
  for (const ev of parseProgram(gcode).events) {
    if (ev.kind !== "move") continue;
    const cuts = ev.z < 0 || prev.z < 0;
    if (!cuts) {
      prev = { x: ev.x, y: ev.y, z: ev.z };
      continue;
    }
    if (ev.motion === 2 || ev.motion === 3) {
      const cx = prev.x + (ev.i ?? 0),
        cy = prev.y + (ev.j ?? 0);
      const r = Math.hypot(prev.x - cx, prev.y - cy);
      const a0 = Math.atan2(prev.y - cy, prev.x - cx);
      const a1 = Math.atan2(ev.y - cy, ev.x - cx);
      let span = a1 - a0;
      if (ev.motion === 3) while (span <= 1e-9) span += 2 * Math.PI;
      else while (span >= -1e-9) span -= 2 * Math.PI;
      for (let k = 0; k <= 32; k++) {
        const a = a0 + (span * k) / 32;
        out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    } else {
      for (let k = 0; k <= 16; k++) {
        const t = k / 16;
        out.push({ x: prev.x + (ev.x - prev.x) * t, y: prev.y + (ev.y - prev.y) * t });
      }
    }
    prev = { x: ev.x, y: ev.y, z: ev.z };
  }
  return out;
}

for (const dir of [undefined, "climb", "conventional"] as const) {
  const label = dir ?? "unset";

  test(`outside profile: an arc lead stays clear of the part (${label})`, () => {
    const { doc, op } = docWithProfile({ side: "outside", cutDirection: dir });
    const pts = cutPoints(generateGCode([op], doc));
    // Positive control: the arcs are there and swing their full length. Without
    // it "nothing gouged the part" would also pass on an empty program.
    expect(pts.length).toBeGreaterThan(100);
    const dists = pts.map(sdRect);
    expect(Math.max(...dists)).toBeGreaterThanOrEqual(TOOL_R + LEAD - 1e-6);
    // The property: no cut position ever brings the cutter inside the part.
    expect(Math.min(...dists)).toBeGreaterThanOrEqual(TOOL_R - 1e-6);
  });

  test(`inside profile: an arc lead stays clear of the wall (${label})`, () => {
    const { doc, op } = docWithProfile({ side: "inside", cutDirection: dir });
    const pts = cutPoints(generateGCode([op], doc));
    expect(pts.length).toBeGreaterThan(100);
    // Inside the hole the keep-side is everything OUTSIDE the rect, so the sign
    // of the same measurement flips.
    const depths = pts.map((p) => -sdRect(p));
    expect(Math.max(...depths)).toBeGreaterThanOrEqual(TOOL_R + LEAD - 1e-6);
    expect(Math.min(...depths)).toBeGreaterThanOrEqual(TOOL_R - 1e-6);
  });
}

for (const dir of [undefined, "climb", "conventional"] as const) {
  test(`the 3-D preview keeps the lead groove out of the part too (${dir ?? "unset"})`, () => {
    // The preview reads `leadInGeo` as well, but prepares its own path and does
    // NOT run `orientForCut` — so it is a second reader that can hold a
    // different winding for the same job, and the cut direction is exactly what
    // makes them differ. The arc's start point mirrors along the edge when the
    // windings disagree, so what is asserted here is the property both must
    // hold, measured on the height field rather than read off the code.
    const { doc, op } = docWithProfile({ side: "outside", cutDirection: dir });
    const hm = rasterizeStock([op], doc);
    const cell = hm.cellMM ?? 1 / 4;
    // A hair inside the part, so a cell straddling the wall (the lap is tangent
    // to it) is not counted as a gouge.
    const inset = 3 * cell;
    let cutInsidePart = 0;
    let cutTotal = 0;
    for (let row = 0; row < hm.gridH; row++) {
      for (let col = 0; col < hm.gridW; col++) {
        if (hm.data[row * hm.gridW + col] >= hm.stockT - 1e-6) continue;
        cutTotal++;
        if (sdRect({ x: col * cell, y: row * cell }) < -inset) cutInsidePart++;
      }
    }
    expect(cutTotal).toBeGreaterThan(500); // control: it drew the toolpath at all
    expect(cutInsidePart).toBe(0);
  });
}
