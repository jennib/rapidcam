import { beforeEach, describe, expect, it, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintDocument } from "../src/cam/lint";
import {
  planQuickNumber,
  planQuickTool,
  type QuickNumber,
  type QuickValue,
  quickFieldsOf,
  quickValueOf,
  toolChoices,
  toolKeyOf,
} from "../src/cam/quickEdit";
import { type CAMOperation, type ToolDef, cutterKey, resolveOpTool } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { builtinContext, CADDocument } from "../src/model/document";
import { CircleEntity, RasterImageEntity, RectEntity } from "../src/model/entities";
import { evaluateOperations } from "../src/model/variables";
import { drillAsProfileName } from "../src/ui/camBarHelpers";

/** Tool, Depth, Stepdown and Feed changed for toolpaths that are in the job (cam/quickEdit.ts). */

let doc: CADDocument;

const BASE = {
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  feedrate: 800,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -6,
  stepdown: 2,
  stepover: 0.4,
};

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({ id: "a", name: "A", type: "profile", entityIds: ["r"], ...BASE, ...over }) as CAMOperation;

const tool = (over: Partial<ToolDef>): ToolDef =>
  ({
    id: "t",
    name: "Tool",
    toolType: "end-mill",
    diameter: 3,
    feedrate: 1000,
    plungeRate: 250,
    spindleSpeed: 16000,
    safeZ: 5,
    stepdown: 0,
    unit: "mm",
    number: 1,
    ...over,
  }) as ToolDef;

/** The program without its comments: what the machine does. */
const program = (ops = doc.operations): string =>
  generateGCode(ops, doc)
    .split("\n")
    .filter((l) => !l.startsWith(";"))
    .join("\n");

/** What the solver does to the toolpaths after every change: put their formulas in again. */
const solve = (): void => {
  evaluateOperations(doc.operations, doc.variables, builtinContext(doc));
};

const findings = (): string[] => lintDocument(buildLintContext(doc)).map((f) => f.code);

const setNumber = (ids: string[], field: QuickNumber, value: QuickValue): boolean => {
  const operations = planQuickNumber(doc, ids, field, value);
  if (operations) doc.operations = operations;
  return operations !== null;
};

const setTool = (ids: string[], key: string, library: ToolDef[] = []) => {
  const plan = planQuickTool(doc, ids, key, library, (drill, whole, operations) =>
    drillAsProfileName(drill, whole, doc, operations),
  );
  if (plan) {
    doc.operations = plan.operations;
    doc.tools = plan.tools;
  }
  return plan;
};

beforeEach(() => {
  doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 20;
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 50 }, "r"));
  doc.add(new CircleEntity({ x: 120, y: 60 }, 10, "c20"));
  doc.add(new CircleEntity({ x: 150, y: 60 }, 3, "c6"));
  registerEmbeddedImage({
    id: "quick-img",
    name: "quick-img",
    width: 8,
    height: 8,
    data: btoa(String.fromCharCode(...Array.from({ length: 64 }, (_, i) => (i % 8) * 30))),
  });
  const img = doc.add(new RasterImageEntity("quick-img", { x: 10, y: 100 }, 40, 40, 0));
  (img as { id: string }).id = "img";
});

/** One toolpath of every type a mill has, that cuts something. */
const KINDS: Record<string, Partial<CAMOperation>> = {
  profile: { type: "profile" },
  pocket: { type: "pocket" },
  engrave: { type: "engrave" },
  score: { type: "score" },
  face: { type: "face", entityIds: [], faceTarget: "stock" },
  chamfer: { type: "chamfer", toolType: "v-bit", vAngle: 90, chamferWidth: 3, diameter: 12 },
  vcarve: { type: "vcarve", toolType: "v-bit", vAngle: 60, diameter: 12 },
  inlay: { type: "inlay", toolType: "v-bit", vAngle: 60, diameter: 12, pocketDepth: 3 },
  drill: { type: "drill", entityIds: ["c6"], toolType: "drill", diameter: 6 },
  "drill with pecks": {
    type: "drill",
    entityIds: ["c6"],
    toolType: "drill",
    diameter: 6,
    peckDepth: 1,
  },
  thread: {
    type: "thread",
    entityIds: ["c20"],
    toolType: "thread-mill",
    threadDiameter: 22.5,
    threadPitch: 2.5,
    diameter: 12,
    neckDiameter: 8,
    reach: 20,
  },
  "drag knife": { type: "drag-knife" },
  "relief finish": {
    type: "engrave",
    entityIds: ["img"],
    toolType: "ball-nose",
    rasterLineInterval: 1,
  },
  "relief roughing": { type: "relief-rough", entityIds: ["img"] },
};

