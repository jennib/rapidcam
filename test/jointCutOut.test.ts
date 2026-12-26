// @vitest-environment happy-dom
/**
 * "Cut out these parts" in the Finger Joint form. It makes the toolpath from what the
 * joint already says, so the tests hold the three things a person would otherwise get
 * wrong by hand: which parts, all the way through on the outside, and a bit that gets
 * into the joint. And that it stays an ordinary toolpath, never a second one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { checkOpMachinability } from "../src/cam/machinability";
import { loadLibrary } from "../src/cam/toolLibrary";
import type { CAMOperation } from "../src/cam/types";
import type { Unit } from "../src/core/units";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings, type FingerJointSettings } from "../src/model/fingerJoint";
import { FingerJointTool } from "../src/tools/fingerJointTool";
import type { ToolContext } from "../src/tools/tool";

let tool: FingerJointTool | null = null;

/** Four panels in a row, 100 tall. `joints` are the settings of the joint on each pair of facing edges. */
function design(joints: Partial<FingerJointSettings>[], unit: Unit = "mm") {
  const doc = new CADDocument({ width: 400, height: 400 }, unit);
  doc.stockThickness = 6;
  const panels = [0, 1, 2, 3].map((i) => doc.add(new RectEntity({ x: i * 60, y: 0 }, { x: i * 60 + 40, y: 100 })));
  joints.forEach((settings, n) => {
    doc.fingerJoints.push({
      id: `fj${n}`,
      ...defaultJointSettings(unit === "in" ? "in" : "mm", 6),
      ...settings,
      a: { entityId: panels[n].id, edgeKey: "mid_r" },
      b: { entityId: panels[n + 1].id, edgeKey: "mid_l" },
    });
  });
  doc.syncJoints();
  return { doc, ids: panels.map((p) => p.id) };
}

/** Open the tool on it. A design's only joint is selected by the tool itself. */
function open(doc: CADDocument) {
  const said: string[] = [];
  const undo: ReturnType<CADDocument["snapshot"]>[] = [];
  tool = new FingerJointTool();
  tool.onActivate({
    doc,
    view: { scale: 1 },
    requestRender: () => {},
    pushHistory: () => undo.push(doc.snapshot()),
    notify: (m: string) => said.push(m),
    activateTool: () => {},
  } as unknown as ToolContext);
  return { said, undo };
}

const at = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const shown = (id: string) => (at(id).style.display === "none" ? null : at(id).textContent);
const button = () => shown("fj-cutOut");
const note = () => shown("fj-cutOut-note");
const jointWarnings = (doc: CADDocument, op: CAMOperation) =>
  checkOpMachinability(doc, op)
    .map((f) => f.code)
    .filter((c) => c.startsWith("finger-joint"));

/** An outside profile somebody made by hand. */
const profile = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "cam-hand",
  name: "My cut",
  type: "profile",
  side: "outside",
  entityIds,
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -6,
  stepdown: 2,
  stepover: 0.4,
  ...over,
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  tool?.onDeactivate();
  tool = null;
});

