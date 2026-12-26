import { describe, expect, it } from "vitest";
import { checkMachinability, checkOpMachinability } from "../src/cam/machinability";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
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

  it("…is fine when the toolpath relieves the corners itself, and the notch is still checked", () => {
    const { doc } = setup({ fillet: "none" });
    doc.operations[0].cornerStyle = "dogbone";
    expect(codes(doc)).toEqual([]);
    doc.operations[0].diameter = 8;
    expect(codes(doc)).toEqual(["finger-joint-notch-narrower-than-tool"]);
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

  it("reversed, the notches are where the fingers were, and are measured there", () => {
    // Fingers 8, gaps 12, a 9 mm bit: normally only the slots (8.05) are too narrow, in
    // `base`; reversed it is `wall` that has them.
    const { doc, base, wall } = setup({ fingerW: 8, gapW: 12, fillet: "none" }, 9);
    const narrowOn = (id: string) =>
      checkOpMachinability(doc, { ...doc.operations[0], entityIds: [id] }).some(
        (f) => f.code === "finger-joint-notch-narrower-than-tool",
      );
    expect([narrowOn(wall.id), narrowOn(base.id)]).toEqual([false, true]);
    doc.fingerJoints[0].a.reversed = true;
    doc.fingerJoints[0].b.reversed = true;
    doc.syncJoints();
    expect([narrowOn(wall.id), narrowOn(base.id)]).toEqual([true, false]);
  });

  it("a too-tight relief is said once, by its own name, and not as narrow features", () => {
    // The reported design: 8 mm fingers, 1.5 mm dog-bones, a 1/8" bit. The narrow-feature
    // warning sent the user to widen fingers that were fine.
    const { doc } = setup({ fingerW: 8, gapW: 8, allowance: 0.3, filletR: 1.5 });
    const op = doc.operations[0];
    expect(checkOpMachinability(doc, op).map((f) => f.code)).toEqual(["finger-joint-relief-tighter-than-tool"]);
    expect(checkMachinability(doc).map((f) => f.code)).toEqual(["finger-joint-relief-tighter-than-tool"]);
  });

  it("the radius it asks for is one that clears it", () => {
    // 1.5875 rounded to the nearest was 1.587: typed in, it warned again.
    for (const diameter of [3, 3.175, 3.969]) {
      const { doc } = setup({ filletR: 1 }, diameter);
      const f = checkMachinability(doc).find((x) => x.code === "finger-joint-relief-tighter-than-tool");
      const asked = Number(f?.params?.minR);
      expect(asked).toBeGreaterThan(1);
      expect(asked).toBeLessThan(diameter / 2 + 0.011);
      expect(checkMachinability(setup({ filletR: asked }, diameter).doc).map((x) => x.code)).toEqual([]);
    }
  });

  it("a tight relief does not hide something else the tool cannot reach", () => {
    const { doc, wall } = setup({ fingerW: 8, gapW: 8, allowance: 0.3, filletR: 1.5 });
    // A second part in the same toolpath with a slot too narrow for the bit.
    const slotted = doc.add(
      new PolylineEntity(
        [
          { x: 200, y: 0 },
          { x: 240, y: 0 },
          { x: 240, y: 40 },
          { x: 221, y: 40 },
          { x: 221, y: 20 },
          { x: 219, y: 20 },
          { x: 219, y: 40 },
          { x: 200, y: 40 },
        ],
        true,
      ),
    );
    const op = doc.operations[0];
    op.entityIds = [...op.entityIds, slotted.id];
    const found = checkOpMachinability(doc, op);
    expect(found.map((f) => f.code)).toEqual(["finger-joint-relief-tighter-than-tool", "unreachable-features"]);
    expect(found[1].params?.count).toBe(1);
    expect(found[1].entityIds).toEqual([slotted.id]);
    expect(wall.edgeJoints.size).toBe(1); // CONTROL: the joint is really drawn
  });

  it("a notch too narrow for the tool comes before its relief", () => {
    const { doc } = setup({ filletR: 1.5 }, 8);
    expect(checkOpMachinability(doc, doc.operations[0])[0].code).toBe("finger-joint-notch-narrower-than-tool");
  });

  it("a new mm joint suits a 1/8 inch bit as it comes", () => {
    expect(codes(setup({ filletR: defaultJointSettings("mm", T).filletR }).doc)).toEqual([]);
    expect(codes(setup({ filletR: defaultJointSettings("in", T).filletR }).doc)).toEqual([]);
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
