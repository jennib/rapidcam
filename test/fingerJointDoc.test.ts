import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";
import { applyFlipH, applyRotate } from "../src/core/transform";
import type { Vec2 } from "../src/core/vec2";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";
import { type FingerJointDef, defaultJointSettings } from "../src/model/fingerJoint";

const IN = 25.4;
const T = 6; // stock thickness, mm

function area(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** A 4in square base with a 4×2in wall drawn below it, as the tutorial draws them. */
function pair() {
  const doc = new CADDocument({ width: 400, height: 400 }, "in");
  doc.stockThickness = T;
  const base = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 4 * IN, y: 4 * IN })) as RectEntity;
  const wall = doc.add(new RectEntity({ x: 0, y: -2 * IN }, { x: 4 * IN, y: 0 })) as RectEntity;
  const joint: FingerJointDef = {
    id: "fj1",
    ...defaultJointSettings("in", T),
    a: { entityId: wall.id, edgeKey: "mid_t" },
    b: { entityId: base.id, edgeKey: "mid_b" },
  };
  doc.fingerJoints.push(joint);
  doc.syncJoints();
  return { doc, base, wall, joint };
}

const baseOp = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "x",
  name: "op",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3.175,
  feedrate: 900,
  plungeRate: 250,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -T,
  stepdown: T,
  stepover: 0.4,
  ...over,
});

describe("a joint changes the outline, and only the outline", () => {
  it("cuts slots into the base and fingers into the wall", () => {
    const { doc, base, wall } = pair();
    expect(doc.fingerJointProblems.size).toBe(0);
    const plain = 4 * IN * 4 * IN;
    // Slots remove material from the base; the wall loses everything but its fingers.
    expect(area(base.outlinePoints())).toBeLessThan(plain);
    expect(area(wall.outlinePoints())).toBeLessThan(4 * IN * 2 * IN);
    // The drawn shape — what constraints and dimensions address — is untouched.
    expect(base.corners()).toEqual([
      { x: 0, y: 0 },
      { x: 4 * IN, y: 0 },
      { x: 4 * IN, y: 4 * IN },
      { x: 0, y: 4 * IN },
    ]);
    // Keep-outside: the joint never pokes past the drawn panel.
    expect(base.bounds()).toEqual({ min: { x: 0, y: 0 }, max: { x: 4 * IN, y: 4 * IN } });
  });

  it("the two parts mesh: base slots over the wall's fingers, wider by the allowance", () => {
    const { doc, base, wall, joint } = pair();
    // Square corners, so a slot's floor run IS the slot width (a dog-bone shortens it).
    joint.fillet = "none";
    doc.syncJoints();
    // Base slots dip from y=0 up to y=T; wall fingers stand up to y=0 from y=-T.
    const slotRuns = runsAtY(base.outlinePoints(), T);
    const fingerRuns = runsAtY(wall.outlinePoints(), 0);
    expect(slotRuns.length).toBe(fingerRuns.length);
    expect(slotRuns.length).toBeGreaterThan(0);
    for (let i = 0; i < slotRuns.length; i++) {
      const s = slotRuns[i];
      const f = fingerRuns[i];
      expect((s[0] + s[1]) / 2).toBeCloseTo((f[0] + f[1]) / 2, 6);
      expect(s[1] - s[0] - (f[1] - f[0])).toBeCloseTo(joint.allowance, 6);
    }
  });

  it("no diagonal at a corner where a recessed border meets the next edge", () => {
    const { doc, wall } = pair();
    // Joint a second edge of the wall too (its left edge, to a 2in-tall side).
    const side = doc.add(new RectEntity({ x: -2 * IN, y: -2 * IN }, { x: 0, y: 0 })) as RectEntity;
    doc.fingerJoints.push({
      id: "fj2",
      ...defaultJointSettings("in", T),
      a: { entityId: wall.id, edgeKey: "mid_l" },
      b: { entityId: side.id, edgeKey: "mid_r" },
    });
    doc.syncJoints();
    expect(doc.fingerJointProblems.size).toBe(0);
    const pts = wall.outlinePoints();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      // Every run of a square comb (no fillet here? dog-bone default has arcs)
      // is axis-aligned OR part of a relief arc; a bridging diagonal is neither:
      // it would be long. Relief chords are shorter than the fillet radius·√2.
      const axis = Math.abs(p.x - q.x) < 1e-6 || Math.abs(p.y - q.y) < 1e-6;
      if (!axis) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(2 * (IN / 16));
    }
    // The wall's top-left corner region is recessed on BOTH edges: (T, -T) in from the corner.
    expect(pts.some((p) => Math.abs(p.x - T) < 1e-6 && Math.abs(p.y - -T) < 1e-6)).toBe(true);
  });
});