describe("the toolpath it makes", () => {
  it("cuts both parts free: outside, through the sheet whatever its thickness, held by tabs", () => {
    const { doc, ids } = design([{}]);
    const { said, undo } = open(doc);
    expect(button()).toBe("Cut out these 2 parts");
    at("fj-cutOut").click();
    expect(doc.operations).toHaveLength(1);
    expect(doc.operations[0]).toMatchObject({
      type: "profile",
      side: "outside",
      entityIds: [ids[0], ids[1]],
      depth: -6,
      paramExprs: { depth: "-stock" },
      tabs: { enabled: true },
    });
    expect(undo).toHaveLength(1);
    expect(said.join()).toContain("3mm End Mill");
  });

  it("runs the library's own bit for an inch joint, the 1/8 inch one its relief is drawn for", () => {
    const { doc } = design([{}], "in");
    open(doc);
    at("fj-cutOut").click();
    const op = doc.operations[0];
    expect(op.toolId).toBe("builtin-em-3175");
    expect(op.diameter).toBe(3.175);
    expect(op.toolNumber).toBe(loadLibrary().find((t) => t.id === "builtin-em-3175")?.number);
    expect(jointWarnings(doc, op)).toEqual([]);
  });

  it("fits a joint that was not picked, when it is on one of the parts", () => {
    // fj1 is on the second panel too, and its slots take nothing wider than 3 mm.
    const roomy = { fingerW: 12, gapW: 12, borderW: 0, filletR: 3 };
    const wide = design([roomy, {}, {}]);
    wide.doc.fingerJoints.splice(1);
    wide.doc.syncJoints();
    open(wide.doc);
    at("fj-cutOut").click();
    // CONTROL: on its own the picked joint gets the 6 mm bit.
    expect(wide.doc.operations[0].diameter).toBe(6);
    tool?.onDeactivate();

    const { doc } = design([roomy, { fingerW: 3.2, gapW: 3.2, filletR: 0.5, fillet: "none" }]);
    expect(doc.fingerJointProblems.size).toBe(0);
    open(doc);
    pick(0);
    at("fj-cutOut").click();
    const op = doc.operations[0];
    expect(op.entityIds).toHaveLength(2);
    expect(op.diameter).toBe(3);
    expect(jointWarnings(doc, op)).toEqual(["finger-joint-no-relief"]);
  });

  it("says so when the library has nothing small enough, and asks for the size the joint takes", () => {
    const { doc } = design([{ filletR: 1 }]);
    const { said } = open(doc);
    at("fj-cutOut").click();
    expect(doc.operations[0].toolId).toBeUndefined();
    expect(doc.operations[0].diameter).toBeCloseTo(2, 6);
    expect(said.join()).toMatch(/No end mill in your library fits.*2\.00 ?mm or less/);
    expect(jointWarnings(doc, doc.operations[0])).toEqual([]);
  });

  it("is an ordinary toolpath: change the joint and the same toolpath cuts the new shape", () => {
    const { doc } = design([{}]);
    open(doc);
    at("fj-cutOut").click();
    const op = structuredClone(doc.operations[0]);
    const before = generateGCode(doc.operations, doc);
    const width = at("fj-fingerW") as HTMLInputElement;
    width.value = "10";
    width.dispatchEvent(new Event("change"));
    expect(doc.fingerJoints[0].fingerW).toBe(10);
    expect(doc.operations).toEqual([op]);
    expect(generateGCode(doc.operations, doc)).not.toBe(before);
  });

  it("goes after the toolpaths that are there, which would otherwise cut a loose part", () => {
    const { doc, ids } = design([{}]);
    doc.operations.push(profile([ids[0]], { type: "engrave", depth: -1 }));
    open(doc);
    at("fj-cutOut").click();
    expect(doc.operations.map((o) => o.type)).toEqual(["engrave", "profile"]);
  });

  it("does not take the tool number of another bit in the job", () => {
    const { doc, ids } = design([{}]);
    const slot = loadLibrary().find((t) => t.id === "builtin-em-3")?.number as number;
    doc.operations.push(profile([ids[3]], { toolNumber: slot, diameter: 10 }));
    open(doc);
    at("fj-cutOut").click();
    expect(doc.operations[1].toolId).toBe("builtin-em-3");
    expect(doc.operations[1].toolNumber).not.toBe(slot);
  });
});

/** Click the joint on panel `n`'s right edge, as the pointer would. */
function pick(n: number): void {
  const p = { x: n * 60 + 40, y: 50 };
  const t = tool as unknown as { ctx: ToolContext };
  tool?.onPointerDown({ button: 0, shiftKey: false, worldRaw: p, world: p } as never, t.ctx);
}

describe("what it offers", () => {
  it("only the parts that nothing cuts out yet", () => {
    const { doc, ids } = design([{}]);
    doc.operations.push(profile([ids[0]]));
    open(doc);
    expect(button()).toBe("Cut out this part");
    at("fj-cutOut").click();
    expect(doc.operations[1].entityIds).toEqual([ids[1]]);
  });

  it("no second toolpath for the same parts: it names the one that cuts them", () => {
    const { doc } = design([{}]);
    open(doc);
    expect(note()).toBeNull();
    at("fj-cutOut").click();
    expect(button()).toBeNull();
    expect(note()).toBe("Cut out by toolpath: Joined parts (3mm End Mill)");
  });

  it("a shallow line round a part does not cut it out", () => {
    const { doc, ids } = design([{}]);
    doc.operations.push(profile(ids, { depth: -1 }));
    open(doc);
    expect(button()).toBe("Cut out these 2 parts");
  });

  it("the parts again, when the toolpath is deleted or the click is undone", () => {
    const { doc } = design([{}]);
    const { undo } = open(doc);
    at("fj-cutOut").click();
    doc.operations = [];
    doc.emitChange();
    expect(button()).toBe("Cut out these 2 parts");
    at("fj-cutOut").click();
    doc.restore(undo[1]);
    doc.emitChange();
    expect(button()).toBe("Cut out these 2 parts");
  });

  it("nothing with no joint picked, for a joint that is not drawn, or on a laser", () => {
    const several = design([{}, {}]);
    open(several.doc);
    expect(button()).toBeNull();
    pick(1);
    // CONTROL: picking one is what brings it.
    expect(button()).toBe("Cut out these 2 parts");
    tool?.onDeactivate();

    const broken = design([{ fingerW: 500 }]);
    expect(broken.doc.fingerJointProblems.size).toBe(1);
    open(broken.doc);
    pick(0);
    expect([button(), note()]).toEqual([null, null]);
    tool?.onDeactivate();

    const laser = design([{}]);
    laser.doc.machineKind = "laser";
    open(laser.doc);
    expect([button(), note()]).toEqual([null, null]);
  });
});