describe("which fields a toolpath has", () => {
  const OTHER: Record<QuickNumber, QuickValue> = {
    depth: { mm: -4 },
    stepdown: { mm: 0.7 },
    feedrate: { mm: 555 },
  };
  for (const [kind, over] of Object.entries(KINDS)) {
    test(`${kind}: each one it has changes the program, and one left out would not`, () => {
      doc.operations = [op(over)];
      const before = program();
      expect(before.split("\n").filter((l) => /^G[123]\b/.test(l)).length).toBeGreaterThan(0);
      const fields = quickFieldsOf(doc.operations[0], doc);
      for (const field of ["depth", "stepdown", "feedrate"] as const) {
        const changed = planQuickNumber(doc, ["a"], field, OTHER[field]);
        expect(changed !== null, field).toBe(fields.includes(field));
        const after = changed ?? [op({ ...over, [field]: OTHER[field].mm })];
        expect(program(after) !== before, `${field} and the program`).toBe(fields.includes(field));
      }
    });
  }

  it("has none on a laser or a tufting gun, where other numbers count", () => {
    for (const kind of ["laser", "tufting"] as const) {
      doc.machineKind = kind;
      expect(quickFieldsOf(op({}), doc), kind).toEqual([]);
    }
  });
});

describe("a number", () => {
  it("goes to every toolpath that has the field, and to no other", () => {
    doc.operations = [op({}), op({ id: "b", ...KINDS.drill }), op({ id: "c" }), op({ id: "d" })];
    const last = doc.operations[3];
    expect(setNumber(["a", "b", "c"], "stepdown", { mm: 1 })).toBe(true);
    expect(doc.operations.map((o) => o.stepdown)).toEqual([1, 2, 1, 2]);
    expect(doc.operations[3]).toBe(last);
  });

  it("leaves the toolpaths of the document alone until they are put in, for Undo", () => {
    doc.operations = [op({ paramExprs: { depth: "-stock", stepover: "0.3" } })];
    const before = structuredClone(doc.operations);
    expect(planQuickNumber(doc, ["a"], "depth", { mm: -3 })).not.toBeNull();
    expect(doc.operations).toEqual(before);
  });

  it("that is there already changes nothing, so it costs no undo step", () => {
    doc.operations = [op({}), op({ id: "b", paramExprs: { depth: "-stock" }, depth: -20 })];
    expect(planQuickNumber(doc, ["a"], "depth", { mm: -6 })).toBeNull();
    expect(planQuickNumber(doc, ["b"], "depth", { mm: -20, expr: "-stock" })).toBeNull();
    // The same depth without the formula is a change: it stays when the stock gets thicker.
    expect(planQuickNumber(doc, ["b"], "depth", { mm: -20 })).not.toBeNull();
  });

  it("takes the place of a formula, which would put its own back on the next solve", () => {
    doc.operations = [op({ depth: -20, paramExprs: { depth: "-stock", stepover: "0.3" } })];
    setNumber(["a"], "depth", { mm: 5 });
    expect(doc.operations[0].depth).toBe(-5);
    expect(doc.operations[0].paramExprs).toEqual({ stepover: "0.3" });
    solve();
    expect(doc.operations[0].depth).toBe(-5);
  });

  it("as a formula follows the stock", () => {
    doc.operations = [op({})];
    setNumber(["a"], "depth", { mm: -20, expr: "-stock" });
    doc.stockThickness = 12;
    solve();
    expect(doc.operations[0].depth).toBe(-12);
  });

  it("is a pocket's depth on an inlay, however it is signed", () => {
    doc.operations = [op(KINDS.inlay)];
    expect(quickValueOf(doc.operations[0], "depth", doc).mm).toBe(-3);
    for (const [value, deep] of [
      [{ mm: -4 }, 4],
      [{ mm: -10, expr: "-stock/2" }, 10],
      [{ mm: 5, expr: "stock/4" }, 5],
    ] as const) {
      setNumber(["a"], "depth", value);
      expect(doc.operations[0].pocketDepth).toBe(deep);
      solve();
      expect(doc.operations[0].pocketDepth, String(value)).toBe(deep);
      // Kept in two places, and the form writes both.
      expect(doc.operations[0].depth).toBe(-deep);
      expect(quickValueOf(doc.operations[0], "depth", doc).mm).toBe(-deep);
    }
  });

  it("keeps a relief's two passes at one depth", () => {
    doc.operations = [
      op({ id: "rough", ...KINDS["relief roughing"] }),
      op({ id: "finish", ...KINDS["relief finish"] }),
    ];
    setNumber(["finish"], "depth", { mm: -10, expr: "-stock/2" });
    expect(doc.operations.map((o) => [o.depth, o.paramExprs?.depth])).toEqual([
      [-10, "-stock/2"],
      [-10, "-stock/2"],
    ]);
    setNumber(["rough"], "depth", { mm: -3 });
    expect(doc.operations.map((o) => [o.depth, o.paramExprs])).toEqual([
      [-3, undefined],
      [-3, undefined],
    ]);
    // Only the depth is one of the whole relief.
    setNumber(["rough"], "stepdown", { mm: 1 });
    expect(doc.operations.map((o) => o.stepdown)).toEqual([1, 2]);
  });

  it("through the stock takes a drill's point through too, and a depth after it does not", () => {
    doc.operations = [op(KINDS.drill)];
    setNumber(["a"], "depth", { mm: -20, expr: "-stock" });
    expect(doc.operations[0].drillTipThrough).toBe(true);
    setNumber(["a"], "depth", { mm: -8 });
    expect(doc.operations[0].drillTipThrough).toBeUndefined();
  });
});

