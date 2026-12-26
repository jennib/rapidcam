import { describe, it, expect } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { ArcEntity, BezierEntity, CircleEntity, type Entity, LineEntity, PolyBezierEntity, PolylineEntity } from "../src/model/entities";
import { bezierNode, nodeKey } from "../src/model/polyBezier";
import { TrimTool } from "../src/tools/trimTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { SnapEngine } from "../src/input/snapping";
import { dimensionMeasure, type Dimension } from "../src/model/dimensions";
import { makeConstraint } from "../src/model/constraints";
import { solve } from "../src/solver/solver";
import type { Vec2 } from "../src/core/vec2";

/**
 * Trimming a line in two used to leave its dimensions measuring the wrong thing.
 *
 * The split path keeps `a → P1` as the original entity and adds `P2 → b` as a
 * new one, so every anchor on the far endpoint has to move across. It did that
 * for constraints and not for dimensions — and the consequence is worse than
 * the pruning cases elsewhere, because nothing goes dangling: `b` still
 * resolves, on the stub the original line has become. A 40mm width across a
 * line split at 15 quietly reads 15.
 *
 * Found by asking what a perturbation COSTS rather than what it produces. The
 * five existing trim test files all check the geometry that comes out, and
 * every one of them passes while the dimension silently re-measures.
 */

const makeCtx = (doc: CADDocument): ToolContext =>
  ({
    doc,
    view: { scale: 1 } as ToolContext["view"],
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
  }) as ToolContext;

function click(ctx: ToolContext, pos: Vec2): void {
  const e: ToolPointerEvent = {
    world: pos,
    worldRaw: pos,
    screen: pos,
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  } as ToolPointerEvent;
  // TrimTool acts on the press; it has no pointer-up handler.
  new TrimTool().onPointerDown?.(e, ctx);
}

/** A 40mm line with cutters at x=15 and x=25, so clicking the middle splits it. */
function splittableLine() {
  const doc = new CADDocument({ width: 200, height: 200 });
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
  doc.add(new LineEntity({ x: 15, y: -5 }, { x: 15, y: 5 }));
  doc.add(new LineEntity({ x: 25, y: -5 }, { x: 25, y: 5 }));
  return { doc, line };
}

const widthDim = (entityId: string, driving = false): Dimension => ({
  id: "d1",
  type: "horizontal",
  points: [
    { entityId, key: "a" },
    { entityId, key: "b" },
  ],
  entities: [],
  value: 40,
  driving,
  offset: -12,
});

const measure = (doc: CADDocument) =>
  doc.dimensions[0] ? dimensionMeasure(doc.dimensions[0], docGeo(doc)) : null;

