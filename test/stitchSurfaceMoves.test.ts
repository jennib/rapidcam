import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { unreadableMove } from "../src/cam/gcodeMotion";
import { arcPath, parseMoves } from "../src/cam/moveStream";
import { type StitchResult, stitchGCode } from "../src/cam/stitch";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { applyFile, parseRcam } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * Stitch collected a cut from the first point BELOW the surface, so a slope that starts at
 * the surface lost its first stretch, and one that ends there its last. A ramp was cut as a
 * straight plunge at its far end, and a chamfer with pointed corners lost every corner.
 */

const RAMP = [
  "G21",
  "G90",
  "G0 Z5",
  "G0 X10 Y10",
  "G1 Z0 F150",
  "G1 X90 Z-4 F600",
  "G1 X99",
  "G0 Z5",
].join("\n");

/** How deep a program goes at `x`, over cuts that run along X. `dx` is where its own zero is. */
function depthAt(gcode: string, x: number, dx = 0): number {
  let low = 0;
  for (const m of parseMoves(gcode, 0)) {
    if (m.motion === 0) continue;
    const a = m.px + dx;
    const b = m.x + dx;
    if (Math.abs(b - a) < 1e-9 || x < Math.min(a, b) - 1e-9 || x > Math.max(a, b) + 1e-9) continue;
    low = Math.min(low, m.pz + ((m.z - m.pz) * (x - a)) / (b - a));
  }
  return low;
}
const cornerOf = (r: StitchResult, index: number) => r.plan!.tiles.find((c) => c.index === index)!.rect.min;
const depthInTiles = (r: StitchResult, x: number) =>
  Math.min(...r.tiles.map((t) => depthAt(t.gcode, x, cornerOf(r, t.index).x)));

describe("a slope that starts at the surface", () => {
  it("counts toward the size of the job, so a job wider than the bed is split", () => {
    const r = stitchGCode(RAMP, { tileW: 50, tileH: 100 });
    expect(r.tiles.length).toBeGreaterThan(1);
    expect(cornerOf(r, 0).x).toBeLessThanOrEqual(10);
  });

  it("is cut to the drawn depth in every tile, at the seams included", () => {
    const r = stitchGCode(RAMP, { tileW: 50, tileH: 100 });
    for (let x = 11; x <= 98; x += 0.5) {
      expect(depthInTiles(r, x), `depth at X${x}`).toBeCloseTo(depthAt(RAMP, x), 2);
    }
  });

  it("and one that starts above it and comes back up through it", () => {
    const vee = ["G90", "G0 Z5", "G0 X10 Y10", "G1 Z2 F150", "G1 X50 Z-2 F600", "G1 X90 Z2", "G0 Z5"].join("\n");
    const r = stitchGCode(vee, { tileW: 30, tileH: 100 });
    for (let x = 31; x <= 69; x++) {
      expect(depthInTiles(r, x), `depth at X${x}`).toBeCloseTo(depthAt(vee, x), 2);
    }
    // Only what is below the surface is cut: X30 to X70.
    expect(cornerOf(r, 0).x).toBeGreaterThan(10);
  });
});

describe("a tiled chamfer with pointed corners", () => {
  /** The deepest the tool goes near each millimetre of the drawing. */
  function floor(gcode: string, dx = 0, dy = 0, out = new Map<string, number>()) {
    for (const m of parseMoves(gcode, 0)) {
      if (m.motion === 0) continue;
      const end = arcPath(m).at(-1)!;
      const steps = Math.max(1, Math.ceil(Math.hypot(end.x - m.px, end.y - m.py) / 0.1));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = Math.round(m.px + (end.x - m.px) * t + dx);
        const y = Math.round(m.py + (end.y - m.py) * t + dy);
        out.set(`${x},${y}`, Math.min(out.get(`${x},${y}`) ?? 0, m.pz + (m.z - m.pz) * t));
      }
    }
    return out;
  }

  it("keeps its corners", () => {
    const doc = new CADDocument({ width: 600, height: 300 });
    doc.stockThickness = 12;
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 320, y: 120 }));
    const op = {
      ...DEFAULTS,
      id: "c",
      name: "Bevel",
      type: "chamfer",
      toolType: "v-bit",
      vAngle: 90,
      diameter: 12,
      chamferWidth: 3,
      sharpenCorners: true,
      entityIds: [r.id],
    } as CAMOperation;
    const whole = generateGCode([op], doc);
    const climbs = parseMoves(whole, 0).filter((m) => m.motion > 0 && m.pz < 0 && m.z >= 0 && m.hasX);
    expect(climbs.length).toBeGreaterThan(0); // the corners do come up to the surface

    const res = stitchGCode(whole, { tileW: 200, tileH: 400 });
    expect(res.tiles.length).toBe(2);
    const got = new Map<string, number>();
    for (const t of res.tiles) floor(t.gcode, cornerOf(res, t.index).x, cornerOf(res, t.index).y, got);
    const lost = [...floor(whole)].filter(([at, z]) => (got.get(at) ?? 0) - z > 0.15);
    expect(lost).toEqual([]);
  });
});

