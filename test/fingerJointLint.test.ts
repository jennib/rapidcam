import { describe, expect, it } from "vitest";
import { checkMachinability } from "../src/cam/machinability";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { type FingerJointSettings, defaultJointSettings } from "../src/model/fingerJoint";

const T = 6;

function setup(over: Partial<FingerJointSettings> = {}, diameter = 3.175) {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  doc.stockThickness = T;
  const base = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })) as RectEntity;
  const wall = doc.add(new RectEntity({ x: 0, y: -50 }, { x: 100, y: 0 })) as RectEntity;
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("mm", T),
    filletR: 1.6,
    ...over,
    a: { entityId: wall.id, edgeKey: "mid_t" },
    b: { entityId: base.id, edgeKey: "mid_b" },
  });
  doc.syncJoints();
  const op: CAMOperation = {
    id: "op",
    name: "Cut out",
    type: "profile",
    entityIds: [base.id, wall.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter,
    feedrate: 900,
    plungeRate: 250,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -T,
    stepdown: T,
    stepover: 0.4,
  };
  doc.operations.push(op);
  return { doc, base, wall };
}

const codes = (doc: CADDocument) =>
  checkMachinability(doc)
    .map((f) => f.code)
    .filter((c) => c.startsWith("finger-joint"));

describe("finger joint pre-flight", () => {
  it("CONTROL: a good joint with a fitting tool reports nothing", () => {
    expect(codes(setup().doc)).toEqual([]);
  });

  it("a joint that could not be drawn is reported, with why", () => {
    const { doc, wall } = setup();
    wall.p1 = { x: 90, y: 0 };
    doc.syncJoints();
    expect(codes(doc)).toEqual(["finger-joint-not-built"]);
    const f = checkMachinability(doc).find((x) => x.code === "finger-joint-not-built");
    expect(f?.i18nKey).toBe("finger-joint-length-mismatch");
  });

  it("…on a laser job too, where the tool checks do not apply", () => {
    const { doc, wall } = setup({ fillet: "none" });
    doc.machineKind = "laser";
    expect(codes(doc)).toEqual([]); // no relief needed with a beam
    wall.p1 = { x: 90, y: 0 };
    doc.syncJoints();
    expect(codes(doc)).toEqual(["finger-joint-not-built"]);
  });

  it("no corner relief on a milled joint", () => {
    expect(codes(setup({ fillet: "none" }).doc)).toEqual(["finger-joint-no-relief"]);
  });

  it("relief smaller than the tool can cut", () => {
    expect(codes(setup({ filletR: 1 }).doc)).toEqual(["finger-joint-relief-tighter-than-tool"]);
    expect(codes(setup({ filletR: 1.6 }).doc)).toEqual([]);
  });

  it("notches narrower than the tool", () => {
    // ⌀8 tool, 6mm gaps: the wall's recesses are 6.05mm wide.
    expect(codes(setup({}, 8).doc)).toContain("finger-joint-notch-narrower-than-tool");
    expect(codes(setup({}, 6).doc)).not.toContain("finger-joint-notch-narrower-than-tool");
  });

  it("two joints crowding one corner", () => {
    // Square corners: a 3mm gap has no room for two 1.6mm dog-bones.
    const { doc, wall } = setup({ borderW: 0, gapW: 3, fillet: "none" });
    const side = doc.add(new RectEntity({ x: -50, y: -50 }, { x: 0, y: 0 })) as RectEntity;
    doc.fingerJoints.push({
      id: "fj2",
      ...defaultJointSettings("mm", T),
      filletR: 1.6,
      a: { entityId: wall.id, edgeKey: "mid_l" },
      b: { entityId: side.id, edgeKey: "mid_r" },
    });
    doc.syncJoints();
    expect(codes(doc)).toContain("finger-joint-corner-crowded");
    // Border + gap = thickness: fine.
    doc.fingerJoints[0].borderW = 3;
    doc.syncJoints();
    expect(codes(doc)).not.toContain("finger-joint-corner-crowded");
  });
});