/** x-intervals of horizontal outline runs lying at height y. */
function runsAtY(pts: Vec2[], y: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    if (Math.abs(p.y - y) < 1e-9 && Math.abs(q.y - y) < 1e-9 && Math.abs(p.x - q.x) > 1e-6)
      out.push([Math.min(p.x, q.x), Math.max(p.x, q.x)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

describe("the program cuts what the canvas draws", () => {
  it("a jointed rectangle posts the same G-code as a polyline with the same outline", () => {
    const { doc, base } = pair();
    const same = new PolylineEntity(base.outlinePoints(), true, "copy");
    const d2 = new CADDocument({ width: 400, height: 400 }, "in");
    d2.stockThickness = T;
    d2.add(same);
    const g1 = generateGCode([baseOp({ entityIds: [base.id] })], doc);
    const g2 = generateGCode([baseOp({ entityIds: [same.id] })], d2);
    const strip = (s: string) =>
      s
        .split("\n")
        .filter((l) => !l.startsWith(";") && !l.startsWith("("))
        .join("\n");
    expect(strip(g1)).toBe(strip(g2));
    // And it is not the plain square's program.
    const d3 = new CADDocument({ width: 400, height: 400 }, "in");
    d3.stockThickness = T;
    const sq = d3.add(new RectEntity({ x: 0, y: 0 }, { x: 4 * IN, y: 4 * IN }));
    expect(strip(generateGCode([baseOp({ entityIds: [sq.id] })], d3))).not.toBe(strip(g1));
  });
});

describe("persistence", () => {
  it("survives save → open, and the opened copy cuts the joint", () => {
    const { doc, base } = pair();
    const file = serializeDoc(doc, "t");
    expect(file.fingerJoints).toHaveLength(1);
    const d2 = new CADDocument({ width: 1, height: 1 }, "mm");
    applyFile(d2, parseRcam(JSON.stringify(file)));
    const b2 = d2.entities.find((e) => e.id === base.id) as RectEntity;
    expect(b2.outlinePoints()).toEqual(base.outlinePoints());
  });

  it("a document without joints writes no fingerJoints key (old files re-save unchanged)", () => {
    const doc = new CADDocument({ width: 100, height: 100 }, "mm");
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    expect("fingerJoints" in serializeDoc(doc, "t")).toBe(false);
    expect("fingerJoints" in doc.snapshot()).toBe(false);
  });

  it("the runtime edge map never reaches the file", () => {
    const { doc } = pair();
    expect(JSON.stringify(serializeDoc(doc, "t"))).not.toContain("edgeJoints");
  });

  it("undo restores the joint", () => {
    const { doc, base } = pair();
    const snap = doc.snapshot();
    const jointed = base.outlinePoints();
    doc.fingerJoints = [];
    doc.syncJoints();
    expect(base.outlinePoints()).toHaveLength(4);
    doc.restore(snap);
    const b2 = doc.entities.find((e) => e.id === base.id) as RectEntity;
    expect(b2.outlinePoints()).toEqual(jointed);
  });
});

describe("the joint follows its panels", () => {
  it("follows the stock thickness when it is set to", () => {
    const { doc, base } = pair();
    doc.stockThickness = 3;
    doc.syncJoints();
    expect(doc.fingerJoints[0].depthB).toBe(3);
    expect(runsAtY(base.outlinePoints(), 3).length).toBeGreaterThan(0);
  });

  it("an edge resized out of step reports a length mismatch and draws plain edges", () => {
    const { doc, base, wall } = pair();
    wall.p1 = { x: 3 * IN, y: 0 };
    doc.syncJoints();
    expect(doc.fingerJointProblems.get("fj1")).toBe("length-mismatch");
    expect(base.outlinePoints()).toHaveLength(4);
    expect(wall.outlinePoints()).toHaveLength(4);
    // Back in step, back in joint.
    wall.p1 = { x: 4 * IN, y: 0 };
    doc.syncJoints();
    expect(doc.fingerJointProblems.size).toBe(0);
    expect(base.outlinePoints().length).toBeGreaterThan(4);
  });

  it("deleting a partner removes the joint; the other edge goes back to plain", () => {
    const { doc, base, wall } = pair();
    doc.remove(wall);
    expect(doc.fingerJoints).toHaveLength(0);
    expect(base.outlinePoints()).toHaveLength(4);
  });

  it("mirroring a panel carries the joint to the edge it landed on", () => {
    const { doc, base } = pair();
    // Joint the base's LEFT edge to a side panel instead.
    const side = doc.add(new RectEntity({ x: -2 * IN, y: 0 }, { x: 0, y: 4 * IN })) as RectEntity;
    doc.fingerJoints = [
      {
        id: "fjL",
        ...defaultJointSettings("in", T),
        a: { entityId: side.id, edgeKey: "mid_r" },
        b: { entityId: base.id, edgeKey: "mid_l" },
      },
    ];
    doc.syncJoints();
    // Slots on the left: some outline point sits T in from x = 0.
    expect(base.outlinePoints().some((p) => Math.abs(p.x - T) < 1e-9)).toBe(true);
    applyFlipH([base], 2 * IN);
    doc.syncJoints();
    expect(doc.fingerJoints[0].b.edgeKey).toBe("mid_r");
    const pts = base.outlinePoints();
    expect(pts.some((p) => Math.abs(p.x - (4 * IN - T)) < 1e-9)).toBe(true);
    expect(pts.some((p) => Math.abs(p.x - T) < 1e-9)).toBe(false);
  });

  it("flipping a polyline (which reverses its vertices) keeps the joint on the same edge", () => {
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    doc.stockThickness = T;
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 60 },
          { x: 0, y: 60 },
        ],
        true,
      ),
    ) as PolylineEntity;
    const mate = doc.add(new RectEntity({ x: 0, y: -40 }, { x: 100, y: 0 })) as RectEntity;
    doc.fingerJoints.push({
      id: "fjP",
      ...defaultJointSettings("mm", T),
      a: { entityId: mate.id, edgeKey: "mid_t" },
      b: { entityId: poly.id, edgeKey: `mid_${poly.vertexIds[0]}` },
    });
    doc.syncJoints();
    const bottomSlots = () => runsAtY(poly.outlinePoints(), T).length;
    expect(bottomSlots()).toBeGreaterThan(0);
    applyFlipH([poly], 50); // symmetric about x=50: same place, vertices reversed
    doc.syncJoints();
    expect(doc.fingerJointProblems.size).toBe(0);
    // Still the bottom edge — not the neighbouring right edge.
    expect(bottomSlots()).toBeGreaterThan(0);
    expect(poly.outlinePoints().some((p) => Math.abs(p.x - (100 - T)) < 1e-9)).toBe(false);
  });

  it("rotating a jointed panel off the quarter-turns keeps the joint, cut once", () => {
    const { doc, base } = pair();
    const before = area(base.outlinePoints());
    applyRotate(doc.entities, 0, 0, Math.PI / 6, (oldE, newE) => {
      doc.entities[doc.entities.indexOf(oldE)] = newE;
    });
    doc.syncJoints();
    expect(doc.fingerJointProblems.size).toBe(0);
    const poly = doc.entities.find((e) => e.id === base.id) as PolylineEntity;
    expect(poly).toBeInstanceOf(PolylineEntity);
    // The plain square became the polyline's points (4 of them), and the joint
    // re-applied on top: same area as before the rotate, not cut twice.
    expect(poly.points).toHaveLength(4);
    expect(area(poly.outlinePoints())).toBeCloseTo(before, 6);
  });

  it("a vertex deleted from under a joint reports the edge missing — never re-points", () => {
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    doc.stockThickness = T;
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 60 },
          { x: 0, y: 60 },
        ],
        true,
      ),
    ) as PolylineEntity;
    const mate = doc.add(new RectEntity({ x: 0, y: -40 }, { x: 100, y: 0 })) as RectEntity;
    doc.fingerJoints.push({
      id: "fjV",
      ...defaultJointSettings("mm", T),
      a: { entityId: mate.id, edgeKey: "mid_t" },
      b: { entityId: poly.id, edgeKey: `mid_${poly.vertexIds[0]}` },
    });
    doc.syncJoints();
    // Remove the bottom-right vertex: the bottom edge no longer exists.
    poly.points.splice(1, 1);
    poly.vertexIds.splice(1, 1);
    doc.syncJoints();
    expect(doc.fingerJointProblems.get("fjV")).toBe("missing-edge");
    expect(doc.fingerJoints).toHaveLength(1);
    expect(poly.outlinePoints()).toHaveLength(3);
  });
});