describe("a feed", () => {
  const linked = () => {
    doc.tools = [tool({ id: "lib", feedrate: 1000, number: 4 })];
    doc.operations = [
      op({ toolId: "lib", toolNumber: 4, feedrate: 800, paramExprs: { feedrate: "800" } }),
      op({ id: "b", toolId: "lib", toolNumber: 4, feedrate: 800 }),
    ];
  };

  it("reads the library tool's, which is what the program runs at", () => {
    linked();
    expect(quickValueOf(doc.operations[0], "feedrate", doc)).toEqual({ mm: 1000 });
    expect(program([doc.operations[0]])).toContain("F1000");
  });

  it("typed in is what the program runs at, on that toolpath only", () => {
    linked();
    setNumber(["a"], "feedrate", { mm: 640 });
    solve();
    expect(program([doc.operations[0]])).toContain("F640");
    expect(program([doc.operations[0]])).not.toContain("F1000");
    expect(program([doc.operations[1]])).toContain("F1000");
    expect(doc.tools[0].feedrate).toBe(1000);
  });

  it("does not make two cutters of one", () => {
    linked();
    setNumber(["a"], "feedrate", { mm: 640 });
    const [a, b] = doc.operations.map((o) => resolveOpTool(o, doc.tools));
    expect(cutterKey(a)).toBe(cutterKey(b));
    expect(a.toolNumber).toBe(b.toolNumber);
    expect(a.plungeRate).toBe(250);
    expect(findings()).not.toContain("tool-number-collision");
  });
});

