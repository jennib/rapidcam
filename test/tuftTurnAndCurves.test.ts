/**
 * A tufting user's report, from a machine that sews, with their design
 * ("FADU / GRUPO 25", a free-turning gun, turning in place):
 *
 *   1. Turning in place, the gun keeps sewing.
 *   2. Curves look cut up, going by the sound the machine makes.
 *   3. Can the speed the gun turns at be set?
 *
 * Like tuftGcode.test.ts, these read the POSTED program.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { estimateGCodeTime } from "../src/cam/timeEstimate";
import { generateTuftGCode } from "../src/cam/tuftgcode";
import { lintTuftProgram } from "../src/cam/tufting/tuftLint";
import { sanitizeTuftMachine, type TuftMachine } from "../src/cam/tufting/tuftMachine";
import type { CAMOperation } from "../src/cam/types";
import { loadFromFile } from "../src/core/fontManager";
import { CADDocument } from "../src/model/document";
import { CircleEntity, EllipseEntity, LineEntity, PolylineEntity, RectEntity, TextEntity } from "../src/model/entities";

function tuftDoc(width = 400, height = 300): CADDocument {
  const doc = new CADDocument({ width, height });
  doc.machineKind = "tufting";
  doc.origin = { x: "left", y: "front", z: "top" };
  return doc;
}

function tuftOp(over: Partial<CAMOperation>): CAMOperation {
  return {
    id: "op1",
    name: "Red",
    type: "tuft-line",
    entityIds: [],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 4,
    feedrate: 600,
    plungeRate: 300,
    spindleSpeed: 0,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...over,
  };
}

const lines = (g: string): string[] => g.split("\n");
const isTurn = (l: string): boolean => l.endsWith("; turn in place");
const FREE: Partial<TuftMachine> = { turn: "free", aMin: -10, aMax: 190, liftAngle: 15 };

function lintOf(g: string, m: Partial<TuftMachine>, xMax = 400, yMax = 300) {
  return lintTuftProgram(g, { bounds: { xMin: 0, xMax, yMin: 0, yMax }, machine: sanitizeTuftMachine(m) });
}

/** Lines, a rectangle and a zig-zag: plenty of corners to turn at. */
function busyDoc(): { doc: CADDocument; ops: CAMOperation[] } {
  const doc = tuftDoc();
  doc.add(new CircleEntity({ x: 100, y: 100 }, 40, "C1"));
  doc.add(new RectEntity({ x: 200, y: 50 }, { x: 330, y: 140 }, "R1"));
  doc.add(
    new PolylineEntity(
      [
        { x: 30, y: 200 },
        { x: 60, y: 260 },
        { x: 90, y: 210 },
        { x: 120, y: 270 },
        { x: 150, y: 205 },
      ],
      false,
      "P1",
    ),
  );
  return { doc, ops: [tuftOp({ entityIds: ["C1", "R1", "P1"] })] };
}

