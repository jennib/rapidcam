/**
 * Two basics that had no way in: drawing a point (#246), and zooming to the
 * selection (#247).
 *
 * `PointEntity` was a fully supported type — schema, properties section, snap
 * points, DXF import, generator API — that a user could not create. Fit View
 * always fits the work area UNION all geometry, so a 5mm detail on a 1200mm
 * sheet could only be reached by scroll-wheeling.
 */

import { describe, expect, it } from "vitest";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { CircleEntity, LineEntity, PointEntity } from "../src/model/entities";
import { PointTool } from "../src/tools/pointTool";
import { SnapEngine } from "../src/input/snapping";
import { Viewport } from "../src/view/viewport";
import { zoomToSelectionBounds } from "../src/core/transform";

// --- Point tool --------------------------------------------------------------

function pointRig() {
  const doc = new CADDocument({ width: 400, height: 400 });
  doc.stockRect = null;
  const view = new Viewport();
  view.scale = 4;
  view.width = 1200;
  view.height = 900;
  const snapEngine = new SnapEngine();
  snapEngine.gridEnabled = false;
  const opened: unknown[][] = [];
  const anchors: { x: number; y: number }[] = [];
  // A partial ToolContext — the tool touches doc, view, history, solve and the
  // Type to Draw hooks only.
  const ctx: any = {
    doc,
    view,
    pushHistory: () => {},
    solve: () => {},
    requestRender: () => {},
    notify: () => {},
    closeTypeToDraw: () => {},
    openTypeToDraw: (p: { x: number; y: number }, fields: unknown[]) => {
      anchors.push(p);
      opened.push(fields);
    },
  };
  const snapAt = (p: { x: number; y: number }) =>
    snapEngine.resolve(view.worldToScreen(p), view, doc).snap;
  const points = () => doc.entities.filter((e) => e.type === "point" && e.id !== ORIGIN_ENTITY_ID);
  return { doc, ctx, view, snapAt, points, opened, anchors };
}

const evt = (world: { x: number; y: number }, snap: unknown = null) =>
  ({
    world,
    worldRaw: world,
    screen: world,
    snap,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  }) as any;

describe("Point tool", () => {
  it("places one point per click and stays armed", () => {
    const r = pointRig();
    const t = new PointTool();
    t.onActivate?.(r.ctx);

    t.onPointerDown?.(evt({ x: 30, y: 40 }), r.ctx);
    t.onPointerDown?.(evt({ x: 60, y: 40 }), r.ctx);
    t.onPointerDown?.(evt({ x: 90, y: 40 }), r.ctx);

    // Three clicks, three points — a bolt circle is a run of clicks, so the
    // tool must not hand back to Select after the first (AutoCAD's POINT
    // repeats until Escape).
    expect(r.points().map((p) => (p as PointEntity).pos)).toEqual([
      { x: 30, y: 40 },
      { x: 60, y: 40 },
      { x: 90, y: 40 },
    ]);
  });

  it("re-arms the X/Y field after each placement", () => {
    const r = pointRig();
    const t = new PointTool();
    t.onActivate?.(r.ctx);
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]).toHaveLength(2); // X and Y, not one combined field

    t.onPointerDown?.(evt({ x: 10, y: 10 }), r.ctx);
    expect(r.opened.length, "the field should re-open for the next point").toBe(2);
  });

  it("constrains a point dropped on a line's body", () => {
    const r = pointRig();
    const line = r.doc.add(new LineEntity({ x: 0, y: 100 }, { x: 100, y: 100 }));
    const t = new PointTool();
    t.onActivate?.(r.ctx);

    // A quarter along — clear of both endpoints and the midpoint, which are
    // exact snaps and would give a `coincident` instead.
    const at = { x: 25, y: 100 };
    t.onPointerDown?.(evt(at, r.snapAt(at)), r.ctx);

    expect(r.doc.constraints.map((c) => c.type)).toEqual(["pointOnLine"]);
    expect(r.doc.constraints[0].entities[0]).toBe(line.id);
  });

  it("constrains a point dropped on a circle's rim", () => {
    const r = pointRig();
    const c = r.doc.add(new CircleEntity({ x: 100, y: 100 }, 50));
    const t = new PointTool();
    t.onActivate?.(r.ctx);

    const a = Math.PI / 6; // no quadrant here
    const at = { x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) };
    t.onPointerDown?.(evt(at, r.snapAt(at)), r.ctx);

    expect(r.doc.constraints.map((x) => x.type)).toEqual(["pointOnCircle"]);
    expect(r.doc.constraints[0].entities[0]).toBe(c.id);
  });

  it("opens its field somewhere the user can see it", () => {
    // App.openTypeToDraw positions the box by worldToScreen and does NOT clamp
    // to the viewport. This tool arms on ACTIVATION, before there is a cursor
    // to anchor to, so the anchor has to be chosen — the first version used the
    // world origin and went off-screen the moment you panned away from it.
    const r = pointRig();
    // Pan a long way from the origin, as a real drawing does.
    r.view.tx = -4000;
    r.view.ty = -3000;
    const vis = r.view.visibleWorldBounds();

    const t = new PointTool();
    t.onActivate?.(r.ctx);

    const anchor = r.anchors[0];
    expect(anchor.x).toBeGreaterThanOrEqual(vis.min.x);
    expect(anchor.x).toBeLessThanOrEqual(vis.max.x);
    expect(anchor.y).toBeGreaterThanOrEqual(vis.min.y);
    expect(anchor.y).toBeLessThanOrEqual(vis.max.y);

    // Positive control: the origin — what the first version used — is NOT on
    // screen here, so the assertion above is testing something.
    expect(vis.min.x > 0 || vis.max.x < 0 || vis.min.y > 0 || vis.max.y < 0).toBe(true);
  });

  it("re-opens the field beside the point just placed", () => {
    const r = pointRig();
    const t = new PointTool();
    t.onActivate?.(r.ctx);
    t.onPointerDown?.(evt({ x: 77, y: 88 }), r.ctx);
    expect(r.anchors[1]).toEqual({ x: 77, y: 88 });
  });

  it("adds no constraint for a click in open space", () => {
    // The control. A tool that always constrains would over-define every
    // drawing, and "pointOnLine" against nothing holds the point nowhere.
    const r = pointRig();
    r.doc.add(new LineEntity({ x: 0, y: 100 }, { x: 100, y: 100 }));
    const t = new PointTool();
    t.onActivate?.(r.ctx);
    const at = { x: 25, y: 300 }; // nowhere near the line
    t.onPointerDown?.(evt(at, r.snapAt(at)), r.ctx);

    expect(r.points()).toHaveLength(1);
    expect(r.doc.constraints).toEqual([]);
  });
});