describe("a tool", () => {
  const library = [
    tool({ id: "e6", name: "6 mm end mill", diameter: 6, number: 2, stepdown: 1.5 }),
    tool({ id: "e3", name: "3 mm end mill", diameter: 3, number: 1 }),
    tool({ id: "v", name: "V-bit", toolType: "v-bit", vAngle: 60, diameter: 12, number: 3 }),
    tool({ id: "d6", name: "6 mm drill", toolType: "drill", diameter: 6, number: 5 }),
    tool({ id: "th", name: "Thread mill", toolType: "thread-mill", diameter: 12, number: 6 }),
  ];
  const offered = (...over: Partial<CAMOperation>[]) => {
    doc.operations = over.map((o, i) => op({ id: `o${i}`, ...o }));
    return toolChoices(
      doc,
      doc.operations.map((o) => o.id),
      library,
    ).library.map((c) => c.tool?.id);
  };

  it("is offered only where the toolpath can cut with it", () => {
    expect(offered(KINDS.profile)).toEqual(["e6", "e3", "v"]);
    expect(offered(KINDS.vcarve)).toEqual(["v"]);
    expect(offered(KINDS.chamfer)).toEqual(["v"]);
    expect(offered(KINDS.drill)).toEqual(["e6", "e3", "d6"]);
    expect(offered(KINDS.thread)).toEqual(["th"]);
    expect(offered(KINDS["relief finish"])).toEqual(["v"]);
    expect(offered(KINDS["relief roughing"])).toEqual(["e6", "e3"]);
    // For several at once, what all of them can.
    expect(offered(KINDS.profile, KINDS.drill)).toEqual(["e6", "e3"]);
    expect(offered(KINDS.profile, KINDS.vcarve)).toEqual(["v"]);
    // A knife has no bit to change, and does not narrow the list for the others.
    expect(offered(KINDS.profile, KINDS["drag knife"])).toEqual(["e6", "e3", "v"]);
  });

  it("the job has comes first, whether or not it is in the library", () => {
    doc.tools = [library[0]];
    doc.operations = [
      op({ toolId: "e6", toolNumber: 2, diameter: 6 }),
      op({ id: "b", toolNumber: 7, diameter: 4 }),
      op({ id: "c", toolNumber: 7, diameter: 4 }),
    ];
    const { inJob, library: rest } = toolChoices(doc, ["a"], library);
    expect(inJob.map((c) => [c.number, c.tool?.name ?? c.op?.id])).toEqual([
      [2, "6 mm end mill"],
      [7, "b"],
    ]);
    expect(rest.map((c) => c.tool?.id)).toEqual(["e3", "v"]);
  });

  it("from the library comes with its own sizes, feeds, number and step", () => {
    doc.operations = [
      op({ paramExprs: { diameter: "3", feedrate: "800", depth: "-stock" }, tipDiameter: 1 }),
      op({ id: "b" }),
    ];
    const plan = setTool(["a"], "id:e6", library);
    expect(plan?.changed).toBe(true);
    const a = resolveOpTool(doc.operations[0], doc.tools);
    expect(a).toMatchObject({ toolId: "e6", diameter: 6, feedrate: 1000, toolNumber: 2, stepdown: 1.5 });
    expect(a.tipDiameter).toBeUndefined();
    expect(a.paramExprs).toEqual({ depth: "-stock" });
    solve();
    expect(doc.operations[0].diameter).toBe(6);
    expect(toolKeyOf(doc.operations[0], doc)).toBe("id:e6");
    expect(doc.operations[1]).toMatchObject({ toolNumber: 1, diameter: 3 });
  });

  it("takes another number when the job runs a different bit on its own", () => {
    doc.operations = [op({}), op({ id: "b", toolNumber: 2, diameter: 10 })];
    // Control: with both on one number the check does say so.
    doc.operations[0].toolNumber = 2;
    expect(findings()).toContain("tool-number-collision");
    doc.operations[0].toolNumber = 1;
    setTool(["a"], "id:e6", library);
    expect(doc.operations[0].toolNumber).not.toBe(2);
    expect(doc.operations[1].toolNumber).toBe(2);
    expect(findings()).not.toContain("tool-number-collision");
  });

  it("the job has already stays as the job has it, for the others that run it", () => {
    doc.tools = [{ ...library[0], feedrate: 700 }];
    doc.operations = [op({}), op({ id: "b", toolId: "e6", toolNumber: 2, diameter: 6 })];
    const other = program([doc.operations[1]]);
    setTool(["a"], "id:e6", library);
    expect(doc.tools).toHaveLength(1);
    expect(doc.tools[0].feedrate).toBe(700);
    expect(program([doc.operations[1]])).toBe(other);
    expect(program([doc.operations[0]])).toContain("F700");
  });

  it("without a library entry can be taken over from the toolpath that runs it", () => {
    doc.operations = [
      op({ toolId: "e6", toolNumber: 2 }),
      op({ id: "b", toolNumber: 7, diameter: 4, feedrate: 444 }),
    ];
    doc.tools = [library[0]];
    setTool(["a"], toolKeyOf(doc.operations[1], doc), library);
    expect(doc.operations[0]).toMatchObject({ toolNumber: 7, diameter: 4, feedrate: 444 });
    expect(doc.operations[0].toolId).toBeUndefined();
    expect(toolKeyOf(doc.operations[0], doc)).toBe(toolKeyOf(doc.operations[1], doc));
  });

  it("that it runs already changes nothing", () => {
    doc.operations = [op({})];
    expect(setTool(["a"], toolKeyOf(doc.operations[0], doc), library)).toBeNull();
    expect(setTool(["a"], "id:gone", library)).toBeNull();
  });
});

