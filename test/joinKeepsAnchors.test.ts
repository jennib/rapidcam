import { describe, it, expect } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { LineEntity, RectEntity, PolylineEntity } from "../src/model/entities";
import { joinSelected } from "../src/tools/joinCommand";
import { explodeSelected } from "../src/tools/explodeCommand";
import { dimensionMeasure, type Dimension } from "../src/model/dimensions";
import { makeConstraint } from "../src/model/constraints";

/**
 * Joining lines into a polyline used to destroy every dimension on them.
 *
 * The same shape as the explode case, from the other direction, and it matters
 * more than it looks: Explode and Join are offered as the pair you use to get
 * out of — and back into — a rigid rectangle. A round trip that silently throws
 * away every dimension is not an escape hatch.
 *
 * Found by asking, for each command that REPLACES entities rather than editing
 * them, whether a dimension survives it. Boolean and Duplicate already did
 * (boolean keeps its inputs as construction, deliberately); join did not.
 */

const widthDim = (refs: [string, string][], value = 40): Dimension => ({
  id: "d1",
  type: "horizontal",
  points: refs.map(([entityId, key]) => ({ entityId, key })),
  entities: [],
  value,
  driving: false,
  offset: -12,
});

/** Four lines forming a closed 40x20 loop, all selected. */
function fourLines() {
  const doc = new CADDocument({ width: 400, height: 300 });
  const bl = { x: 0, y: 0 },
    br = { x: 40, y: 0 },
    tr = { x: 40, y: 20 },
    tl = { x: 0, y: 20 };
  const bottom = doc.add(new LineEntity(bl, br));
  const right = doc.add(new LineEntity(br, tr));
  const top = doc.add(new LineEntity(tr, tl));
  const left = doc.add(new LineEntity(tl, bl));
  for (const e of [bottom, right, top, left]) e.selected = true;
  return { doc, bottom, right, top, left };
}

const measure = (doc: CADDocument) =>
  doc.dimensions[0] ? dimensionMeasure(doc.dimensions[0], docGeo(doc)) : null;

describe("join carries the anchors onto the polyline", () => {
  it("a dimension across a joined edge survives and still measures it", () => {
    const { doc, bottom } = fourLines();
    doc.dimensions.push(
      widthDim([
        [bottom.id, "a"],
        [bottom.id, "b"],
      ]),
    );
    expect(measure(doc), "control: 40 before the join").toBe(40);

    expect(joinSelected(doc).why).toBeNull();

    expect(doc.entities.filter((e) => e.type === "polyline")).toHaveLength(1);
    expect(doc.dimensions, "the dimension is not destroyed").toHaveLength(1);
    expect(measure(doc), "and it still measures the same edge").toBe(40);
  });

  it("spans two different pieces, which is the case index-matching would break", () => {
    // Anchors on two separate lines have to land on two DIFFERENT vertices of
    // the one polyline. A repoint that mapped by source entity rather than by
    // position would collapse both onto the same vertex and measure zero.
    const { doc, bottom, top } = fourLines();
    doc.dimensions.push(
      widthDim([
        [bottom.id, "a"],
        [top.id, "a"],
      ]),
    );
    const before = measure(doc);
    joinSelected(doc);
    expect(measure(doc)).toBe(before);
    const [p, q] = doc.dimensions[0].points;
    expect(p.entityId).toBe(q.entityId);
    expect(p.key, "two anchors must not collapse onto one vertex").not.toBe(q.key);
  });

  it("carries a constraint too, not only dimensions", () => {
    const { doc, bottom } = fourLines();
    const other = doc.add(new LineEntity({ x: 100, y: 0 }, { x: 140, y: 0 }));
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: bottom.id, key: "a" },
          { entityId: other.id, key: "a" },
        ],
      }),
    );
    const mine = doc.constraints[0].id;
    joinSelected(doc);
    const kept = doc.constraints.find((c) => c.id === mine);
    expect(kept, "the user's own constraint was pruned").toBeTruthy();
    expect(kept?.points?.some((p) => p.entityId === bottom.id)).toBe(false);
  });

  it("survives the whole Explode → Join round trip", () => {
    // The claim the pair is offered on. Before this, the dimension made it
    // through the explode (fixed earlier) and died on the way back.
    const doc = new CADDocument({ width: 400, height: 300 });
    const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
    doc.dimensions.push(
      widthDim([
        [r.id, "bl"],
        [r.id, "br"],
      ]),
    );
    r.selected = true;

    expect(explodeSelected(doc).why).toBeNull();
    expect(measure(doc), "explode keeps it").toBe(40);

    for (const e of doc.entities) e.selected = e.type === "line";
    expect(joinSelected(doc).why).toBeNull();

    expect(doc.entities.filter((e) => e.type === "polyline")).toHaveLength(1);
    expect(measure(doc), "and so does the journey back").toBe(40);
  });

  it("drops a `mid` anchor, which is not a vertex of the chain", () => {
    // Stated rather than silently true: a line's midpoint is not a point on the
    // polyline, so there is no key to carry it to.
    const { doc, bottom } = fourLines();
    const other = doc.add(
      new PolylineEntity(
        [
          { x: 100, y: 0 },
          { x: 140, y: 0 },
        ],
        false,
      ),
    );
    doc.dimensions.push(
      widthDim([
        [bottom.id, "mid"],
        [other.id, "v0"],
      ]),
    );
    joinSelected(doc);
    expect(doc.dimensions).toHaveLength(0);
  });
});
