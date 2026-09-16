/**
 * PenTool — the pen gesture, and what it builds (#248).
 *
 * The thing worth pinning here is that a press is TWO gestures depending on
 * whether the pointer moves: a click is a corner, a drag is a smooth node with
 * its handles pulled out. Nothing else in this app overloads a press that way
 * (dragDraw.ts makes a drag mean the same as a click, faster), so it is exactly
 * the kind of thing that gets refactored away by someone who reads the click
 * path and assumes the drag path is the same.
 *
 * Every assertion is about the ENTITY that comes out, not the tool's private
 * state: a tool whose internals are right and whose commit drops the handles
 * is the failure mode that matters.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolyBezierEntity } from "../src/model/entities";
import { SnapEngine } from "../src/input/snapping";
import { PenTool } from "../src/tools/penTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import type { Vec2 } from "../src/core/vec2";

interface Harness {
  ctx: ToolContext;
  type(len: string, angle: string): boolean | undefined;
  emptyBackspace(): void;
  fieldsOpen(): boolean;
  solves: number;
}

function makeCtx(doc: CADDocument): Harness {
  let onCommit: ((raws: string[]) => boolean | undefined) | null = null;
  let onEmptyBackspace: (() => void) | null = null;
  const h: Harness = {
    ctx: {
      doc,
      view: { scale: 1, toWorldLen: (px: number) => px } as unknown as ToolContext["view"],
      requestRender() {},
      solve() {
        h.solves++;
      },
      pushHistory() {},
      openDimEditor() {},
      currentDof: () => 0,
      openTypeToDraw(_pos, _fields, handlers) {
        onCommit = handlers.onCommit;
        onEmptyBackspace = handlers.onEmptyBackspace ?? null;
      },
      activateTool() {},
      closeTypeToDraw() {
        onCommit = null;
        onEmptyBackspace = null;
      },
      notify() {},
      setHint() {},
      snap: new SnapEngine(),
    },
    fieldsOpen: () => onCommit !== null,
    emptyBackspace: () => {
      if (!onEmptyBackspace) throw new Error("no Backspace hook is armed");
      onEmptyBackspace();
    },
    type(len, angle) {
      if (!onCommit) throw new Error("no Type to Draw field is open");
      return onCommit([len, angle]);
    },
    solves: 0,
  };
  return h;
}

function evt(pos: Vec2, screen?: Vec2, shiftKey = false, altKey = false): ToolPointerEvent {
  return {
    world: pos,
    worldRaw: pos,
    // The pull threshold is measured in SCREEN px, so a test that wants a drag
    // has to move the screen point — passing world coordinates through as
    // screen ones (scale 1) is what makes that work out here.
    screen: screen ?? pos,
    snap: null,
    button: 0,
    shiftKey,
    ctrlKey: false,
    altKey,
  };
}

/** A plain click: press and release without moving. */
function click(t: PenTool, h: Harness, p: Vec2): void {
  t.onPointerDown(evt(p), h.ctx);
  t.onPointerUp(evt(p), h.ctx);
}

/** A pen drag: press at `p`, pull to `to`, release — the smooth-node gesture. */
function drag(t: PenTool, h: Harness, p: Vec2, to: Vec2): void {
  t.onPointerDown(evt(p), h.ctx);
  t.onPointerMove(evt(to), h.ctx);
  t.onPointerUp(evt(to), h.ctx);
}

/** A Shift-modified pen drag: the pull is constrained to a 45° step. */
function dragShift(t: PenTool, h: Harness, p: Vec2, to: Vec2): void {
  t.onPointerDown(evt(p), h.ctx);
  t.onPointerMove(evt(to, to, true), h.ctx);
  t.onPointerUp(evt(to), h.ctx);
}

/** An Alt-click: press and release on the spot with Alt held. */
function altClick(t: PenTool, h: Harness, p: Vec2): void {
  t.onPointerDown(evt(p, p, false, true), h.ctx);
  t.onPointerUp(evt(p, p, false, true), h.ctx);
}

/** An Alt-modified pen drag: only the OUT handle is placed (the pair breaks). */
function altDrag(t: PenTool, h: Harness, p: Vec2, to: Vec2): void {
  t.onPointerDown(evt(p, p, false, true), h.ctx);
  t.onPointerMove(evt(to, to, false, true), h.ctx);
  t.onPointerUp(evt(to, to, false, true), h.ctx);
}

