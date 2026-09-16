/**
 * Symmetric nodes — smooth, with both handles held at equal length (#mirror).
 *
 * The invariant worth holding: a symmetric node re-balances BOTH handles when
 * either moves, whereas a plain smooth node mirrors direction only and keeps the
 * opposite handle's own length. And the flag must survive a save/load round
 * trip, since it is part of the file format now.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { PolyBezierEntity } from "../src/model/entities";
import {
  bezierNode,
  cornerNode,
  reflowSmooth,
  smoothNode,
  symmetricNode,
  type BezierNode,
} from "../src/model/polyBezier";

describe("symmetric nodes", () => {
  it("reflowSmooth mirrors a symmetric node at the moved handle's length", () => {
    const n: BezierNode = bezierNode("n", { x: 0, y: 0 });
    n.smooth = true;
    n.symmetric = true;
    n.outH = { x: 40, y: 0 };
    n.inH = { x: -10, y: 0 }; // stale, the wrong length
    reflowSmooth(n, "out");
    expect(n.inH).toEqual({ x: -40, y: 0 }); // re-balanced to match

    const m: BezierNode = bezierNode("m", { x: 0, y: 0 });
    m.smooth = true;
    m.outH = { x: 40, y: 0 };
    m.inH = { x: -10, y: 0 };
    reflowSmooth(m, "out");
    expect(m.inH).toEqual({ x: -10, y: 0 }); // a plain smooth node keeps its own length
  });

  it("symmetricNode equalises a smooth node's handles", () => {
    const a = bezierNode("a", { x: 0, y: 0 });
    const b = bezierNode("b", { x: 60, y: 40 });
    const c = bezierNode("c", { x: 130, y: 10 });
    a.outH = { x: 20, y: 0 };
    b.inH = { x: 30, y: 40 }; // length 30
    b.outH = { x: 110, y: 40 }; // length 50
    c.inH = { x: 110, y: 10 };
    const nodes = [a, b, c];

    symmetricNode(nodes, false, 1);

    expect(b.symmetric).toBe(true);
    expect(b.smooth).toBe(true);
    expect(b.inH).toEqual({ x: 10, y: 40 }); // mirrored to the longer handle's 50
    expect(b.outH).toEqual({ x: 110, y: 40 });
  });

  it("symmetricNode gives a corner handles along its neighbours' chord", () => {
    const nodes = [
      bezierNode("a", { x: 0, y: 0 }, false),
      bezierNode("b", { x: 60, y: 0 }, false),
      bezierNode("c", { x: 120, y: 40 }, false),
    ];

    symmetricNode(nodes, false, 1);

    expect(nodes[1].symmetric).toBe(true);
    const inLen = Math.hypot(nodes[1].inH.x - nodes[1].pos.x, nodes[1].inH.y - nodes[1].pos.y);
    const outLen = Math.hypot(nodes[1].outH.x - nodes[1].pos.x, nodes[1].outH.y - nodes[1].pos.y);
    expect(inLen).toBeGreaterThan(0);
    expect(inLen).toBeCloseTo(outLen, 9);
  });

  it("smoothNode and cornerNode clear symmetric", () => {
    const nodes = [
      bezierNode("a", { x: 0, y: 0 }),
      bezierNode("b", { x: 60, y: 0 }),
      bezierNode("c", { x: 120, y: 0 }),
    ];
    symmetricNode(nodes, false, 1);
    expect(nodes[1].symmetric).toBe(true);

    smoothNode(nodes, false, 1);
    expect(nodes[1].smooth).toBe(true);
    expect(nodes[1].symmetric).toBe(false);

    symmetricNode(nodes, false, 1);
    cornerNode(nodes, 1);
    expect(nodes[1].smooth).toBe(false);
    expect(nodes[1].symmetric).toBe(false);
  });

  it("survives a snapshot/restore round trip", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const n0 = bezierNode("0", { x: 0, y: 0 });
    const n1 = bezierNode("1", { x: 60, y: 40 });
    n0.outH = { x: 20, y: 0 };
    n1.inH = { x: 40, y: 40 };
    n1.symmetric = true;
    doc.add(new PolyBezierEntity([n0, n1], false));

    const snap = doc.snapshot();
    const pbSnap = snap.entities.find((e) => e.type === "polybezier") as {
      nodes: { symmetric?: boolean }[];
    };
    expect(pbSnap.nodes[1].symmetric).toBe(true);

    const doc2 = new CADDocument({ width: 300, height: 300 });
    doc2.restore(snap);
    const pb2 = doc2.entities.find((e) => e instanceof PolyBezierEntity) as PolyBezierEntity;
    expect(pb2.nodes[1].symmetric).toBe(true);
  });
});
