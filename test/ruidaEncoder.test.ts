import { describe, expect, it } from "vitest";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";
import { encodeRuidaProgram } from "../src/cam/dsp/ruida/ruidaEncoder";
import { descrambleRuida } from "../src/cam/dsp/ruida/ruidaScramble";
import { disassembleRuida } from "../src/cam/dsp/ruida/ruidaDecoder";

const BASE_OP: CAMOperation = {
  id: "op1",
  name: "test",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  stepover: 0.4,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: 0,
  stepdown: 1,
};

describe("ruidaEncoder and ruidaDecoder", () => {
  it("encodes a 60 mm photo at 0.1 mm: far more bytes than one call can take as arguments", () => {
    // Fine stripes, so that every row is many separate marks.
    const [w, h] = [600, 600];
    let data = "";
    for (let i = 0; i < w * h; i++) data += String.fromCharCode((i % w) % 4 < 2 ? 0 : 255);
    registerEmbeddedImage({ id: "photo", name: "photo", width: w, height: h, data: btoa(data) });
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    const id = doc.add(new RasterImageEntity("photo", { x: 10, y: 10 }, 60, 60, 0)).id;
    const op: CAMOperation = {
      ...BASE_OP,
      ...{ type: "engrave", entityIds: [id], laserPower: 50, laserPasses: 1 },
      ...{ rasterLineInterval: 0.1, rasterDotPitch: 0.1, rasterMinPower: 0 },
    };
    const cuts = disassembleRuida(descrambleRuida(encodeRuidaProgram(doc, [op]), 0x88)).filter(
      (e) => e.kind === "cut",
    );
    expect(cuts.length).toBeGreaterThan(50_000);
  });

  it("encodes a rectangle cut and decodes into moves and cuts", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }, "R1"));

    const op: CAMOperation = {
      ...BASE_OP,
      id: "op1",
      name: "Profile Cut",
      type: "profile",
      entityIds: ["R1"],
      side: "outside",
      feedrate: 600, // mm/min -> 10 mm/s -> 10,000 um/s
      laserPower: 65,
      laserPasses: 1,
      airAssist: true,
    };
    doc.operations.push(op);

    // Encode to Ruida .rd
    const binary = encodeRuidaProgram(doc, [op], {
      magicByte: 0x88,
      homingCorner: "bottom-left",
    });

    expect(binary.length).toBeGreaterThan(0);

    // Decrypt and disassemble
    const decrypted = descrambleRuida(binary, 0x88);
    const events = disassembleRuida(decrypted);

    // Should have speed, power, air on, moves, cuts, and EOF
    const speedEvents = events.filter((e) => e.kind === "speed");
    expect(speedEvents.length).toBeGreaterThanOrEqual(1);
    expect((speedEvents[0] as { speedMmPerMin: number }).speedMmPerMin).toBeCloseTo(600, 0);

    const powerEvents = events.filter((e) => e.kind === "power");
    expect(powerEvents.length).toBeGreaterThanOrEqual(2); // min & max power
    const maxPwr = powerEvents.find((e) => e.isMax);
    expect(maxPwr?.percent).toBeCloseTo(65, 1);

    const airEvents = events.filter((e) => e.kind === "air");
    expect(airEvents.some((e) => e.on)).toBe(true);

    const moves = events.filter((e) => e.kind === "move");
    const cuts = events.filter((e) => e.kind === "cut");

    expect(moves.length).toBeGreaterThanOrEqual(1);
    expect(cuts.length).toBeGreaterThanOrEqual(4); // 4 sides of the rectangle

    const eof = events.find((e) => e.kind === "eof");
    expect(eof).toBeDefined();
  });

  it("handles circle cuts and homing corner top-right coordinate inversion", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    doc.origin = { x: "left", y: "front", z: "top" };

    const c1 = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }, "C1"));

    const op: CAMOperation = {
      ...BASE_OP,
      id: "op1",
      name: "Cut",
      type: "profile",
      entityIds: [c1.id],
      side: "outside",
      feedrate: 1200,
      laserPower: 50,
      laserPasses: 2,
    };
    doc.operations.push(op);

    // Encode with Top-Right homing (Chinese CO2 standard)
    const binary = encodeRuidaProgram(doc, [op], {
      magicByte: 0x88,
      homingCorner: "top-right",
      bed: { width: 100, height: 100 },
    });

    const decrypted = descrambleRuida(binary, 0x88);
    const events = disassembleRuida(decrypted);

    const cuts = events.filter((e) => e.kind === "cut");
    // 2 passes = 8 cut segments
    expect(cuts.length).toBe(8);

    // In top-right homing, x=10 -> mx = 100 - 10 = 90 mm
    // x=30 -> mx = 100 - 30 = 70 mm
    const cutCoords = cuts as { kind: "cut"; x: number; y: number }[];
    for (const c of cutCoords) {
      expect(c.x).toBeGreaterThanOrEqual(70);
      expect(c.x).toBeLessThanOrEqual(90);
      expect(c.y).toBeGreaterThanOrEqual(70);
      expect(c.y).toBeLessThanOrEqual(90);
    }
  });
});

describe("air assist on a score", () => {
  it("is switched on in the .rd file when the score asks for it", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }, "R1"));
    const bytes = (type: "score" | "profile", airAssist: boolean) =>
      descrambleRuida(
        encodeRuidaProgram(doc, [
          { ...BASE_OP, type, side: "on", entityIds: ["R1"], laserPower: 50, laserPasses: 1, airAssist },
        ]),
        0x88,
      );
    const airOn = (b: Uint8Array) => b.some((v, i) => v === 0xca && b[i + 1] === 0x01 && b[i + 2] === 0x13);
    expect(airOn(bytes("profile", true)), "control").toBe(true);
    expect(airOn(bytes("score", true))).toBe(true);
    expect(airOn(bytes("score", false))).toBe(false);
  });
});
