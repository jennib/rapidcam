/**
 * What a toolpath says is what its program does.
 *
 * Each of these was a setting or a check that was believed and did nothing: a hidden pocket
 * that pre-flight called "NOT cut" was cut in full, a round profile took no notice of its
 * cut direction or its leads, a rest pass left a round pocket that no tool had been in, one
 * board's tab height was written into another's, and two drills shared a tool number.
 *
 * Asserted on the posted program, with a control beside each: "no motion" and "no finding"
 * are also what a broken test sees.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { LEAD_SHORTENED } from "../src/cam/leads";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { collectClosedLoops } from "../src/cam/loops";
import { type Move, parseMoves } from "../src/cam/moveStream";
import { refAtPoint } from "../src/cam/regions";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS, type RegionRef, type ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, RectEntity } from "../src/model/entities";

function blank(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 }, "mm");
  doc.stockRect = { x: 0, y: 0, width: 100, height: 100 };
  doc.stockThickness = 10;
  return doc;
}

function op(over: Partial<CAMOperation>): CAMOperation {
  return {
    ...(DEFAULTS as unknown as CAMOperation),
    id: "o1",
    name: "one",
    type: "pocket",
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    entityIds: [],
    diameter: 6,
    depth: -3,
    stepdown: 3,
    ...over,
  };
}

const program = (doc: CADDocument) => generateGCode(doc.operations, doc);
/** Every move below the top of the stock. */
const cuts = (doc: CADDocument): Move[] =>
  parseMoves(program(doc), 0).filter((m) => m.motion > 0 && m.z < -1e-6);
const codes = (doc: CADDocument): string[] =>
  lintGCode(program(doc), buildLintContext(doc)).map((f) => f.code);
const at = (doc: CADDocument, x: number, y: number): RegionRef =>
  refAtPoint({ x, y }, collectClosedLoops(doc.entities)) as RegionRef;
/** How deep the preview shows the stock cut at a point. */
function shown(doc: CADDocument, x: number, y: number): number {
  const h = rasterizeStock(doc.operations, doc);
  const i = Math.floor((x / h.stockW) * h.gridW);
  const j = Math.floor((y / h.stockH) * h.gridH);
  return h.data[j * h.gridW + i] - h.stockT;
}

describe("a hidden area is not cut", () => {
  const hide: Record<string, (doc: CADDocument, e: Entity) => void> = {
    "the shape is hidden": (_doc, e) => {
      e.visible = false;
    },
    "its layer is hidden": (doc, e) => {
      doc.layers.push({ ...doc.layers[0], id: "off", name: "Off", visible: false });
      e.layerId = "off";
    },
  };
  const kinds: Record<string, Partial<CAMOperation>> = {
    pocket: { type: "pocket" },
    "v-carve": { type: "vcarve", toolType: "v-bit", vAngle: 60 },
    inlay: { type: "inlay", toolType: "v-bit", vAngle: 60 },
    "facing a drawn area": { type: "face", faceTarget: "region", depth: -1, stepdown: 1 },
  };
  for (const [kind, over] of Object.entries(kinds))
    for (const [how, off] of Object.entries(hide))
      test(`${kind}: ${how}`, () => {
        const doc = blank();
        const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 50, y: 50 }));
        doc.operations = [op({ ...over, regions: [at(doc, 35, 35)] })];
        expect(cuts(doc).length, "control: visible, it is cut").toBeGreaterThan(0);
        expect(codes(doc)).not.toContain("hidden-geometry");

        off(doc, r);
        expect(cuts(doc)).toEqual([]);
        expect(program(doc)).toMatch(/hidden/);
        expect(codes(doc)).toContain("hidden-geometry");
        expect(shown(doc, 35, 35)).toBeCloseTo(0, 6);
      });

  test("only the hidden one of two is left out", () => {
    const doc = blank();
    const a = doc.add(new RectEntity({ x: 5, y: 5 }, { x: 35, y: 35 }));
    doc.add(new RectEntity({ x: 60, y: 60 }, { x: 90, y: 90 }));
    doc.operations = [op({ regions: [at(doc, 20, 20), at(doc, 75, 75)] })];
    a.visible = false;
    expect(cuts(doc).length).toBeGreaterThan(0);
    expect(cuts(doc).every((m) => m.x > 60 && m.y > 60)).toBe(true);
  });

  // Hiding may leave material standing. It must never take away more.
  for (const legacy of [false, true])
    test(`an island that is hidden still stands, in the program and the preview${legacy ? " (older files)" : ""}`, () => {
      const doc = blank();
      const wall = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
      const boss = doc.add(new CircleEntity({ x: 50, y: 50 }, 12));
      doc.operations = [
        op(
          legacy
            ? { entityIds: [wall.id], islandIds: [boss.id] }
            : { regions: [at(doc, 20, 20)] },
        ),
      ];
      const nearest = () => Math.min(...cuts(doc).map((m) => Math.hypot(m.x - 50, m.y - 50)));
      expect(nearest(), "control: the boss is kept").toBeGreaterThan(14.9);
      expect(shown(doc, 50, 50)).toBeCloseTo(0, 6);

      boss.visible = false;
      expect(nearest()).toBeGreaterThan(14.9);
      expect(shown(doc, 50, 50)).toBeCloseTo(0, 6);
      expect(shown(doc, 20, 20)).toBeCloseTo(-3, 6);
    });
});