const press = (t: PenTool, h: Harness, key: string) =>
  t.onKeyDown({ key } as KeyboardEvent, h.ctx);

const only = (doc: CADDocument): PolyBezierEntity => {
  const found = doc.entities.filter((e): e is PolyBezierEntity => e instanceof PolyBezierEntity);
  expect(found).toHaveLength(1);
  return found[0];
};

describe("the press is two gestures", () => {
  it("a click leaves a CORNER — handles tucked on the knot", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 50, y: 0 });
    press(t, h, "Enter");

    const pb = only(doc);
    expect(pb.nodes.every((n) => n.smooth)).toBe(false);
    for (const n of pb.nodes) {
      expect(n.inH).toEqual(n.pos);
      expect(n.outH).toEqual(n.pos);
    }
    // A chain of corners with no handles out is a polyline drawn the long way:
    // the segment is straight, which is what the preview promised.
    const pts = pb.outlinePoints(0.01);
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1].x).toBeCloseTo(50, 9);
    expect(pts.every((p) => Math.abs(p.y) < 1e-9)).toBe(true);
  });

  it("a drag pulls BOTH handles out symmetrically and marks the node SMOOTH", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    drag(t, h, { x: 0, y: 0 }, { x: 0, y: 30 }); // pull straight up
    click(t, h, { x: 60, y: 0 });
    press(t, h, "Enter");

    const pb = only(doc);
    expect(pb.nodes[0].smooth).toBe(true);
    expect(pb.nodes[0].pos).toEqual({ x: 0, y: 0 }); // the knot did NOT follow the drag
    expect(pb.nodes[0].outH).toEqual({ x: 0, y: 30 });
    // Reflected through the knot at the SAME length. An earlier draft used
    // `reflowSmooth` here, which keeps the opposite handle's own length — zero
    // at creation — and this assertion said `{0,0}` as though that were the
    // intent. Driving the tool showed what it really meant: the segment
    // ARRIVING at the node came out dead straight and kinked into the curve.
    expect(pb.nodes[0].inH).toEqual({ x: 0, y: -30 });
    // And the curve genuinely bends: it leaves the knot heading north.
    const pts = pb.outlinePoints(0.01);
    expect(pts[1].y).toBeGreaterThan(0);
  });

  it("bends the segment ARRIVING at a dragged node, not only the one leaving", () => {
    // The failure the symmetric pull exists to prevent, measured on the curve
    // rather than on the handles: a chain drawn click - drag - click must bow
    // away from the straight line on BOTH sides of the middle node.
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    drag(t, h, { x: 80, y: 0 }, { x: 115, y: 45 }); // middle node, handles out
    click(t, h, { x: 160, y: 0 });
    press(t, h, "Enter");

    const pb = only(doc);
    expect(pb.segmentCount()).toBe(2);
    const bow = (from: number, to: number) => {
      // Max |y| over the flattened points strictly inside the given x-range.
      const pts = pb.outlinePoints(0.01).filter((p) => p.x > from && p.x < to);
      return Math.max(...pts.map((p) => Math.abs(p.y)));
    };
    expect(bow(5, 75), "the arriving segment is straight").toBeGreaterThan(1);
    expect(bow(85, 155), "the leaving segment is straight").toBeGreaterThan(1);
  });

  it("does not round a joint because the hand shook", () => {
    // Under PULL_THRESHOLD_PX the press is still a click. Without this a 1px
    // tremor silently turns every corner of a drawing into a curve.
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    t.onPointerDown(evt({ x: 0, y: 0 }), h.ctx);
    t.onPointerMove(evt({ x: 1, y: 0 }), h.ctx); // 1px
    t.onPointerUp(evt({ x: 1, y: 0 }), h.ctx);
    click(t, h, { x: 50, y: 0 });
    press(t, h, "Enter");

    expect(only(doc).nodes[0].smooth).toBe(false);
  });
});

