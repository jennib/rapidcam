/**
 * A tile cuts every stretch at the speed the untiled program did.
 *
 * The tiler kept ONE cutting feed and ONE plunge rate per path, so any change of
 * feed inside the path was lost. The one that matters is the drop off the far side
 * of a holding tab: it is posted at the plunge rate, and came out of the tiler as a
 * sideways-spelled move at the cutting feed, straight down.
 */
import { expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { type GMoveEvent, type GProgram, parseProgram } from "../src/cam/gcodeMotion";
import { clipGCodeToTile, clipProgramToTile } from "../src/cam/tileClip";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { type Bounds, RectEntity } from "../src/model/entities";

const R = (x0: number, y0: number, x1: number, y1: number): Bounds => ({
  min: { x: x0, y: y0 },
  max: { x: x1, y: y1 },
});

/** Every feed move, with the F in force on it (F is modal) and how far it goes. */
function cuts(p: GProgram): { m: GMoveEvent; f: number; dx: number; dz: number }[] {
  const out: { m: GMoveEvent; f: number; dx: number; dz: number }[] = [];
  let f = 0;
  let at = { x: 0, y: 0, z: 0 };
  for (const m of p.events) {
    if (m.kind !== "move") continue;
    if (m.f !== undefined) f = m.f;
    // An event the tiler makes leaves the axes it has no word for at 0.
    const to = { x: m.hasX ? m.x : at.x, y: m.hasY ? m.y : at.y, z: m.hasZ ? m.z : at.z };
    if (m.motion !== 0) {
      out.push({ m, f, dx: Math.hypot(to.x - at.x, to.y - at.y), dz: to.z - at.z });
    }
    at = to;
  }
  return out;
}

test("a tabbed profile keeps its plunge rate down the far side of every tab", () => {
  const doc = new CADDocument({ width: 400, height: 200 });
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 380, y: 180 }));
  const op = {
    id: "op",
    name: "part",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -6,
    stepdown: 6,
    stepover: 0.4,
    tabs: { enabled: true, count: 4, width: 12, height: 2 },
  } as unknown as CAMOperation;
  const whole = parseProgram(generateGCode([op], doc));
  const drops = (p: GProgram) => cuts(p).filter((s) => s.dx < 1e-6 && s.dz < -1e-6);
  const across = (p: GProgram) => cuts(p).filter((s) => s.dx > 1);

  // The premise: untiled, there are drops off the tabs and they are slow.
  expect(drops(whole).length).toBeGreaterThan(1);
  expect(new Set(drops(whole).map((s) => s.f))).toEqual(new Set([300]));

  let offTabs = 0;
  for (const tile of [R(0, 0, 200, 200), R(200, 0, 400, 200)]) {
    const { program } = clipProgramToTile(whole, tile);
    const down = drops(program);
    offTabs += down.filter((s) => s.dz > -3).length; // from a tab's top, not from safe Z
    expect(down.map((s) => s.f)).toEqual(down.map(() => 300));
    // And the cutting itself is not slowed to match.
    expect(across(program).length).toBeGreaterThan(0);
    expect(new Set(across(program).map((s) => s.f))).toEqual(new Set([1000]));
  }
  expect(offTabs).toBeGreaterThan(0);
});

test("a feed that changes along the path changes at the same place in the tile", () => {
  const src = [
    "G0 Z5",
    "G0 X0 Y10",
    "G1 Z-2 F300",
    "G1 X40 F1000",
    "G1 X60 F400",
    "G1 X100 F1000",
    "G0 Z5",
  ].join("\n");
  const along = (r: Bounds) =>
    cuts(clipGCodeToTile(src, r).program)
      .filter((s) => s.dz === 0)
      .map((s) => [s.m.x, s.f]);
  expect(along(R(0, 0, 50, 20))).toEqual([
    [40, 1000],
    [50, 400],
  ]);
  expect(along(R(50, 0, 100, 20))).toEqual([
    [60, 400],
    [100, 1000],
  ]);
});

test("a move with no F runs at the one in force, not the next one given", () => {
  const src = ["G0 Z5", "G0 X0 Y10", "G1 Z-2 F300", "G1 X40", "G1 X100 F1000", "G0 Z5"].join("\n");
  expect(cuts(clipGCodeToTile(src, R(0, 0, 50, 20)).program).map((s) => s.f)).toEqual([
    300, 300, 1000,
  ]);
});

test("a tile that starts mid-path goes straight in at the plunge rate, not the ramp's", () => {
  // The generator feeds down to the surface at the plunge rate and then ramps, and a
  // shallow ramp runs faster along its slope than the bit may go straight down.
  const src = ["G0 Z5", "G0 X0 Y10", "G1 Z0 F300", "G1 X20 Z-2 F900", "G1 X100 F1000", "G0 Z5"].join(
    "\n",
  );
  const [entry, cut] = cuts(clipGCodeToTile(src, R(50, 0, 100, 20)).program);
  expect([entry.m.z, entry.f]).toEqual([-2, 300]);
  expect([cut.m.x, cut.f]).toEqual([100, 1000]);
});
