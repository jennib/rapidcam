/**
 * Trimming a curve leaves a CURVE (#261).
 *
 * It used to leave a polyline: the chain was flattened, cut, and the pieces
 * came back as chords. Honest — the status bar said so — but avoidable, because
 * cutting a chain of cubics yields chains of cubics. The single bezier has
 * always known that; this teaches the chain.
 *
 * What the tests measure is the SHAPE of what survives, not the node count: a
 * trim that keeps the right number of nodes in the wrong places would pass a
 * structural check and draw a different curve. Every "the rest is unchanged"
 * assertion compares against the original curve's own outline, point to
 * segment, because two samplings of one curve put their vertices in different
 * places where it runs straight.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolyBezierEntity } from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { distToSegment } from "../src/core/geom";
import { SnapEngine } from "../src/input/snapping";
import { TrimTool } from "../src/tools/trimTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import type { Vec2 } from "../src/core/vec2";

/** A wide arch: three knots, handles out, so it spans x 0..180 well above y=0. */
function arch(closed = false): PolyBezierEntity {
  const a = bezierNode("a", { x: 0, y: 0 });
  const b = bezierNode("b", { x: 90, y: 90 });
  const c = bezierNode("c", { x: 180, y: 0 });
  a.outH = { x: 25, y: 70 };
  b.inH = { x: 60, y: 95 };
  b.outH = { x: 120, y: 95 };
  c.inH = { x: 155, y: 70 };
  a.inH = { x: -25, y: 70 };
  c.outH = { x: 205, y: 70 };
  return new PolyBezierEntity([a, b, c], closed);
}

function ctxFor(doc: CADDocument): ToolContext {
  return {
    doc,
    view: { scale: 1, toWorldLen: (px: number) => px } as unknown as ToolContext["view"],
    requestRender() {},
    solve() {},
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 0,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap: new SnapEngine(),
  } as unknown as ToolContext;
}

const evt = (p: Vec2): ToolPointerEvent => ({
  world: p,
  worldRaw: p,
  screen: p,
  snap: null,
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
});

/** Click the trim tool at `p`; returns the curves left in the document. */
function trimAt(doc: CADDocument, p: Vec2): PolyBezierEntity[] {
  const tool = new TrimTool();
  const ctx = ctxFor(doc);
  tool.onPointerMove(evt(p), ctx);
  tool.onPointerDown(evt(p), ctx);
  return doc.entities.filter((e): e is PolyBezierEntity => e instanceof PolyBezierEntity);
}

/** Farthest any point of `pts` sits from the polyline `ref`. */
function offCurve(pts: Vec2[], ref: Vec2[]): number {
  let worst = 0;
  for (const p of pts) {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i + 1 < ref.length; i++) best = Math.min(best, distToSegment(p, ref[i], ref[i + 1]));
    worst = Math.max(worst, best);
  }
  return worst;
}

