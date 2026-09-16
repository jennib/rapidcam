/**
 * The curve-node commands, driven through the real command table (#258).
 *
 * Through `EDIT_COMMANDS` rather than by calling the functions in
 * nodeCommands.ts directly, because the half that goes wrong is the wiring:
 * whether a row is VISIBLE at the right moment, what it does with a selection
 * it was not expecting, and whether it refuses out loud. A test of the function
 * proves the function.
 *
 * The two that only make sense on a hand-drawn curve — Make Corner and Make
 * Smooth — must hide themselves on a FITTED one, whose joints are smooth
 * because that is what fitting means. That is the "control that ticks and does
 * nothing" bug the whole-shape version of this once had, and the reason it is
 * pinned rather than assumed.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolyBezierEntity } from "../src/model/entities";
import { bezierNode, nodeKey } from "../src/model/polyBezier";
import { Clipboard } from "../src/shell/clipboard";
import { type CommandContext, EDIT_COMMANDS } from "../src/shell/commands";
import type { Vec2 } from "../src/core/vec2";

function curve(fit = false): PolyBezierEntity {
  const a = bezierNode("a", { x: 0, y: 0 });
  const b = bezierNode("b", { x: 60, y: 40 });
  const c = bezierNode("c", { x: 130, y: 10 });
  a.outH = { x: 20, y: 45 };
  b.inH = { x: 35, y: 50 };
  b.outH = { x: 85, y: 30 };
  c.inH = { x: 110, y: -20 };
  return new PolyBezierEntity([a, b, c], false, undefined, fit);
}

interface Harness {
  doc: CADDocument;
  ctx: CommandContext;
  flashed: string[];
  visible(id: string): boolean;
  run(id: string): void;
}

function harness(pointerWorld?: Vec2): Harness {
  const doc = new CADDocument({ width: 300, height: 300 });
  const flashed: string[] = [];
  const snapshots: ReturnType<CADDocument["snapshot"]>[] = [];
  const ctx: CommandContext = {
    doc,
    clipboard: new Clipboard(doc, { pushHistory: () => {}, solve: () => {} }),
    pointerWorld,
    pushHistory: () => snapshots.push(doc.snapshot()),
    undo: () => {
      const s = snapshots.pop();
      if (s) doc.restore(s);
    },
    solve: () => {},
    lastSolveConverged: () => true,
    flash: (m: string) => flashed.push(m),
    staleCount: () => 0,
    regenerateStalePatterns: () => {},
  } as unknown as CommandContext;

  const find = (id: string) => {
    const c = EDIT_COMMANDS.find((x) => x.id === id);
    if (!c) throw new Error(`no command "${id}" — the table is the source of truth`);
    return c;
  };
  return {
    doc,
    ctx,
    flashed,
    visible: (id) => find(id).visible?.(ctx) ?? true,
    run: (id) => find(id).run(ctx),
  };
}

/**
 * A point genuinely ON the curve, 55% of the way along its flattened form.
 *
 * A fixed index into `outlinePoints` is a guess at how many points there will
 * be, and a fitted curve produces a different number from a drawn one — the
 * guess came back `undefined` and the command reported itself unavailable.
 */
function onCurve(e: PolyBezierEntity): Vec2 {
  const pts = e.outlinePoints(0.01);
  const p = pts[Math.floor(pts.length * 0.55)];
  if (!p) throw new Error("the curve flattened to nothing");
  return p;
}

/** Select the curve, and Ctrl+click-select node `i` of it. */
function pickNode(h: Harness, e: PolyBezierEntity, i: number): void {
  e.selected = true;
  h.doc.selectedPoints = [{ entityId: e.id, key: nodeKey(e.nodes[i].id) }];
}