describe("Shift constrains the pull", () => {
  it("snaps the handle pair onto a 45° step and leaves the knot put", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    // Pull to (25, 40): bearing ~58°, which Shift rounds onto the 45° step.
    dragShift(t, h, { x: 0, y: 0 }, { x: 25, y: 40 });
    click(t, h, { x: 60, y: 0 });
    press(t, h, "Enter");

    const n = only(doc).nodes[0];
    expect(n.smooth).toBe(true);
    expect(n.pos).toEqual({ x: 0, y: 0 });
    const len = Math.hypot(25, 40);
    const c = Math.cos(Math.PI / 4);
    const s = Math.sin(Math.PI / 4);
    expect(n.outH.x).toBeCloseTo(len * c, 9);
    expect(n.outH.y).toBeCloseTo(len * s, 9);
    // Reflected through the knot at the same length — the symmetric invariant.
    expect(n.inH.x).toBeCloseTo(-len * c, 9);
    expect(n.inH.y).toBeCloseTo(-len * s, 9);
  });

  it("without Shift the pull still follows the pointer exactly", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    drag(t, h, { x: 0, y: 0 }, { x: 25, y: 40 });
    click(t, h, { x: 60, y: 0 });
    press(t, h, "Enter");

    const n = only(doc).nodes[0];
    expect(n.outH).toEqual({ x: 25, y: 40 });
    expect(n.inH).toEqual({ x: -25, y: -40 });
  });
});

describe("Alt converts and breaks while drawing", () => {
  it("Alt-click pulls a corner's handles out as it turns smooth", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 60, y: 0 });
    click(t, h, { x: 60, y: 40 });
    altClick(t, h, { x: 60, y: 0 }); // toggle the middle node to smooth
    press(t, h, "Enter");

    const n = only(doc).nodes[1];
    expect(n.smooth).toBe(true);
    // `smoothNode`, not just the flag: the handles are pulled OFF the knot.
    expect(Math.hypot(n.inH.x - n.pos.x, n.inH.y - n.pos.y)).toBeGreaterThan(0);
    expect(Math.hypot(n.outH.x - n.pos.x, n.outH.y - n.pos.y)).toBeGreaterThan(0);
  });

  it("Alt-click on a smooth node retracts its handles back to a corner", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    drag(t, h, { x: 0, y: 0 }, { x: 0, y: 30 }); // node 0 smooth
    click(t, h, { x: 60, y: 0 });
    altClick(t, h, { x: 0, y: 0 }); // toggle node 0 back to a corner
    press(t, h, "Enter");

    const n = only(doc).nodes[0];
    expect(n.smooth).toBe(false);
    expect(n.inH).toEqual(n.pos);
    expect(n.outH).toEqual(n.pos);
  });

  it("Alt-click on the first node converts it instead of closing", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 60, y: 0 });
    click(t, h, { x: 60, y: 40 });
    altClick(t, h, { x: 0, y: 0 });
    press(t, h, "Enter");

    const pb = only(doc);
    expect(pb.closed).toBe(false);
    expect(pb.nodes).toHaveLength(3);
    expect(pb.nodes[0].smooth).toBe(true);
  });

  it("Alt-drag places only the out-handle, keeping the arriving side straight", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    altDrag(t, h, { x: 80, y: 0 }, { x: 80, y: 40 });
    click(t, h, { x: 160, y: 0 });
    press(t, h, "Enter");

    const pb = only(doc);
    const n = pb.nodes[1];
    expect(n.smooth).toBe(false);
    expect(n.pos).toEqual({ x: 80, y: 0 });
    expect(n.outH).toEqual({ x: 80, y: 40 });
    expect(n.inH).toEqual({ x: 80, y: 0 }); // tucked → arriving segment straight

    const arr = pb.outlinePoints(0.01).filter((p) => p.x > 0 && p.x < 80);
    expect(Math.max(...arr.map((p) => Math.abs(p.y)))).toBeLessThan(1e-9);
    const dep = pb.outlinePoints(0.01).filter((p) => p.x > 80 && p.x < 160);
    expect(Math.max(...dep.map((p) => Math.abs(p.y)))).toBeGreaterThan(1);
  });
});

