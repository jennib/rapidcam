import { describe, expect, it } from "vitest";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";
import {
  addJoint,
  bakeJoints,
  jointableEdges,
  jointsForCopy,
  removeJoints,
  reverseDirection,
  swapSides,
  toggleKeep,
} from "../src/model/fingerJointEdit";

const T = 6;
function doc2() {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  doc.stockThickness = T;
  const base = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })) as RectEntity;
  const wall = doc.add(new RectEntity({ x: 0, y: -50 }, { x: 100, y: 0 })) as RectEntity;
  const s = defaultJointSettings("mm", T);
  return { doc, base, wall, s };
}
const ref = (entityId: string, edgeKey: string) => ({ entityId, edgeKey });

describe("finger joint edits", () => {
  it("adds a joint and the outlines change", () => {
    const { doc, base, wall, s } = doc2();
    const before = base.outlinePoints().length;
    const r = addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    expect("joint" in r).toBe(true);
    expect(base.outlinePoints().length).toBeGreaterThan(before);
    expect(doc.fingerJointProblems.size).toBe(0);
  });

  it("refuses what would never draw", () => {
    const { doc, base, wall, s } = doc2();
    expect(addJoint(doc, s, ref(base.id, "mid_b"), ref(base.id, "mid_b"))).toEqual({ refused: "same-edge" });
    expect(addJoint(doc, s, ref(base.id, "mid_b"), ref(base.id, "mid_t"))).toEqual({ refused: "same-shape" });
    expect(addJoint(doc, s, ref(wall.id, "mid_l"), ref(base.id, "mid_b"))).toEqual({ refused: "length-mismatch" });
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    expect(addJoint(doc, s, ref(wall.id, "mid_b"), ref(base.id, "mid_b"))).toEqual({ refused: "edge-taken" });
    expect(doc.fingerJoints).toHaveLength(1);
  });

  it("lists edges with the joint on them", () => {
    const { doc, base, wall, s } = doc2();
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    const edges = jointableEdges(doc);
    expect(edges).toHaveLength(8);
    const taken = edges.filter((e) => e.jointId);
    expect(taken.map((e) => [e.ref.entityId, e.side])).toEqual([
      [base.id, "b"],
      [wall.id, "a"],
    ]);
  });

  it("swap, reverse and keep each change the drawn outline, and undo themselves", () => {
    const { doc, base, wall, s } = doc2();
    s.depthFromSheet = false;
    s.depthA = 6;
    s.depthB = 4;
    const j = (addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b")) as { joint: { id: string } }).joint;
    const shape = () => JSON.stringify([base.outlinePoints(), wall.outlinePoints()]);
    const start = shape();
    for (const edit of [
      () => swapSides(doc, [j.id]),
      () => reverseDirection(doc, [j.id]),
      () => toggleKeep(doc, j.id, "a"),
    ]) {
      edit();
      expect(shape()).not.toBe(start);
      edit();
      expect(shape()).toBe(start);
    }
    // Swap carries each side's depth with it.
    swapSides(doc, [j.id]);
    expect([doc.fingerJoints[0].depthA, doc.fingerJoints[0].depthB]).toEqual([4, 6]);
  });

  it("remove puts the plain edges back", () => {
    const { doc, base, wall, s } = doc2();
    const j = (addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b")) as { joint: { id: string } }).joint;
    removeJoints(doc, [j.id]);
    expect(base.outlinePoints()).toHaveLength(4);
    expect(doc.fingerJoints).toHaveLength(0);
  });

  it("bake keeps the cut identical, keeps the ids, and drops anchors that no longer exist", () => {
    const { doc, base, wall, s } = doc2();
    s.fillet = "none";
    const j = (addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b")) as { joint: { id: string } }).joint;
    doc.dimensions.push(makeDimension("distance", { points: [ref(base.id, "bl") as never, ref(base.id, "br") as never], value: 100, offset: 10 }));
    const outline = base.outlinePoints();
    const r = bakeJoints(doc, [j.id]);
    expect(r).toEqual({ joints: 1, shapes: 2, droppedAnchors: 1 });
    const baked = doc.entities.find((e) => e.id === base.id);
    expect(baked).toBeInstanceOf(PolylineEntity);
    expect((baked as PolylineEntity).outlinePoints()).toEqual(outline);
    expect(doc.fingerJoints).toHaveLength(0);
  });

  it("bake takes the whole connected set — a half-baked partner would lose its slots", () => {
    const { doc, base, wall, s } = doc2();
    const side = doc.add(new RectEntity({ x: -50, y: -50 }, { x: 0, y: 0 })) as RectEntity;
    const other = doc.add(new RectEntity({ x: 200, y: 0 }, { x: 300, y: 50 })) as RectEntity;
    const j1 = (addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b")) as { joint: { id: string } }).joint;
    addJoint(doc, s, ref(side.id, "mid_r"), ref(wall.id, "mid_l"));
    const sideOutline = side.outlinePoints(0.01);
    const r = bakeJoints(doc, [j1.id]);
    expect(r.joints).toBe(2);
    expect(r.shapes).toBe(3);
    expect((doc.entities.find((e) => e.id === side.id) as PolylineEntity).outlinePoints()).toEqual(sideOutline);
    expect(doc.entities.find((e) => e.id === other.id)).toBeInstanceOf(RectEntity);
  });

  it("copies a joint only when both of its shapes were copied", () => {
    const { doc, base, wall, s } = doc2();
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    expect(jointsForCopy(doc.fingerJoints, new Map([[base.id, "nb"]]))).toEqual([]);
    const c = jointsForCopy(
      doc.fingerJoints,
      new Map([
        [base.id, "nb"],
        [wall.id, "nw"],
      ]),
    );
    expect(c).toHaveLength(1);
    expect([c[0].a.entityId, c[0].b.entityId]).toEqual(["nw", "nb"]);
    expect(c[0].id).not.toBe(doc.fingerJoints[0].id);
  });
});

describe("finger joints through the clipboard", () => {
  const host = { pushHistory: () => {}, solve: () => {} };
  it("copying both panels copies the joint, onto the copies, every paste", async () => {
    const { Clipboard } = await import("../src/shell/clipboard");
    const { doc, base, wall, s } = doc2();
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    base.selected = wall.selected = true;
    const cb = new Clipboard(doc, host);
    cb.copy();
    cb.paste();
    cb.paste();
    expect(doc.fingerJoints).toHaveLength(3);
    doc.syncJoints();
    expect(doc.fingerJointProblems.size).toBe(0);
    const ids = new Set(doc.entities.map((e) => e.id));
    for (const j of doc.fingerJoints) {
      expect(ids.has(j.a.entityId) && ids.has(j.b.entityId)).toBe(true);
    }
    // Each paste's joint joins that paste's two panels, not the originals.
    expect(new Set(doc.fingerJoints.map((j) => j.b.entityId)).size).toBe(3);
  });

  it("copying one panel leaves its joint behind", async () => {
    const { Clipboard } = await import("../src/shell/clipboard");
    const { doc, base, wall, s } = doc2();
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    base.selected = true;
    new Clipboard(doc, host).duplicate();
    expect(doc.fingerJoints).toHaveLength(1);
  });
});