describe("an end mill on a Drill toolpath", () => {
  const e = (diameter: number) =>
    tool({ id: `e${diameter}`, name: `${diameter} mm`, diameter, number: 9 });
  const drill = (over: Partial<CAMOperation> = {}) =>
    op({ ...KINDS.drill, name: "Drill 1", paramExprs: { depth: "-stock" }, depth: -20, ...over });

  it("cuts wider holes to size, as a Profile (inside) in its place", () => {
    doc.operations = [op({ id: "x" }), drill({ entityIds: ["c20"], peckDepth: 2 }), op({ id: "y" })];
    const plan = setTool(["a"], "id:e3", [e(3)]);
    expect(doc.operations.map((o) => o.id)).toEqual(["x", "a", "y"]);
    expect(doc.operations[1]).toMatchObject({
      type: "profile",
      side: "inside",
      name: "Profile (inside) 1",
      entityIds: ["c20"],
      paramExprs: { depth: "-stock" },
      toolId: "e3",
    });
    expect(doc.operations[1].peckDepth).toBeUndefined();
    expect(plan?.turned).toEqual([
      { id: "a", from: "Drill 1", to: "Profile (inside) 1", holes: 1, all: true },
    ]);
  });

  it("keeps a name somebody gave it", () => {
    doc.operations = [drill({ name: "Hinge cups", entityIds: ["c20"] })];
    setTool(["a"], "id:e3", [e(3)]);
    expect(doc.operations[0].name).toBe("Hinge cups");
  });

  it("goes on drilling the holes of its own size", () => {
    doc.operations = [drill({ drillTipThrough: true })];
    setTool(["a"], "id:e6", [e(6)]);
    expect(doc.operations).toHaveLength(1);
    expect(doc.operations[0]).toMatchObject({ type: "drill", toolType: "end-mill", diameter: 6 });
    // That was for a point, which this bit has not.
    expect(doc.operations[0].drillTipThrough).toBeUndefined();
  });

  it("splits a toolpath that has both", () => {
    doc.operations = [drill({ entityIds: ["c6", "c20"] }), op({ id: "y" })];
    expect(findings()).toContain("drill-size-mismatch");
    const plan = setTool(["a"], "id:e6", [e(6)]);
    expect(doc.operations.map((o) => [o.type, o.entityIds])).toEqual([
      ["drill", ["c6"]],
      ["profile", ["c20"]],
      ["profile", ["r"]],
    ]);
    expect(new Set(doc.operations.map((o) => o.id)).size).toBe(3);
    expect(plan?.turned).toMatchObject([{ id: doc.operations[1].id, holes: 1, all: false }]);
    expect(findings()).not.toContain("drill-size-mismatch");
  });

  it("wider than a hole is refused, and says for which toolpath", () => {
    doc.operations = [drill({}), op({ id: "b", diameter: 4, toolNumber: 2 })];
    const plan = setTool(["a", "b"], "id:e10", [e(10)]);
    expect(plan?.tooWide).toEqual(["Drill 1"]);
    expect(plan?.turned).toEqual([]);
    expect(doc.operations[0]).toMatchObject({ type: "drill", toolType: "drill", diameter: 6 });
    expect(doc.operations[1]).toMatchObject({ diameter: 10, toolId: "e10" });
    doc.operations = [drill({})];
    expect(setTool(["a"], "id:e10", [e(10)])?.changed).toBe(false);
  });
});
