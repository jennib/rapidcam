/**
 * Where two snap points share a spot, the one that can hold a constraint wins.
 *
 * Found drawing a Reuleaux triangle: three arcs, each centred on a corner of a
 * construction triangle. Every click landed on its corner and showed a snap, and
 * one arc's centre was joined to nothing — the sketch read "4 free" where 3
 * were. The corner is also the QUADRANT of the arc drawn just before (that arc
 * runs from 0° and passes the axis), a quadrant snap carries no point `key`, and
 * the pickup loop let the later of two equal candidates win. The cursor showed a
 * snap, the tool read "nothing to constrain to", and the point landed on the
 * corner attached to nothing: joined to the eye, free to drift the moment
 * anything moved.
 *
 * Assertions go through `constraintsForSnap` as well as to the snap itself,
 * because a snap that REPORTS the right point and builds no constraint is
 * exactly the failure — and the control cases show the quadrant still wins where
 * nothing better is there, so a probe that always answered "endpoint" would fail.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { intersectionsNear } from "../src/core/intersect";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import { ArcEntity, type Entity, LineEntity } from "../src/model/entities";
import { constraintsForSnap } from "../src/tools/lineTool";
import type { ToolContext } from "../src/tools/tool";
import { Viewport } from "../src/view/viewport";

const RAD = Math.PI / 180;

let doc: CADDocument;
let view: Viewport;
let engine: SnapEngine;

function add<T extends Entity>(e: T): T {
  doc.add(e);
  return e;
}

function snapAt(p: { x: number; y: number }) {
  return engine.resolve(view.worldToScreen(p), view, doc).snap;
}

beforeEach(() => {
  doc = new CADDocument({ width: 400, height: 400 });
  doc.stockRect = null;
  view = new Viewport();
  view.scale = 4; // a real working zoom: the 10px pickup band is 2.5mm
  view.width = 1200;
  view.height = 900;
  engine = new SnapEngine();
  engine.gridEnabled = false;
});

describe("an arc that starts on an axis", () => {
  it("snaps to its start, which can be constrained — not to its quadrant, which cannot", () => {
    // Starts at 0°: its start point and its right-hand quadrant are one spot.
    const arc = add(new ArcEntity({ x: 100, y: 100 }, 50, 0, 90 * RAD));
    const s = snapAt({ x: 150, y: 100 });
    expect(s?.entityId).toBe(arc.id);
    expect(s?.key, "the snap must carry the key a coincident needs").toBe("start");
    expect(s?.kind).toBe("endpoint");
  });

  it("builds the coincident the snap promises", () => {
    const arc = add(new ArcEntity({ x: 100, y: 100 }, 50, 0, 90 * RAD));
    const snap = snapAt({ x: 150, y: 100 });
    const made = constraintsForSnap({ doc } as unknown as ToolContext, "new", "c", snap);
    expect(made).toHaveLength(1);
    expect(made[0].type).toBe("coincident");
    expect(made[0].points.map((p) => `${p.entityId}.${p.key}`)).toContain(`${arc.id}.start`);
  });

  it("control: a quadrant with nothing under it is still a quadrant", () => {
    // 0°→180° puts the top quadrant mid-arc, away from both ends.
    add(new ArcEntity({ x: 100, y: 100 }, 50, 0, 180 * RAD));
    expect(snapAt({ x: 100, y: 150 })?.kind).toBe("quadrant");
  });
});

describe("an arc that runs through a corner", () => {
  // The case the Reuleaux drive actually hit — the quadrant case above was the
  // first diagnosis and turned out not to be it. An arc through a corner CROSSES
  // the line that ends there, and a crossing is solved numerically while the
  // line's end is stored, so the two differ by solver residue. Here the line
  // ends 1e-4 mm past the arc, which puts the crossing a few thousandths of a
  // pixel nearer a cursor dead on it than the line's own end is: a strict
  // nearest-wins rule picks the crossing, which carries no point key.
  function corner() {
    const line = add(new LineEntity({ x: 100, y: 100 }, { x: 180.0001, y: 100 }));
    // Centre (160,170), radius sqrt(20² + 70²): passes through (180,100) at -74°,
    // mid-arc, with no end or quadrant anywhere near.
    const r = Math.hypot(20, 70);
    const arc = add(new ArcEntity({ x: 160, y: 170 }, r, -90 * RAD, -60 * RAD));
    return { line, arc };
  }

  it("control: the crossing is really there, and nearer the cursor than the corner is", () => {
    // Without this the assertion below could pass because there was never a
    // crossing to beat the corner — a probe that cannot fail.
    const { line, arc } = corner();
    const hits = intersectionsNear([line, arc], { x: 180, y: 100 }, 2);
    expect(hits).toHaveLength(1);
    const cursor = { x: 180, y: 100 };
    expect(Math.hypot(hits[0].pos.x - cursor.x, hits[0].pos.y - cursor.y)).toBeLessThan(
      Math.hypot(line.b.x - cursor.x, line.b.y - cursor.y),
    );
  });

  it("keeps the corner, so the point can be joined to it", () => {
    const { line } = corner();
    const s = snapAt({ x: 180, y: 100 });
    expect(s?.kind).not.toBe("intersection");
    expect(s?.entityId).toBe(line.id);
    expect(s?.key).toBe("b");
    const made = constraintsForSnap({ doc } as unknown as ToolContext, "new", "c", s);
    expect(made).toHaveLength(1);
    expect(made[0].type).toBe("coincident");
  });

  it("control: a genuine crossing with no corner under it is still a crossing", () => {
    // Line ends well short of the arc, so (180,100) is only where two bodies meet.
    doc.add(new LineEntity({ x: 100, y: 100 }, { x: 230, y: 100 }));
    doc.add(new ArcEntity({ x: 160, y: 170 }, Math.hypot(20, 70), -90 * RAD, -60 * RAD));
    expect(snapAt({ x: 180, y: 100 })?.kind).toBe("intersection");
  });
});

describe("a corner that is also another arc's quadrant", () => {
  function corner() {
    const line = add(new LineEntity({ x: 150, y: 100 }, { x: 150, y: 160 }));
    // Drawn AFTER the line, so it is the later candidate at the tie. Spans -30°→30°,
    // which passes 0° — a quadrant exactly on the line's end.
    const arc = add(new ArcEntity({ x: 100, y: 100 }, 50, -30 * RAD, 30 * RAD));
    return { line, arc };
  }

  it("snaps to the line's end, so the point can be joined to it", () => {
    const { line } = corner();
    const s = snapAt({ x: 150, y: 100 });
    expect(s?.entityId).toBe(line.id);
    expect(s?.key).toBe("a");
    const made = constraintsForSnap({ doc } as unknown as ToolContext, "new", "c", s);
    expect(made).toHaveLength(1);
    expect(made[0].type).toBe("coincident");
  });

  it("control: the same quadrant with no line end under it stays a quadrant", () => {
    add(new ArcEntity({ x: 100, y: 100 }, 50, -30 * RAD, 30 * RAD));
    const s = snapAt({ x: 150, y: 100 });
    expect(s?.kind).toBe("quadrant");
    expect(s?.key).toBeUndefined();
  });

  it("control: a constrainable point that is merely NEAR does not take over", () => {
    // 2mm (8px) from the quadrant: close enough to be a candidate, far enough
    // that the eye sees two markers. The cursor is dead on the quadrant, so the
    // quadrant is what it means.
    add(new LineEntity({ x: 150, y: 102 }, { x: 150, y: 160 }));
    add(new ArcEntity({ x: 100, y: 100 }, 50, -30 * RAD, 30 * RAD));
    expect(snapAt({ x: 150, y: 100 })?.kind).toBe("quadrant");
  });
});