describe("Add Point Here", () => {
  it("is offered only when the pointer is on the one selected curve", () => {
    const e = curve();
    // A point genuinely on the curve, taken from its own outline.
    const on = onCurve(e);

    const near = harness(on);
    near.doc.add(e);
    e.selected = true;
    expect(near.visible("node-insert")).toBe(true);

    const far = harness({ x: 5, y: 250 });
    far.doc.add(curve());
    far.doc.entities[far.doc.entities.length - 1].selected = true;
    expect(far.visible("node-insert"), "offered over empty space").toBe(false);

    const noPointer = harness(undefined);
    noPointer.doc.add(curve());
    noPointer.doc.entities[noPointer.doc.entities.length - 1].selected = true;
    expect(noPointer.visible("node-insert"), "offered from the keyboard, with no position").toBe(
      false,
    );
  });

  it("adds a point without moving the curve", () => {
    const e = curve();
    const on = onCurve(e);
    const h = harness(on);
    h.doc.add(e);
    e.selected = true;
    const before = e.outlinePoints(0.005);

    h.run("node-insert");

    expect(e.nodes).toHaveLength(4);
    const after = e.outlinePoints(0.005);
    for (const p of after) {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i + 1 < before.length; i++) {
        // Point-to-SEGMENT: two samplings of one curve have vertices far apart
        // where it runs straight.
        const a = before[i];
        const b = before[i + 1];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const L2 = vx * vx + vy * vy;
        let t = L2 ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        best = Math.min(best, Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy)));
      }
      expect(best).toBeLessThan(0.02);
    }
  });

  it("leaves the new point selected, so it can be acted on next", () => {
    const e = curve();
    const h = harness(onCurve(e));
    h.doc.add(e);
    e.selected = true;
    h.run("node-insert");
    expect(h.doc.selectedPoints).toHaveLength(1);
    const key = h.doc.selectedPoints[0].key;
    expect(e.nodes.map((n) => nodeKey(n.id))).toContain(key);
  });

  it("works on a fitted curve too — the points are what it is fitted through", () => {
    const e = curve(true);
    const h = harness(onCurve(e));
    h.doc.add(e);
    e.selected = true;
    expect(h.visible("node-insert")).toBe(true);
    h.run("node-insert");
    expect(e.nodes).toHaveLength(4);
  });

  it("finds a fitted curve that has never been drawn", () => {
    // The precondition that matters, and it is fiddly to create: a fitted curve
    // computes its handles on the first READ, so any probe that looks at the
    // curve has already fixed the thing being tested. The position comes from a
    // SEPARATE, identical curve, leaving the one in the document untouched —
    // and with its handles still tucked on their knots, where a nearest-point
    // search against the raw nodes runs against a polygon and misses.
    // A TALL tent, so the fitted curve and the straight polygon through the
    // same three points are far apart: the fit rounds the apex off by more than
    // the pick band, where a gentle curve stays inside it and the test would
    // pass on either reading.
    const tent = (): PolyBezierEntity =>
      new PolyBezierEntity(
        [
          bezierNode("a", { x: 0, y: 0 }),
          bezierNode("b", { x: 50, y: 80 }),
          bezierNode("c", { x: 100, y: 0 }),
        ],
        false,
        undefined,
        true,
      );

    // The probe is the point where the fitted curve is FARTHEST from the
    // straight polygon through the same knots. Not the apex: a fit-point curve
    // passes exactly through (50,80), so curve and polygon touch there — they
    // part company BETWEEN the knots, which a first draft got wrong and the
    // sanity check below caught.
    const probe = tent();
    const knots = probe.knotPoints();
    const segDist = (q: Vec2): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i + 1 < knots.length; i++) {
        const a = knots[i];
        const b = knots[i + 1];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const L2 = vx * vx + vy * vy;
        let s = L2 ? ((q.x - a.x) * vx + (q.y - a.y) * vy) / L2 : 0;
        s = Math.max(0, Math.min(1, s));
        best = Math.min(best, Math.hypot(q.x - (a.x + s * vx), q.y - (a.y + s * vy)));
      }
      return best;
    };
    const far = probe
      .outlinePoints(0.01)
      .reduce((hi, q) => (segDist(q) > segDist(hi) ? q : hi));
    expect(
      segDist(far),
      "curve and polygon never part by more than the pick band, so this proves nothing",
    ).toBeGreaterThan(6);

    const h = harness(far);
    const fresh = tent(); // never read, so its handles are still on their knots
    h.doc.add(fresh);
    fresh.selected = true;
    expect(h.visible("node-insert"), "an unread fitted curve was unreachable").toBe(true);
    h.run("node-insert");
    expect(fresh.nodes).toHaveLength(4);
  });
});

describe("Delete Point", () => {
  it("is offered only with a curve node picked", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    expect(h.visible("node-delete")).toBe(false);
    pickNode(h, e, 1);
    expect(h.visible("node-delete")).toBe(true);
  });

  it("is NOT offered for a point picked on something that is not a curve", () => {
    // A line's endpoint is a perfectly good selected point, and this command
    // has nothing to say about it.
    const h = harness();
    const line = h.doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 })) as LineEntity;
    line.selected = true;
    h.doc.selectedPoints = [{ entityId: line.id, key: "a" }];
    expect(h.visible("node-delete")).toBe(false);
  });

  it("removes the picked node and clears the selection", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    h.run("node-delete");
    expect(e.nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(h.doc.selectedPoints).toEqual([]);
  });

  it("removes SEVERAL picked nodes, and the right ones", () => {
    // Deleting from an array by index, lowest first, shifts every index still
    // to come — the second delete takes a node the user did not pick. Only a
    // multi-node case can catch it, and a single-node one passes either way.
    const h = harness();
    const a = bezierNode("a", { x: 0, y: 0 });
    const b = bezierNode("b", { x: 30, y: 30 });
    const c = bezierNode("c", { x: 70, y: 10 });
    const d = bezierNode("d", { x: 110, y: 40 });
    const e = new PolyBezierEntity([a, b, c, d], false);
    h.doc.add(e);
    e.selected = true;
    h.doc.selectedPoints = [
      { entityId: e.id, key: nodeKey("b") },
      { entityId: e.id, key: nodeKey("c") },
    ];
    h.run("node-delete");
    expect(e.nodes.map((n) => n.id)).toEqual(["a", "d"]);
  });

  it("refuses out loud, and puts the curve back, when it would leave nothing", () => {
    // Two nodes is the floor. The refusal must UNDO, not half-apply.
    const h = harness();
    const e = new PolyBezierEntity(
      [bezierNode("a", { x: 0, y: 0 }), bezierNode("b", { x: 40, y: 0 })],
      false,
    );
    h.doc.add(e);
    pickNode(h, e, 0);
    h.run("node-delete");
    expect(e.nodes).toHaveLength(2);
    expect(h.flashed.join(" ")).toMatch(/at least two points/i);
  });
});