describe("a round profile", () => {
  const round = (over: Partial<CAMOperation>) => {
    const doc = blank();
    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 20));
    doc.operations = [op({ type: "profile", entityIds: [c.id], ...over })];
    return doc;
  };
  /** +1 for counter-clockwise, −1 for clockwise, 0 when the program does both. */
  const turn = (doc: CADDocument): number => {
    const ways = new Set(cuts(doc).filter((m) => m.motion > 1).map((m) => m.motion));
    return ways.size === 1 ? (ways.has(3) ? 1 : -1) : 0;
  };

  const WAYS = [
    ["outside", "climb", -1],
    ["outside", "conventional", 1],
    ["inside", "climb", 1],
    ["inside", "conventional", -1],
  ] as const;
  for (const [side, cutDirection, want] of WAYS)
    for (const finishPass of [false, true])
      test(`${side}, ${cutDirection}${finishPass ? ", with a finishing lap" : ""}`, () => {
        const doc = round({ side, cutDirection, depth: -6, finishPass, finishAllowance: 0.3 });
        expect(turn(doc)).toBe(want);
        // Still one tool radius off the line, all the way down.
        const wall = side === "outside" ? 23 : 17;
        const last = cuts(doc).filter((m) => m.motion > 1).at(-1) as Move;
        expect(Math.hypot(last.x - 50, last.y - 50)).toBeCloseTo(wall, 3);
        expect(last.z).toBeCloseTo(-6, 4);
      });

  test("with no direction chosen it runs as it always has", () => {
    expect(turn(round({ side: "outside" }))).toBe(-1);
    expect(turn(round({ side: "inside" }))).toBe(-1);
  });

  test("the ramp and the level lap meet, whichever way round", () => {
    for (const cutDirection of ["climb", "conventional"] as const) {
      const doc = round({ side: "outside", cutDirection, depth: -6 });
      for (const m of cuts(doc)) {
        expect(Math.hypot(m.px - 50, m.py - 50)).toBeCloseTo(23, 2);
        if (m.motion > 1) expect(Math.hypot(m.i ?? 0, m.j ?? 0)).toBeCloseTo(23, 2);
      }
    }
  });

  for (const side of ["outside", "inside"] as const)
    for (const type of ["arc", "linear"] as const)
      test(`${side}: leads in and out (${type})`, () => {
        const lead = { type, length: 4 };
        const doc = round({ side, leadIn: lead, leadOut: lead });
        const wall = side === "outside" ? 23 : 17;
        const away = cuts(doc).map((m) => Math.abs(Math.hypot(m.x - 50, m.y - 50) - wall));
        const none = cuts(round({ side })).map((m) => Math.abs(Math.hypot(m.x - 50, m.y - 50) - wall));
        expect(Math.max(...none), "control: no leads, never off the wall").toBeLessThan(0.02);
        // A straight lead inside a circle would run out through the wall: it is left out,
        // and the program says so.
        if (side === "inside" && type === "linear") expect(program(doc)).toContain(LEAD_SHORTENED);
        else expect(Math.max(...away)).toBeGreaterThan(0.25);
        // Never into the part: outside it stays out, inside it stays in.
        for (const m of cuts(doc)) {
          const r = Math.hypot(m.x - 50, m.y - 50);
          if (side === "outside") expect(r).toBeGreaterThan(23 - 0.03);
          else expect(r).toBeLessThan(17 + 0.03);
        }
      });

  test("on the line there is no lead and no direction, as for any other shape", () => {
    const plain = program(round({ side: "on" }));
    const asked = round({
      side: "on",
      cutDirection: "conventional",
      leadIn: { type: "arc", length: 4 },
    });
    expect(cuts(asked)).toEqual(cuts(round({ side: "on" })));
    expect(plain).toContain("G2");
  });
});