describe("finishing", () => {
  it("closes when the first node is clicked again", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 50, y: 0 });
    click(t, h, { x: 50, y: 40 });
    click(t, h, { x: 0, y: 0 }); // back to the start

    const pb = only(doc);
    expect(pb.closed).toBe(true);
    // Closing must not leave a fourth node on top of the first.
    expect(pb.nodes).toHaveLength(3);
    expect(pb.segmentCount()).toBe(3);
  });

  it("Enter finishes open; Escape leaves nothing behind", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 50, y: 0 });
    press(t, h, "Enter");
    expect(only(doc).closed).toBe(false);

    click(t, h, { x: 0, y: 90 });
    click(t, h, { x: 50, y: 90 });
    press(t, h, "Escape");
    expect(doc.entities.filter((e) => e instanceof PolyBezierEntity)).toHaveLength(1);
  });

  it("refuses to commit a one-node chain", () => {
    // One node has no segment; an entity built from it would draw nothing and
    // hit-test as a point that cannot be selected.
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 10, y: 10 });
    press(t, h, "Enter");
    expect(doc.entities.filter((e) => e instanceof PolyBezierEntity)).toHaveLength(0);
  });

  it("Backspace steps back a node", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    click(t, h, { x: 50, y: 0 });
    click(t, h, { x: 50, y: 40 });
    press(t, h, "Backspace");
    press(t, h, "Enter");

    expect(only(doc).nodes).toHaveLength(2);
  });
});

describe("Type to Draw", () => {
  it("arms after the first node and re-arms after each one", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    expect(h.fieldsOpen()).toBe(false);
    click(t, h, { x: 0, y: 0 });
    expect(h.fieldsOpen()).toBe(true);
    h.type("50", "0");
    expect(h.fieldsOpen(), "the next node should be ready to type").toBe(true);
  });

  it("does not arm mid-drag — the press owns the gesture", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    t.onPointerDown(evt({ x: 0, y: 0 }), h.ctx);
    t.onPointerMove(evt({ x: 0, y: 30 }), h.ctx);
    expect(h.fieldsOpen(), "a field opened while the handle is being pulled").toBe(false);
    t.onPointerUp(evt({ x: 0, y: 30 }), h.ctx);
    expect(h.fieldsOpen()).toBe(true);
  });

  it("places an exact node, as a corner", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    h.type("60", "0");
    h.type("40", "90");
    h.type("", ""); // Enter on empty finishes

    const pb = only(doc);
    expect(pb.nodes).toHaveLength(3);
    expect(pb.nodes[1].pos.x).toBeCloseTo(60, 9);
    expect(pb.nodes[1].pos.y).toBeCloseTo(0, 9);
    expect(pb.nodes[2].pos.x).toBeCloseTo(60, 9);
    expect(pb.nodes[2].pos.y).toBeCloseTo(40, 9);
    expect(pb.nodes[1].smooth).toBe(false);
  });

  it("Backspace on empty fields steps back a node", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const t = new PenTool();
    click(t, h, { x: 0, y: 0 });
    h.type("60", "0");
    h.type("40", "90");
    h.emptyBackspace();
    h.type("", "");

    expect(only(doc).nodes).toHaveLength(2);
  });
});

describe("joining to what is already there", () => {
  it("constrains a node snapped onto another entity's endpoint", () => {
    // The chain is only parametric if its ends are actually attached. The
    // constraint has to name the node's id-based key, so an off-by-one between
    // the tool's nodes and the entity's copies would attach the wrong one.
    const doc = new CADDocument({ width: 400, height: 300 });
    const h = makeCtx(doc);
    const line = new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 });
    doc.add(line);

    const t = new PenTool();
    t.onPointerDown(
      {
        ...evt({ x: 40, y: 0 }),
        snap: { pos: { x: 40, y: 0 }, kind: "endpoint", entityId: line.id, key: "b" },
      },
      h.ctx,
    );
    t.onPointerUp(evt({ x: 40, y: 0 }), h.ctx);
    click(t, h, { x: 80, y: 30 });
    press(t, h, "Enter");

    const pb = only(doc);
    const coincident = doc.constraints.filter((c) => c.type === "coincident");
    expect(coincident).toHaveLength(1);
    const keys = coincident[0].points.map((p) => `${p.entityId}:${p.key}`);
    expect(keys).toContain(`${line.id}:b`);
    expect(keys).toContain(`${pb.id}:n${pb.nodes[0].id}`);
  });
});
