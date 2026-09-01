import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { parseProgram } from "../src/cam/gcodeMotion";
import {
  gcodeToWorld,
  positionAt,
  stockFrame,
  toolpathLength,
  walkToolpath,
  type StockFrame,
} from "../src/cam/toolpathAnimation";

// Stock placed off-origin so the mapping has to actually do work: a 100×50mm
// board sitting at canvas (10,20), 12mm thick.
const FRAME: StockFrame = { sx: 10, sy: 20, stockW: 100, stockH: 50, stockT: 12 };

describe("gcodeToWorld", () => {
  it("maps the stock centre to the world origin at the stock top", () => {
    // centre = (sx + W/2, sy + H/2) = (60, 45), z = 0
    expect(gcodeToWorld(60, 45, 0, FRAME)).toEqual({ x: 0, y: 12, z: 0 });
  });

  it("maps the stock corner to its world corner", () => {
    // (sx, sy) = (10, 20) → x = -W/2 = -50, z = +H/2 = +25 (front-left corner)
    expect(gcodeToWorld(10, 20, 0, FRAME)).toEqual({ x: -50, y: 12, z: 25 });
    // (sx+W, sy+H) = (110, 70) → x = +50, z = -25 (far-right corner)
    expect(gcodeToWorld(110, 70, 0, FRAME)).toEqual({ x: 50, y: 12, z: -25 });
  });

  it("maps cut depth into height (negative Z lowers the surface)", () => {
    expect(gcodeToWorld(60, 45, -5, FRAME).y).toBe(7); // 12 + (-5)
    expect(gcodeToWorld(60, 45, 3, FRAME).y).toBe(15); // above stock
  });
});

describe("stockFrame", () => {
  it("defaults to the canvas with a zero origin", () => {
    const doc = new CADDocument({ width: 200, height: 100 });
    expect(stockFrame(doc)).toEqual({
      sx: 0,
      sy: 0,
      stockW: 200,
      stockH: 100,
      stockT: doc.stockThickness,
    });
  });
});

describe("walkToolpath", () => {
  it("turns absolute moves into world samples, tagging rapids", () => {
    // The generator emits an explicit G word on every line; Z is the modal axis
    // (omitted when unchanged). Parser resolves from (0,0,0).
    const program = parseProgram("G0 X0 Y0 Z5\nG1 X10 Y0 Z-2 F100\nG1 X20 Y0");
    const samples = walkToolpath(program, FRAME);

    // sample[0] is the work origin, before any motion.
    expect(samples[0]).toEqual({ pos: gcodeToWorld(0, 0, 0, FRAME), rapid: false });

    const rapid = samples[1];
    expect(rapid.rapid).toBe(true);
    expect(rapid.pos).toEqual(gcodeToWorld(0, 0, 5, FRAME));

    const cut = samples[2];
    expect(cut.rapid).toBe(false);
    expect(cut.pos).toEqual(gcodeToWorld(10, 0, -2, FRAME));

    // Z is omitted on the third line, so it inherits the previous -2.
    expect(samples[3].rapid).toBe(false);
    expect(samples[3].pos).toEqual(gcodeToWorld(20, 0, -2, FRAME));
  });

  it("tessellates an arc onto its true circle and ends exactly at the endpoint", () => {
    // Quarter circle r=10, centre (0,0): G0 to (10,0), then CCW to (0,10).
    const samples = walkToolpath(parseProgram("G0 X10 Y0\nG3 X0 Y10 I-10 J0 F600"), FRAME);

    // The arc follows the G0 endpoint, so its samples run from (10,0) to (0,10).
    const arc = samples.slice(1);
    expect(arc.length).toBeGreaterThan(2);
    for (const s of arc) {
      // Map back to canvas mm for the circle check: gx = x + (sx + W/2), gy = (sy + H/2) - z
      const gx = s.pos.x + (FRAME.sx + FRAME.stockW / 2);
      const gy = FRAME.sy + FRAME.stockH / 2 - s.pos.z;
      expect(Math.hypot(gx, gy)).toBeCloseTo(10, 3);
    }
    const last = arc[arc.length - 1];
    expect(last.pos).toEqual(gcodeToWorld(0, 10, 0, FRAME));
  });

  it("a full circle sweeps 2π", () => {
    const samples = walkToolpath(parseProgram("G0 X10 Y0\nG2 X10 Y0 I-10 J0 F600"), FRAME);
    // Start (10,0) and end (10,0), with the arc passing through (-10,0).
    const xm = Math.min(...samples.slice(1).map((s) => s.pos.x));
    expect(xm).toBeCloseTo(gcodeToWorld(-10, 0, 0, FRAME).x, 3);
  });
});

describe("positionAt", () => {
  it("returns the endpoints and a midpoint between two samples", () => {
    const samples = [
      { pos: { x: 0, y: 0, z: 0 }, rapid: false },
      { pos: { x: 10, y: 0, z: 0 }, rapid: false },
    ];
    expect(positionAt(samples, 0)).toEqual({ x: 0, y: 0, z: 0 });
    expect(positionAt(samples, 1)).toEqual({ x: 10, y: 0, z: 0 });
    expect(positionAt(samples, 0.5)).toEqual({ x: 5, y: 0, z: 0 });
  });

  it("handles a single-sample and a zero-length path without dividing by zero", () => {
    const one = [{ pos: { x: 3, y: 4, z: 5 }, rapid: false }];
    expect(positionAt(one, 0.5)).toEqual({ x: 3, y: 4, z: 5 });
    expect(toolpathLength(one)).toBe(0);
  });
});