describe("moves Stitch cannot follow", () => {
  const job = (...middle: string[]) =>
    ["G90", "G0 Z5", "G0 X7 Y17", "G1 Z-2 F300", "G1 X32", ...middle, "G0 Z5"].join("\n");

  it("are refused with their line, not left out of the size of the job", () => {
    const cases: [string[], number][] = [
      [["G1 X57 ; continue", "G1 X187 ; and on"], 6],
      [["X57", "X187"], 6],
      [["N10 G1 X187"], 6],
      [["F400 G1 X187"], 6],
      [["G90 G1 X187"], 6],
      [["G91", "G1 X155", "G90"], 7],
      [["G20", "G1 X7", "G21"], 7],
    ];
    for (const [middle, line] of cases) {
      const r = stitchGCode(job(...middle), { tileW: 72, tileH: 100 });
      expect(r.tiles, middle.join(" / ")).toEqual([]);
      expect(r.warnings.join(" ")).toMatch(new RegExp(`line ${line}\\b`));
      expect(unreadableMove(job(...middle))?.line).toBe(line);
    }
  });

  it("the plain form is split (the control)", () => {
    const r = stitchGCode(job("G1 X57", "G1 X187"), { tileW: 72, tileH: 100 });
    expect(r.tiles.length).toBeGreaterThan(1);
  });

  it("what RapidCAM writes itself passes, its commented parking moves included", () => {
    expect(unreadableMove(job("G0 X10 Y10 ; park for tool change"))).toBeNull();
    expect(unreadableMove(job("G4 P2", "M3 S12000", "; G1 X5 in a comment", "(X57 noted)"))).toBeNull();
    // A mode set and put back with no move between is no trouble, nor is naming the usual one.
    expect(unreadableMove(job("G91", "G90", "G21"))).toBeNull();
  });

  // The rapid itself may pass as text, but then where the cut after it starts is unknown.
  const start = (...lines: string[]) =>
    ["G21", "G90", "G0 Z5", ...lines, "G1 Z-2 F140", "G1 X250 F800", "G0 Z5"].join("\n");
  const BED = { tileW: 72, tileH: 100 };

  it("a rapid it leaves as text is refused when a cut starts from it", () => {
    for (const rapid of ["G0 X70 Y17 ; approach", "G90 G0 X70 Y17", "N5 G0 X70 Y17", "G28"]) {
      const r = stitchGCode(start(rapid), BED);
      expect(r.tiles, rapid).toEqual([]);
      expect(r.warnings.join(" "), rapid).toMatch(/line 4\b/);
    }
    // Only half of the place is given again.
    expect(unreadableMove(start("G0 X70 Y17 ; approach", "G0 X70"))?.line).toBe(4);
    // Lifted by a line it does not read, then fed sideways through the air.
    expect(unreadableMove(job("G0 Z5 ; lift", "G1 X57"))?.line).toBe(6);
  });

  it("and passes when the place is given again before the cut, as RapidCAM does after a park", () => {
    const plain = stitchGCode(start("G0 X70 Y17"), BED);
    expect(plain.tiles.length).toBeGreaterThan(1);
    for (const lines of [
      ["G0 X1 Y2 ; park for tool change", "G0 X70 Y17"],
      ["N5 G0 X1 Y2", "G0 X70", "G0 Y17"],
      ["G28", "G0 X70 Y17"],
    ]) {
      const r = stitchGCode(start(...lines), BED);
      expect(r.warnings, lines.join(" / ")).toEqual([]);
      expect(r.plan!.tiles.map((t) => t.rect)).toEqual(plain.plan!.tiles.map((t) => t.rect));
    }
    expect(unreadableMove(job("G0 Z5 ; lift", "G0 X57", "G1 Z-2", "G1 X90"))).toBeNull();
  });

  it("every example passes, with a park at each tool change and at the end", () => {
    let jobs = 0;
    let parks = 0;
    for (const file of readdirSync("examples").filter((f) => f.endsWith(".rcam"))) {
      const doc = new CADDocument({ width: 100, height: 100 }, "mm");
      applyFile(doc, parseRcam(readFileSync(`examples/${file}`, "utf8")));
      if (doc.machineKind !== "mill" || doc.operations.length === 0) continue;
      doc.toolChangePosition = { x: 333, y: 222 };
      doc.endPosition = { x: 1, y: 2 };
      doc.operations.forEach((op, i) => {
        op.toolNumber = (i % 2) + 1;
      });
      const program = generateGCode(doc.operations, doc);
      jobs++;
      parks += program.split("\n").filter((l) => l.startsWith("G0 X333 Y222 ;")).length;
      expect(unreadableMove(program), file).toBeNull();
    }
    expect(jobs).toBeGreaterThan(10);
    expect(parks).toBeGreaterThan(5);
  });
});
