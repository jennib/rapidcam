import { describe, it, expect } from "vitest";
import { CADDocument, docGeo } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { explodeSelected } from "../src/tools/explodeCommand";
import { dimensionMeasure, type Dimension } from "../src/model/dimensions";
import { makeConstraint } from "../src/model/constraints";

/**
 * Exploding a rectangle used to destroy every dimension on it.
 *
 * `doc.remove` prunes references to an id that is no longer present, which is
 * right — that is what stops a deleted shape leaving dangling anchors. But
 * explode does not delete the rectangle, it REPLACES it, and all four corners
 * are still there as endpoints of the new lines. The file's own docblock
 * claimed "nothing is lost versus the four-line rectangle of before"; on a
 * plain 40x20 rectangle, six dimensions and a coincident constraint were.
 *
 * Found by asking what a perturbation costs, rather than what it does: the
 * command's own tests all check the geometry it produces, and every one of them
 * passes just as well while the dimensions quietly vanish.
 */

const widthDim = (entityId: string, a: string, b: string): Dimension => ({
  id: `d-${a}-${b}`,
  type: "horizontal",
  points: [
    { entityId, key: a },
    { entityId, key: b },
  ],
  entities: [],
  value: 40,
  driving: true,
  offset: -12,
});

function rectDoc() {
  const doc = new CADDocument({ width: 400, height: 300 });
  const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 }));
  return { doc, r };
}

const measure = (doc: CADDocument, id: string): number | null => {
  const d = doc.dimensions.find((x) => x.id === id);
  return d ? dimensionMeasure(d, docGeo(doc)) : null;
};

describe("explode carries the anchors onto the new edges", () => {
  it("a width dimension survives and still measures the same width", () => {
    const { doc, r } = rectDoc();
    doc.dimensions.push(widthDim(r.id, "bl", "br"));
    expect(measure(doc, "d-bl-br"), "control: it measures 40 before the explode").toBe(40);

    r.selected = true;
    expect(explodeSelected(doc).why).toBeNull();

    expect(doc.entities.filter((e) => e.type === "line")).toHaveLength(4);
    expect(doc.dimensions, "the dimension is not destroyed").toHaveLength(1);
    // Surviving is not enough — it has to still measure the same edge.
    expect(measure(doc, "d-bl-br")).toBe(40);
  });

  it("carries every corner and every edge midpoint", () => {
    const { doc, r } = rectDoc();
    for (const [a, b] of [
      ["bl", "br"],
      ["tl", "tr"],
      ["mid_b", "mid_t"],
      ["mid_l", "mid_r"],
    ] as const) {
      doc.dimensions.push(widthDim(r.id, a, b));
    }
    r.selected = true;
    explodeSelected(doc);

    expect(doc.dimensions).toHaveLength(4);
    const geo = docGeo(doc);
    for (const d of doc.dimensions) {
      expect(dimensionMeasure(d, geo), `${d.id} no longer resolves`).not.toBeNull();
    }
  });

  it("carries a point constraint too, not only dimensions", () => {
    const { doc, r } = rectDoc();
    const other = doc.add(new RectEntity({ x: 100, y: 0 }, { x: 140, y: 20 }));
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: r.id, key: "bl" },
          { entityId: other.id, key: "bl" },
        ],
      }),
    );
    const mine = doc.constraints[0].id;
    r.selected = true;
    explodeSelected(doc);

    const kept = doc.constraints.find((c) => c.id === mine);
    expect(kept, "the user's own constraint was pruned").toBeTruthy();
    expect(
      kept?.points?.some((p) => p.entityId === r.id),
      "still points at the dead rect",
    ).toBe(false);
  });

  it("drops `center`, which no single edge has", () => {
    // Stated rather than silently true: the four lines have endpoints and
    // midpoints between them, and none of them is the middle of the rectangle.
    const { doc, r } = rectDoc();
    doc.dimensions.push(widthDim(r.id, "center", "bl"));
    r.selected = true;
    explodeSelected(doc);
    expect(doc.dimensions).toHaveLength(0);
  });

  it("drops them for a rounded rectangle, whose corners are cut off", () => {
    // The shaped branch explodes to lines AND arcs, and `bl` is no longer a
    // point on the shape at all, so there is nothing to carry the anchor to.
    const { doc, r } = rectDoc();
    r.cornerRadii = [4, 4, 4, 4];
    doc.dimensions.push(widthDim(r.id, "bl", "br"));
    r.selected = true;
    explodeSelected(doc);
    expect(doc.dimensions).toHaveLength(0);
  });
});