describe("Make Corner and Make Smooth", () => {
  it("offers Corner on a smooth node and Smooth on a corner", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    expect(h.visible("node-corner")).toBe(true);
    expect(h.visible("node-smooth")).toBe(false);

    h.run("node-corner");
    expect(e.nodes[1].smooth).toBe(false);
    expect(h.visible("node-corner")).toBe(false);
    expect(h.visible("node-smooth")).toBe(true);
  });

  it("makes the joint genuinely sharp, not just flagged", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    h.run("node-corner");
    // Handles retracted onto the knot — a node that kept them would still draw
    // a rounded joint whatever the flag said.
    expect(e.nodes[1].inH).toEqual(e.nodes[1].pos);
    expect(e.nodes[1].outH).toEqual(e.nodes[1].pos);
  });

  it("rounds it again, pulling handles out of a corner that has none", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    h.run("node-corner");
    h.run("node-smooth");
    expect(e.nodes[1].smooth).toBe(true);
    expect(
      Math.hypot(e.nodes[1].outH.x - e.nodes[1].pos.x, e.nodes[1].outH.y - e.nodes[1].pos.y),
      "the joint was flagged smooth with its handles still on the knot",
    ).toBeGreaterThan(1);
  });

  it("offers NEITHER on a fitted curve", () => {
    // Its joints are smooth because that is what fitting means. A row that
    // appeared here would change nothing and be overwritten on the next read.
    const h = harness();
    const e = curve(true);
    h.doc.add(e);
    pickNode(h, e, 1);
    expect(h.visible("node-corner")).toBe(false);
    expect(h.visible("node-smooth")).toBe(false);
  });
});

describe("Make Symmetric", () => {
  it("offers on a smooth node and hides once it is symmetric", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    expect(h.visible("node-symmetric")).toBe(true);

    h.run("node-symmetric");
    expect(e.nodes[1].symmetric).toBe(true);
    expect(h.visible("node-symmetric")).toBe(false);
  });

  it("equalises the handles, not just the flag", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    pickNode(h, e, 1);
    e.nodes[1].inH = { x: 30, y: 40 }; // length 30
    e.nodes[1].outH = { x: 110, y: 40 }; // length 50
    h.run("node-symmetric");
    const inLen = Math.hypot(
      e.nodes[1].inH.x - e.nodes[1].pos.x,
      e.nodes[1].inH.y - e.nodes[1].pos.y,
    );
    const outLen = Math.hypot(
      e.nodes[1].outH.x - e.nodes[1].pos.x,
      e.nodes[1].outH.y - e.nodes[1].pos.y,
    );
    expect(inLen).toBeCloseTo(outLen, 9);
  });

  it("offers NEITHER on a fitted curve", () => {
    const h = harness();
    const e = curve(true);
    h.doc.add(e);
    pickNode(h, e, 1);
    expect(h.visible("node-symmetric")).toBe(false);
  });
});

describe("the UI is told the curve changed", () => {
  /**
   * A node edit changes one entity's insides and leaves both the entity list
   * and the selection alone — so unlike Explode or Join, nothing downstream
   * notices on its own. The Properties panel went on reading "Segments 2"
   * beside a curve that had just grown a third, which the model was quite
   * happy about and only a screenshot revealed.
   */
  const changesEmitted = (run: (h: Harness, e: PolyBezierEntity) => void): number => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    let n = 0;
    h.doc.onChange(() => n++);
    run(h, e);
    return n;
  };

  it("emits after Delete Point", () => {
    expect(
      changesEmitted((h, e) => {
        pickNode(h, e, 1);
        h.run("node-delete");
      }),
    ).toBeGreaterThan(0);
  });

  it("emits after Make Corner", () => {
    expect(
      changesEmitted((h, e) => {
        pickNode(h, e, 1);
        h.run("node-corner");
      }),
    ).toBeGreaterThan(0);
  });

  it("emits after a refusal too, so nothing is left showing a half-applied state", () => {
    const h = harness();
    const e = curve();
    h.doc.add(e);
    h.doc.selectedPoints = [];
    let n = 0;
    h.doc.onChange(() => n++);
    h.run("node-delete"); // refuses: nothing picked
    expect(h.flashed.length).toBeGreaterThan(0);
    expect(n).toBeGreaterThan(0);
  });
});