describe("a trim that splits a line", () => {
  it("keeps the far-end dimension measuring the far end", () => {
    const { doc, line } = splittableLine();
    doc.dimensions.push(widthDim(line.id));
    expect(measure(doc), "control: 40 before the trim").toBe(40);

    click(makeCtx(doc), { x: 20, y: 0 });

    expect(doc.entities.filter((e) => e.type === "line")).toHaveLength(4); // 2 pieces + 2 cutters
    expect(doc.dimensions).toHaveLength(1);
    // The value that made this a defect rather than a tidiness point: 15 is
    // where the original line now ends, and it is a perfectly resolvable answer.
    expect(measure(doc), "the dimension re-measured the stub").not.toBe(15);
    expect(measure(doc)).toBe(40);
  });

  const P = (x: number, y: number): Vec2 => ({ x, y });
  const pen = () => {
    const [a, b] = [bezierNode("a", P(0, 0), false), bezierNode("b", P(40, 0), false)];
    a.outH = P(10, 10);
    b.inH = P(30, 10);
    return new PolyBezierEntity([a, b], false);
  };
  it.each<[string, () => Entity, string, string, Vec2]>([
    ["an arc", () => new ArcEntity(P(20, 0), 20, 0, Math.PI), "end", "start", P(20, 20)],
    ["a Bezier curve", () => new BezierEntity(P(0, 0), P(10, 10), P(30, 10), P(40, 0)), "p0", "p3", P(20, 7.5)],
    ["a Pen curve", pen, nodeKey("a"), nodeKey("b"), P(20, 7.5)],
  ])("and so does one across %s", (_, make, from, to, at) => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const shape = doc.add(make());
    doc.add(new LineEntity(P(15, -5), P(15, 30)));
    doc.add(new LineEntity(P(25, -5), P(25, 30)));
    const points = [from, to].map((key) => ({ entityId: shape.id, key }));
    doc.dimensions.push({ ...widthDim(shape.id), points });
    expect(measure(doc), "control: 40 before the trim").toBeCloseTo(40, 6);
    click(makeCtx(doc), at);
    expect(doc.entities.filter((e) => e.type === shape.type), "control: split in two").toHaveLength(2);
    expect(measure(doc)).toBeCloseTo(40, 6);
  });

  it("a DRIVING dimension does not haul the geometry to a value nobody asked for", () => {
    // The sharp end of it. A driving 40 that silently starts measuring the
    // 15mm stub does not just display wrongly — the solver then pulls that stub
    // out to 40mm to satisfy it.
    const { doc, line } = splittableLine();
    doc.dimensions.push(widthDim(line.id, true));
    click(makeCtx(doc), { x: 20, y: 0 });
    solve(doc);

    const stub = doc.entities.find((e) => e.id === line.id) as LineEntity;
    expect(stub.b.x, "the trimmed end was dragged out to satisfy a misread dimension").toBeCloseTo(
      15,
      3,
    );
  });

  it("still remaps the constraint, which it always did", () => {
    // The half that was already right. Kept as a control: a "fix" that moved
    // dimensions by breaking constraints would satisfy the tests above.
    const { doc, line } = splittableLine();
    const other = doc.add(new LineEntity({ x: 0, y: 50 }, { x: 0, y: 60 }));
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: line.id, key: "b" },
          { entityId: other.id, key: "a" },
        ],
      }),
    );
    const id = doc.constraints[0].id;

    click(makeCtx(doc), { x: 20, y: 0 });

    const kept = doc.constraints.find((c) => c.id === id);
    expect(kept, "the constraint was lost").toBeTruthy();
    const bRef = kept?.points?.find((p) => p.key === "b");
    expect(bRef?.entityId, "it must follow the new piece, not stay on the stub").not.toBe(line.id);
  });

  it("a trimmed circle keeps the radius dimension the arc still answers", () => {
    // Predicted by the pattern rather than stumbled on: trim was the last of
    // the three operations that REPLACE geometry, and the comment here used to
    // read "also prunes constraints/dimensions that referenced the circle" —
    // describing the loss without justifying it. An arc cut from a circle has
    // that circle's centre and radius, so the dimension still measures it.
    const doc = new CADDocument({ width: 200, height: 200 });
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 10));
    doc.add(new LineEntity({ x: 0, y: -20 }, { x: 0, y: 20 }));
    doc.dimensions.push({
      id: "d1",
      type: "radius",
      points: [],
      entities: [c.id],
      value: 10,
      driving: false,
      offset: 0,
    } as Dimension);
    expect(measure(doc), "control: 10 before the trim").toBe(10);

    click(makeCtx(doc), { x: 10, y: 0 });

    expect(
      doc.entities.some((e) => e.type === "arc"),
      "the circle became an arc",
    ).toBe(true);
    expect(doc.dimensions).toHaveLength(1);
    expect(measure(doc)).toBe(10);
  });

  it("a trimmed polyline keeps a dimension on a vertex that survived", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const pl = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
          { x: 40, y: 30 },
        ],
        false,
      ),
    );
    doc.add(new LineEntity({ x: 20, y: -5 }, { x: 20, y: 5 }));
    const other = doc.add(new LineEntity({ x: 0, y: 60 }, { x: 10, y: 60 }));
    doc.dimensions.push({
      id: "d1",
      type: "vertical",
      points: [
        // v2 is the far corner, on the piece that SURVIVES the trim. Its
        // vertex ids are minted fresh when the piece is rebuilt, so a key
        // lookup cannot find it — only its position can, which is why the
        // repoint matches on position.
        { entityId: pl.id, key: "v2" },
        { entityId: other.id, key: "a" },
      ],
      entities: [],
      value: 30,
      driving: false,
      offset: -12,
    } as Dimension);
    const before = measure(doc);
    expect(before, "control: it measures something before the trim").toBeGreaterThan(0);

    click(makeCtx(doc), { x: 10, y: 0 }); // removes the stub before the crossing

    expect(doc.dimensions).toHaveLength(1);
    expect(measure(doc), "the surviving corner is still there to measure to").toBe(before);
  });

  it("does NOT hand a whole-entity reference to one arbitrary half of a split", () => {
    // The other side of the rule, and it survived a mutation until this existed.
    // A point reference has a position to follow, so it can always find its
    // piece. A reference that names the ENTITY — a `fixed` constraint, a radius
    // dimension — has no such handle: when a shape becomes two, there is no one
    // successor to mean. Pruning is the honest answer; silently attaching to
    // whichever piece happens to be first is a constraint the user never wrote.
    const doc = new CADDocument({ width: 200, height: 200 });
    const pl = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
        ],
        false,
      ),
    );
    doc.add(new LineEntity({ x: 15, y: -5 }, { x: 15, y: 5 }));
    doc.add(new LineEntity({ x: 25, y: -5 }, { x: 25, y: 5 }));
    doc.addConstraint(makeConstraint("fixed", { entities: [pl.id] }));
    const id = doc.constraints[0].id;

    click(makeCtx(doc), { x: 20, y: 0 }); // removes the middle, leaving two pieces

    const survivors = doc.entities.filter((e) => e.type === "line" || e.type === "polyline");
    expect(survivors.length, "control: the trim really did split it").toBeGreaterThanOrEqual(4);
    expect(
      doc.constraints.find((c) => c.id === id),
      "a fixed constraint was silently re-pointed at one half",
    ).toBeUndefined();
  });
});