describe("stopping the gun for a turn in place", () => {
  /** Reads the program the way the machine would: is the gun running at each move? */
  function walk(g: string) {
    let running = false;
    let turns = 0;
    let turnsRunning = 0;
    let stitchesStopped = 0;
    for (const l of lines(g)) {
      if (l === "M3 S1000") running = true;
      else if (l === "M5") running = false;
      else if (isTurn(l)) {
        turns++;
        if (running) turnsRunning++;
      } else if (/^G[123] X/.test(l) && !running) stitchesStopped++;
    }
    return { turns, turnsRunning, stitchesStopped };
  }

  it("stops for every turn and is running for every stitch, on either gun", () => {
    for (const gun of [{}, FREE]) {
      const { doc, ops } = busyDoc();
      const g = generateTuftGCode(ops, doc, { machine: gun });
      const what = JSON.stringify(gun);
      const seen = walk(g);
      expect(seen.turns, what).toBeGreaterThan(1); // control: it did turn
      expect(seen.turnsRunning, what).toBe(0);
      expect(seen.stitchesStopped, what).toBe(0);
      expect(lintOf(g, gun), what).toEqual([]);
      expect(g, what).toContain("; Gun stops for each turn in place");
    }
  });

  it("gives the turn both waits: down before it turns, up to speed before it stitches", () => {
    const { doc, ops } = busyDoc();
    const body = lines(generateTuftGCode(ops, doc, { machine: { gunOffDelay: 0.8, gunDelay: 0.3 } }));
    const at = body.findIndex(isTurn);
    expect(at).toBeGreaterThan(0);
    expect(body.slice(at - 2, at)).toEqual(["M5", "G4 P0.8"]);
    expect(body.slice(at + 1, at + 3)).toEqual(["M3 S1000", "G4 P0.3"]);
  });

  it("keeps the gun running when told to: the control, and a saved machine's program", () => {
    const { doc, ops } = busyDoc();
    const g = generateTuftGCode(ops, doc, { machine: { stopGunToTurn: false } });
    const seen = walk(g);
    expect(seen.turns).toBeGreaterThan(3);
    expect(seen.turnsRunning).toBe(seen.turns);
    expect(g).not.toContain("Gun stops");
  });

  it("does not stop a gun it could not start again", () => {
    const { doc, ops } = busyDoc();
    // A Gun off with no Gun on would stitch the rest of the run with the gun stopped.
    const g = generateTuftGCode(ops, doc, { machine: { gunOn: "" } });
    const body = lines(g);
    const at = body.findIndex(isTurn);
    expect(at).toBeGreaterThan(0);
    expect(body[at - 1]).not.toBe("M5");
    expect(g).not.toContain("Gun stops");
    // Run by hand: nothing to send at all.
    const hand = generateTuftGCode(ops, doc, { machine: { gunOn: "", gunOff: "" } });
    expect(hand).not.toMatch(/^M5/m);
    expect(hand).not.toMatch(/^G4/m);
  });

  it("uses whatever the gun is switched with, several lines included", () => {
    const { doc, ops } = busyDoc();
    const m = { gunOn: "M4 S800\nM8", gunOff: "M9\nM5", gunDelay: 0 };
    const body = lines(generateTuftGCode(ops, doc, { machine: m }));
    const at = body.findIndex(isTurn);
    expect(body.slice(at - 2, at)).toEqual(["M9", "M5"]);
    expect(body.slice(at + 1, at + 3)).toEqual(["M4 S800", "M8"]);
  });

  it("doesn't stop where there is nothing to turn", () => {
    const doc = tuftDoc();
    doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 150 }, "R"));
    const op = tuftOp({ type: "tuft-fill", entityIds: ["R"], tuftFillAngle: 0, tuftOutline: false });
    const body = lines(generateTuftGCode([op], doc));
    const turns = body.filter(isTurn).length;
    expect(turns).toBeGreaterThan(3);
    // One stop per turn, one per lift, one at the end of the program: none spare.
    const stops = body.filter((l) => l === "M5").length;
    const lifts = body.filter((l) => l === "G0 Z15").length;
    expect(stops).toBe(turns + lifts + 1);
  });

  it("counts the stops in the run time", () => {
    const { doc, ops } = busyDoc();
    const secs = (stopGunToTurn: boolean): number =>
      estimateGCodeTime(generateTuftGCode(ops, doc, { machine: { stopGunToTurn, gunDelay: 1 } })).seconds;
    const turns = lines(generateTuftGCode(ops, doc)).filter(isTurn).length;
    expect(secs(true) - secs(false)).toBeCloseTo(turns, 1);
  });
});

