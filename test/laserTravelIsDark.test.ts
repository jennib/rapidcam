/**
 * The beam is off while the head travels, on every controller.
 *
 * GRBL's laser mode darkens a G0 by itself, and Smoothieware's power rides on each cut. Marlin
 * and LinuxCNC do neither: there M3 lights the beam and it stays lit until M5. The program
 * switched it on once per toolpath, before the first travel move, so those two burned a line
 * from wherever the head stood to the first shape, and from each shape to the next.
 *
 * So the reader below is the strict one: a G0 does not darken anything, and power comes from M3
 * alone unless the controller is one that takes it from the cut moves.
 */
import { describe, expect, it } from "vitest";
import { generateLaserGCode } from "../src/cam/lasergcode";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";

type Over = Partial<CAMOperation>;

function program(post: string, over: Over): string {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.machineKind = "laser";
  const ids = [
    doc.add(new RectEntity({ x: 10, y: 10 }, { x: 20, y: 20 })).id,
    doc.add(new CircleEntity({ x: 60, y: 20 }, 6)).id,
  ];
  if (over.type === "score")
    ids.push(doc.add(new LineEntity({ x: 80, y: 10 }, { x: 90, y: 30 })).id);
  doc.endPosition = { x: 0, y: 0 };
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "o", name: "Job", type: "engrave", side: "outside", entityIds: ids },
    ...{ laserPower: 50, laserPasses: 2, laserFillSpacing: 1, laserOverscan: 0 },
    ...over,
  } as CAMOperation);
  return generateLaserGCode(doc.operations, doc, { postProcessor: post });
}

/** Lengths travelled lit and dark, by a controller that only M3 and M5 switch. */
function read(code: string) {
  let [x, y, lit] = [0, 0, false];
  const out = { litTravel: 0, litCut: 0, darkCut: 0 };
  for (const raw of code.split("\n")) {
    const line = raw.replace(/;.*/, "");
    if (/\bM[34]\b/.test(line)) lit = Number(/S([\d.]+)/.exec(line)?.[1] ?? 1) > 0;
    if (/\bM5\b/.test(line)) lit = false;
    const g = /^G([0123])\b/.exec(line);
    if (!g) continue;
    const nx = Number(/X(-?[\d.]+)/.exec(line)?.[1] ?? x);
    const ny = Number(/Y(-?[\d.]+)/.exec(line)?.[1] ?? y);
    // A full circle ends where it began: count its way round, not the distance.
    const len = Math.hypot(nx - x, ny - y) || (g[1] >= "2" ? 1 : 0);
    if (g[1] === "0") out.litTravel += lit ? len : 0;
    else out[lit ? "litCut" : "darkCut"] += len;
    [x, y] = [nx, ny];
  }
  return out;
}

const JOBS: [string, Over][] = [
  ["engrave", {}],
  ["score", { type: "score" }],
  ["cut out", { type: "profile" }],
  ["fill", { laserFill: true }],
  ["fill with overscan", { laserFill: true, laserOverscan: 3 }],
];

describe.each(["marlin", "linuxcnc-laser"])("%s", (post) => {
  it.each(JOBS)("%s: dark on every travel move, lit on every cut", (_, over) => {
    const r = read(program(post, over));
    expect(r.litTravel).toBe(0);
    expect(r.litCut).toBeGreaterThan(20);
    // Only the run-up and run-down of an overscan are cut moves without the beam.
    if (over.laserOverscan) expect(r.darkCut).toBeGreaterThan(20);
    else expect(r.darkCut).toBe(0);
  });

  it("burns the same moves at the same power as GRBL does", () => {
    const moves = (code: string) =>
      code.split("\n").flatMap((l) => (/^G[0123] /.test(l) ? [l.replace(/ S[\d.]+/, "")] : []));
    for (const [, over] of JOBS)
      expect(moves(program(post, over))).toEqual(moves(program("grbl-constant", over)));
    const powers = [...program(post, {}).matchAll(/^M3 S(\d+)/gm)].map((m) => m[1]);
    expect(new Set(powers)).toEqual(new Set([post === "marlin" ? "128" : "500"]));
  });
});

it("GRBL switches the beam once, and darkens travel itself", () => {
  const code = program("grbl-dynamic", {});
  expect(code.match(/^M4 /gm)).toHaveLength(1);
  expect(read(program("grbl-constant", {})).litTravel).toBeGreaterThan(0); // control for the reader
});