// --- Zoom to Selection -------------------------------------------------------

/**
 * `App.fitSelection` minus the DOM.
 *
 * Calls the REAL `zoomToSelectionBounds` rather than repeating its arithmetic —
 * the first draft of this file reimplemented the padding, which is a copy
 * checked against a copy and would have gone on passing if the rule changed.
 * Only `view.fit(b, 48)` is restated, and that line is in app.ts verbatim.
 */
function fitSelection(view: Viewport, selected: LineEntity[] | PointEntity[]): boolean {
  const b = zoomToSelectionBounds(selected as never);
  if (!b) return false;
  view.fit(b, 48);
  return true;
}

describe("Zoom to Selection", () => {
  const view = () => {
    const v = new Viewport();
    v.width = 1200;
    v.height = 900;
    return v;
  };

  it("frames a small detail that Fit View would leave tiny", () => {
    const v = view();
    // The case from the issue: a 5mm feature on a big sheet.
    const detail = new LineEntity({ x: 1000, y: 500 }, { x: 1005, y: 500 });
    expect(fitSelection(v, [detail])).toBe(true);

    // The detail must fill a useful part of the viewport, not a few pixels.
    const px = 5 * v.scale;
    expect(px).toBeGreaterThan(200);

    // and be centred.
    const c = v.worldToScreen({ x: 1002.5, y: 500 });
    expect(c.x).toBeCloseTo(600, 0);
    expect(c.y).toBeCloseTo(450, 0);
  });

  it("does not pin the scale to the maximum for a single point", () => {
    // A point has no extent, and `Viewport.fit` guards a zero-size box only by
    // clamping — which lands at MAX_SCALE (400 px/mm), a screen of nothing
    // around an invisible thing. The padding is what stops that.
    const v = view();
    expect(fitSelection(v, [new PointEntity({ x: 50, y: 50 })])).toBe(true);
    expect(v.scale).toBeLessThan(100);
    expect(v.scale).toBeGreaterThan(1);
  });

  it("does not pin the scale for a perfectly horizontal line either", () => {
    // Zero HEIGHT is the same degenerate case with one axis hidden, and it is
    // far more common than a lone point.
    const v = view();
    expect(fitSelection(v, [new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 })])).toBe(true);
    expect(v.scale).toBeLessThan(100);
  });

  it("reports nothing to do for an empty selection", () => {
    expect(fitSelection(view(), [])).toBe(false);
  });
});