describe("how fast the gun turns", () => {
  const GUNS: Partial<TuftMachine>[] = [{}, { pivotInCloth: false }, FREE, { ...FREE, pivotInCloth: false }];

  it("turns at that speed wherever the gun turns on its own, and rapids nothing with an A in it", () => {
    for (const gun of GUNS) {
      const { doc, ops } = busyDoc();
      const m = { ...gun, turnFeed: 1800 };
      const g = generateTuftGCode(ops, doc, { machine: m });
      const what = JSON.stringify(gun);
      expect(lintOf(g, m), what).toEqual([]);
      const body = lines(g);
      expect(body.filter((l) => /^G0\b.*\bA-?\d/.test(l)), what).toEqual([]);
      expect(body.filter((l) => /^G1 A-?[\d.]+ F1800\b/.test(l)).length, what).toBeGreaterThan(3);
    }
  });

  it("never stitches at the turn's speed: every stitch after a turn says its own", () => {
    for (const gun of GUNS) {
      const { doc, ops } = busyDoc();
      let modal = "";
      let stitches = 0;
      for (const l of lines(generateTuftGCode(ops, doc, { machine: { ...gun, turnFeed: 1800 } }))) {
        const f = /\bF([\d.]+)/.exec(l);
        if (f) modal = f[1];
        if (/^G[123] X/.test(l)) {
          stitches++;
          expect(modal, `${JSON.stringify(gun)}: ${l}`).not.toBe("1800");
        }
      }
      expect(stitches).toBeGreaterThan(5);
    }
  });

  it("travels first and turns after, with the needle out, and only if it has to turn", () => {
    const doc = tuftDoc();
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 90, y: 10 }, "A"));
    doc.add(new LineEntity({ x: 10, y: 50 }, { x: 90, y: 50 }, "B"));
    doc.add(new LineEntity({ x: 10, y: 90 }, { x: 90, y: 90 }, "D"));
    const op = tuftOp({ entityIds: ["A", "B", "D"] });
    const m = { turnFeed: 900, mirror: false, stops: [0, 180], pivotInCloth: false };
    const body = lines(generateTuftGCode([op], doc, { machine: m }));
    const first = body.findIndex((l) => l.startsWith("G1 A"));
    expect(body[first - 1]).toMatch(/^G0 X/);
    expect(body[first + 1]).toMatch(/^G1 Z/);
    const turns = body.filter((l) => l.startsWith("G1 A")).map((l) => l.split(" ")[1]);
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.length).toBeLessThanOrEqual(body.filter((l) => /^G1 Z/.test(l)).length);
    // Never sent to the angle it is already at.
    for (let i = 1; i < turns.length; i++) expect(turns[i]).not.toBe(turns[i - 1]);
  });

  it("is the rapid it always was at 0, and a stored value stays in reason", () => {
    const { doc, ops } = busyDoc();
    expect(generateTuftGCode(ops, doc, { machine: { turnFeed: 0 } })).toBe(generateTuftGCode(ops, doc));
    expect(sanitizeTuftMachine({}).turnFeed).toBe(0);
    expect(sanitizeTuftMachine({ turnFeed: -5 }).turnFeed).toBe(0);
    expect(sanitizeTuftMachine({ turnFeed: "fast" }).turnFeed).toBe(0);
    expect(sanitizeTuftMachine({ turnFeed: 1200 }).turnFeed).toBe(1200);
  });
});

/**
 * A free gun used to turn over the first 2mm of each chord and hold for the
 * rest, so A stopped and started at every chord of a curve. To the controller A
 * is an axis: each of those junctions is a sharp corner, and it slows for it.
 *
 * `slowed` reads the posted program with GRBL's own junction formula. That is a
 * model of the planner, with an acceleration that is a guess, and not a
 * measurement of any machine; what it pins is the shape of the program.
 */
