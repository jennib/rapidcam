import { describe, expect, it } from "vitest";
import { parseMoves } from "../src/cam/moveStream";

/**
 * The move parser knows which toolpath a line belongs to, because the generator
 * writes a `; --- <type> "<name>"  …` header above each toolpath's moves. Pre-flight
 * findings use that name so a user is told WHICH toolpath to fix, not just a line.
 * The headers are the generator's own text (cam/gcode.ts, cam/lasergcode.ts); the
 * fixtures copy them verbatim so a format change there fails here.
 */

const PROFILE = `; --- Profile (outside) "Outline"  T1 ⌀3mm flat  depth:-3mm ---`;
const POCKET = `; --- Pocket "Pocket 2"  T2 ⌀6mm flat  depth:-2mm ---`;
const LASER = `; --- Engrave "Logo (inside) 2"  power:50% (S500)  speed:800mm/min ---`;

describe("parseMoves: each move carries the toolpath it belongs to", () => {
  it("names a move after the header above it, and clears the name at a custom block", () => {
    const g = [
      "; --- custom start ---",
      "G21",
      "G0 Z5",
      PROFILE,
      "G0 X10 Y10",
      "G1 Z-3 F300",
      POCKET,
      "G0 X20 Y20",
      "; --- custom end ---",
      "G0 Z20",
    ].join("\n");
    const moves = parseMoves(g, 0);
    const byLine = new Map(moves.map((m) => [m.line, m.op]));
    expect(byLine.get(3)).toBeUndefined(); // before any toolpath
    expect(byLine.get(5)).toBe("Outline");
    expect(byLine.get(6)).toBe("Outline");
    expect(byLine.get(8)).toBe("Pocket 2");
    expect(byLine.get(10)).toBeUndefined(); // after the custom end block
  });

  it("reads a laser header, whose name is followed by power rather than a tool", () => {
    const g = [LASER, "G1 X5 Y5 F800", "M5"].join("\n");
    const [move] = parseMoves(g, 0);
    expect(move.op).toBe("Logo (inside) 2");
  });

  it("control: a program with no headers names no toolpath", () => {
    const moves = parseMoves(["G0 X10 Y10", "G1 Z-3 F300", "G0 Z5"].join("\n"), 0);
    expect(moves.length).toBeGreaterThan(0);
    for (const m of moves) expect(m.op).toBeUndefined();
  });
});

describe("parseMoves: only the quoted name is kept", () => {
  it("drops the tool and depth from the header and keeps only the quoted name", () => {
    const [move] = parseMoves([PROFILE, "G0 X1 Y1"].join("\n"), 0);
    expect(move.op).toBe("Outline");
    expect(move.op).not.toContain("T1");
  });
});