describe("what survives is still a curve", () => {
  it("keeps a chain when trimmed from one end", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(arch()) as PolyBezierEntity;
    const original = pb.outlinePoints(0.01);
    // One vertical cutter near the left, and a click on the stub outside it.
    doc.add(new LineEntity({ x: 30, y: -20 }, { x: 30, y: 200 }));

    const left = pb.outlinePoints(0.05).find((q) => q.x < 20);
    expect(left, "no point left of the cutter to click").toBeTruthy();
    const curves = trimAt(doc, left!);

    expect(curves, "the trim left no curve at all").toHaveLength(1);
    expect(curves[0].type).toBe("polybezier");
    // What remains lies ON the original curve: the same shape, shorter.
    expect(offCurve(curves[0].outlinePoints(0.01), original)).toBeLessThan(0.05);
    // And it really is shorter.
    expect(curves[0].outlinePoints(0.05).length).toBeLessThan(pbLen(original));
  });

  it("splits into TWO chains when the cut is in the middle", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(arch()) as PolyBezierEntity;
    const original = pb.outlinePoints(0.01);
    // Two cutters, and a click on the arch between them.
    doc.add(new LineEntity({ x: 40, y: -20 }, { x: 40, y: 200 }));
    doc.add(new LineEntity({ x: 140, y: -20 }, { x: 140, y: 200 }));

    const apex = pb.outlinePoints(0.05).reduce((hi, q) => (q.y > hi.y ? q : hi));
    const curves = trimAt(doc, apex);

    expect(curves, "a middle cut should leave two pieces").toHaveLength(2);
    for (const c of curves) {
      expect(c.type).toBe("polybezier");
      expect(offCurve(c.outlinePoints(0.01), original)).toBeLessThan(0.05);
      // Neither piece strays into the removed span.
      for (const q of c.outlinePoints(0.05)) {
        expect(q.x < 41 || q.x > 139, `a piece kept ${q.x.toFixed(1)}, inside the cut`).toBe(true);
      }
    }
  });

  it("opens a closed ring rather than flattening it", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(arch(true)) as PolyBezierEntity;
    const original = pb.outlinePoints(0.01);
    doc.add(new LineEntity({ x: 40, y: -60 }, { x: 40, y: 200 }));
    doc.add(new LineEntity({ x: 140, y: -60 }, { x: 140, y: 200 }));

    const apex = pb.outlinePoints(0.05).reduce((hi, q) => (q.y > hi.y ? q : hi));
    const curves = trimAt(doc, apex);

    expect(curves).toHaveLength(1);
    expect(curves[0].closed, "the ring stayed closed").toBe(false);
    expect(offCurve(curves[0].outlinePoints(0.01), original)).toBeLessThan(0.05);
  });

  it("says nothing about faceting, because nothing was faceted", () => {
    // The notice exists for a real fidelity loss. A chain no longer has one, so
    // firing it here would be the kind of message people learn to ignore.
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(arch()) as PolyBezierEntity;
    doc.add(new LineEntity({ x: 30, y: -20 }, { x: 30, y: 200 }));
    const said: string[] = [];
    const ctx = { ...ctxFor(doc), notify: (m: string) => said.push(m) } as ToolContext;

    const left = pb.outlinePoints(0.05).find((q) => q.x < 20)!;
    const tool = new TrimTool();
    tool.onPointerMove(evt(left), ctx);
    tool.onPointerDown(evt(left), ctx);

    expect(said.filter((m) => /polyline/i.test(m))).toEqual([]);
    // And it stayed a curve. Without this the test passes in the very world it
    // exists to rule out: flattened to a polyline AND silent about it, which is
    // worse than either alone.
    expect(
      doc.entities.some((e) => e instanceof PolyBezierEntity),
      "the curve was flattened, and nothing said so",
    ).toBe(true);
  });
});

describe("the hover says what the click will do", () => {
  it("previews the span that would go, not the whole curve", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    const pb = doc.add(arch()) as PolyBezierEntity;
    doc.add(new LineEntity({ x: 40, y: -20 }, { x: 40, y: 200 }));
    doc.add(new LineEntity({ x: 140, y: -20 }, { x: 140, y: 200 }));

    const apex = pb.outlinePoints(0.05).reduce((hi, q) => (q.y > hi.y ? q : hi));
    const tool = new TrimTool();
    tool.onPointerMove(evt(apex), ctxFor(doc));
    const previews = tool.getOverlay().previews;

    expect(previews).toHaveLength(1);
    const shown = previews[0] as { kind: string; points: Vec2[] };
    expect(shown.kind).toBe("polyline");
    // Every previewed point is inside the span between the two cutters.
    for (const q of shown.points) {
      expect(q.x).toBeGreaterThan(39);
      expect(q.x).toBeLessThan(141);
    }
  });
});

/** Point count of a flattening, as a cheap stand-in for "how much curve". */
function pbLen(pts: Vec2[]): number {
  return pts.length;
}