describe("a free gun on a curve", () => {
  const CURVE_GUN: Partial<TuftMachine> = { turn: "free", aMin: -180, aMax: 180, liftAngle: 30, mirror: false };
  let fontId: string;

  beforeAll(async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
    const file = {
      name: "roboto-regular.woff",
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as unknown as File;
    fontId = (await loadFromFile(file)).id;
  });

  interface Move {
    len: number;
    dA: number;
    /** XY speed the G93 word asks for, mm/min. */
    speed: number;
    /** Direction in X, Y and A together, as the controller's planner reckons it. */
    unit: [number, number, number];
  }

  /** Each stitching move, grouped between anything that empties the planner. */
  function stitches(g: string): Move[][] {
    const out: Move[][] = [[]];
    let x = 0;
    let y = 0;
    let a = 0;
    for (const l of lines(g)) {
      const word = (c: string): number | null => {
        const m = new RegExp(`\\b${c}(-?[\\d.]+)`).exec(l);
        return m ? Number(m[1]) : null;
      };
      const nx = word("X") ?? x;
      const ny = word("Y") ?? y;
      const na = word("A") ?? a;
      if (/^G1 X/.test(l)) {
        const len = Math.hypot(nx - x, ny - y);
        const dA = na - a;
        const mag = Math.hypot(nx - x, ny - y, dA);
        out[out.length - 1].push({
          len,
          dA,
          speed: len * (word("F") as number),
          unit: [(nx - x) / mag, (ny - y) / mag, dA / mag],
        });
      } else if (l !== "G93" && l !== "G94" && out[out.length - 1].length > 0) {
        out.push([]);
      }
      if (/^G[01]\b/.test(l)) {
        x = nx;
        y = ny;
        a = na;
      }
    }
    return out.filter((r) => r.length > 0);
  }

  /** Of a program's junctions, the share GRBL's formula slows below the feed. */
  function slowed(g: string, feed: number): number {
    const junctionSpeed = (p: Move["unit"], q: Move["unit"]): number => {
      const s = Math.sqrt(Math.max(0, 0.5 * (1 + p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
      return s >= 0.999999 ? Infinity : Math.sqrt((200 * 0.01 * s) / (1 - s)) * 60;
    };
    let all = 0;
    let slow = 0;
    for (const run of stitches(g))
      for (let i = 1; i < run.length; i++) {
        all++;
        if (junctionSpeed(run[i - 1].unit, run[i].unit) < feed) slow++;
      }
    expect(all).toBeGreaterThan(20); // control: the reader saw a curve at all
    return slow / all;
  }

  const post = (id: string, doc: CADDocument): string =>
    generateTuftGCode([tuftOp({ entityIds: [id] })], doc, { machine: CURVE_GUN });

  const circleDoc = (): CADDocument => {
    const doc = tuftDoc();
    doc.add(new CircleEntity({ x: 200, y: 150 }, 100, "C"));
    return doc;
  };
  const ellipseDoc = (): CADDocument => {
    const doc = tuftDoc();
    doc.add(new EllipseEntity({ x: 200, y: 150 }, 150, 80, 0, "E"));
    return doc;
  };

  it("a circle: A never stops, and no chord is cut in two", () => {
    let chords = 0;
    for (const run of stitches(post("C", circleDoc())))
      for (const [i, s] of run.entries()) {
        if (i === 0) continue; // a run's first chord starts at its own angle
        chords++;
        expect(Math.abs(s.dA), `chord ${i}`).toBeGreaterThan(0.5);
      }
    expect(chords).toBeGreaterThan(50);
  });

  it("a circle, an ellipse and the reported lettering: little left for the planner to slow for", () => {
    expect(slowed(post("C", circleDoc()), 600)).toBeLessThan(0.05);
    expect(slowed(post("E", ellipseDoc()), 600)).toBeLessThan(0.1);

    // What is left in the lettering is where A has to start from rest.
    const doc = tuftDoc(600, 800);
    doc.add(new TextEntity("FADU\nGRUPO 25", fontId, 120, { x: 20, y: 380 }, 0, "T", "left", 1));
    const g = post("T", doc);
    expect(slowed(g, 600)).toBeLessThan(0.15);
    expect(lintOf(g, CURVE_GUN, 600, 800)).toEqual([]);
  });

  it("the stitch keeps its speed: inverse time holds XY at the feed on every chord", () => {
    let chords = 0;
    for (const run of stitches(post("E", ellipseDoc())))
      for (const s of run) {
        if (s.len < 1) continue; // short chords round too coarsely to read
        chords++;
        expect(Math.abs(s.speed - 600)).toBeLessThan(6);
      }
    expect(chords).toBeGreaterThan(20);
  });

  it("a real kink before a long straight still turns over the first stretch", () => {
    const doc = tuftDoc();
    doc.add(
      new PolylineEntity(
        [
          { x: 20, y: 20 },
          { x: 120, y: 20 },
          { x: 214, y: 54 },
        ],
        false,
        "K",
      ),
    );
    const moves = stitches(post("K", doc)).flat();
    // Straight, then the turn over TURN_SPAN, then the long run held at the new angle.
    expect(moves.length).toBe(3);
    expect(moves[1].len).toBeCloseTo(2, 2);
    expect(Math.abs(moves[1].dA)).toBeGreaterThan(15);
    expect(moves[2].dA).toBe(0);
  });
});