describe("a rest pass in a round pocket", () => {
  const pocket = (r: number, over: Partial<CAMOperation>) => {
    const doc = blank();
    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, r));
    doc.operations = [op({ entityIds: [c.id], ...over })];
    return doc;
  };

  test("cuts it when the bigger tool is exactly its size, and so was never in it", () => {
    expect(cuts(pocket(6, { diameter: 12 })), "the 12 mm tool skips it").toEqual([]);
    const rest = pocket(6, { diameter: 6, restToolDiameter: 12 });
    expect(cuts(rest).length).toBeGreaterThan(0);
    expect(shown(rest, 50, 50)).toBeCloseTo(-3, 6);
  });

  test("control: cuts nothing where the bigger tool has been", () => {
    const rest = pocket(7, { diameter: 6, restToolDiameter: 12 });
    expect(cuts(rest)).toEqual([]);
    expect(shown(rest, 50, 50)).toBeCloseTo(0, 6);
  });
});

describe("two cutters on one tool number", () => {
  const job = (...ops: Partial<CAMOperation>[]) => {
    const doc = blank();
    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 3));
    doc.operations = ops.map((o, i) => op({ id: `o${i}`, name: `op ${i}`, entityIds: [c.id], ...o }));
    return doc;
  };
  const drill = { type: "drill", toolType: "drill", diameter: 6 } as const;
  const clash = (doc: CADDocument) => codes(doc).includes("tool-number-collision");
  const mill = (id: string): ToolDef => ({
    id,
    name: id,
    toolType: "end-mill",
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  });

  test("drills with different points are two drills", () => {
    expect(clash(job({ ...drill, tipAngle: 118 }, { ...drill, tipAngle: 135 }))).toBe(true);
    expect(clash(job({ ...drill, tipAngle: 118 }, { ...drill, tipAngle: 118 }))).toBe(false);
  });

  test("a drill that does not say is a 118 degree one", () => {
    expect(clash(job({ ...drill, tipAngle: undefined }, { ...drill, tipAngle: 118 }))).toBe(false);
    expect(clash(job({ ...drill, tipAngle: undefined }, { ...drill, tipAngle: 135 }))).toBe(true);
  });

  test("a drill's point left on an end mill means nothing", () => {
    expect(clash(job({ tipAngle: 118 }, { tipAngle: 135 }))).toBe(false);
  });

  test("two tools from the library still clash when a typed one is beside them", () => {
    const library = (...ops: Partial<CAMOperation>[]) => {
      const doc = job(...ops);
      doc.tools = [mill("short"), mill("long")];
      return doc;
    };
    const two = [{ toolId: "short" }, { toolId: "long" }];
    expect(clash(library(...two)), "control").toBe(true);
    expect(clash(library(...two, {}))).toBe(true);
    expect(clash(library({}, ...two))).toBe(true);
    // One saved tool and the same numbers typed by hand are one tool, as before.
    expect(clash(library({ toolId: "short" }, {}))).toBe(false);
  });
});
