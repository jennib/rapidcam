// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  LineEntity,
  PolylineEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { evaluateAll, makeVariable } from "../src/model/variables";
import { solve } from "../src/solver/solver";
import { referenceOnlyReason } from "../src/tools/dimensionTool";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * Which property fields are parametric, and which values they accept.
 *
 * Two faults are covered, both found by auditing every row of every entity type
 * rather than by the report that started it:
 *
 *  - **Text Size and Angle took no formula at all.** They were hand-rolled
 *    parseFloat inputs, so a label could not be sized from a variable while an
 *    image — the other rigid body, with the same kind of scalar — could.
 *  - **Coordinates rejected 0 and negatives.** Positions share a helper with
 *    sizes, and the `> 0` rule that is right for a width or radius silently
 *    reverted `Ax = -10`. That one is a plain input bug, not a missing feature.
 *
 * Assertions go to the MODEL (does the entity change, is the binding legal to
 * the solver) rather than to the presence of a badge, since a badge that commits
 * nothing looks identical.
 */

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    () => {},
    () => {},
    () => {},
    () => true,
  );
  doc.emitChange();
  return host;
}

/** The input of the property row labelled `label`. */
function field(host: HTMLElement, label: string): HTMLInputElement {
  for (const row of host.querySelectorAll(".props-row")) {
    if (row.querySelector("span")?.textContent === label) {
      const inp = row.querySelector("input");
      if (inp) return inp as HTMLInputElement;
    }
  }
  throw new Error(`no property row labelled "${label}"`);
}

/** Type `value` into the row labelled `label` and commit it. */
function commit(host: HTMLElement, label: string, value: string): void {
  const inp = field(host, label);
  inp.value = value;
  inp.dispatchEvent(new Event("change"));
}

/** Does this row offer variable-name suggestions? */
const hasAutocomplete = (host: HTMLElement, label: string): boolean =>
  field(host, label).hasAttribute("list");

let doc: CADDocument;

beforeEach(() => {
  document.body.innerHTML = "";
  doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.addVariable(makeVariable("plateW", "80", "mm"));
});

describe("geometry with an existing driver", () => {
  test("Fix prevents position, size and formula edits through Properties", () => {
    const c = doc.add(new CircleEntity({ x: 20, y: 20 }, 10));
    c.selected = true;
    doc.addConstraint(makeConstraint("fixed", { entities: [c.id] }));
    const host = mount(doc);
    for (const name of ["Cx", "Cy", "Diameter"]) {
      expect(field(host, name).disabled).toBe(true);
      commit(host, name, "30");
    }
    commit(host, "Diameter", "plateW");
    expect(doc.bindings).toHaveLength(0);
    expect(c.radius).toBe(10);
    expect(c.center).toEqual({ x: 20, y: 20 });
  });

  test.each(["radius", "diameter"] as const)("edits the circle's %s dimension in place", (type) => {
    const c = doc.add(new CircleEntity({ x: 20, y: 20 }, 10));
    c.selected = true;
    const d = makeDimension(type, {
      entities: [c.id],
      value: type === "radius" ? 10 : 20,
      offset: 5,
    });
    doc.addDimension(d);
    const host = mount(doc);
    const label = type === "radius" ? "Radius" : "Diameter";
    commit(host, label, "plateW/2");
    expect(d.expr).toBe("plateW/2");
    expect(doc.bindings).toHaveLength(0);
    evaluateAll(doc.variables, doc.dimensions, doc.displayUnit);
    expect(solve(doc).converged).toBe(true);
    expect(c.radius).toBeCloseTo(type === "radius" ? 40 : 20, 3);
    commit(host, label, "12");
    expect(d.expr).toBeUndefined();
    expect(d.value).toBe(12);
    expect(doc.dimensions).toEqual([d]);
  });

  test("arc radius edits update the dimension even with a reference diameter", () => {
    const arc = doc.add(new ArcEntity({ x: 20, y: 20 }, 10, 0, Math.PI));
    arc.selected = true;
    doc.addDimension(
      makeDimension("diameter", { entities: [arc.id], value: 20, offset: 4, driving: false }),
    );
    const radius = makeDimension("radius", { entities: [arc.id], value: 10, offset: 5 });
    doc.addDimension(radius);
    commit(mount(doc), "Radius", "15");
    expect(radius.value).toBe(15);
    expect(solve(doc).converged).toBe(true);
    expect(arc.radius).toBeCloseTo(15, 3);
  });

  test("a formula-bound circle can only receive a reference radius or diameter", () => {
    const c = doc.add(new CircleEntity({ x: 20, y: 20 }, 10));
    c.selected = true;
    commit(mount(doc), "Diameter", "plateW/4");
    for (const type of ["radius", "diameter"] as const) {
      const dim = makeDimension(type, { entities: [c.id], value: 30, offset: 5 });
      expect(referenceOnlyReason(dim, doc)).toBeTruthy();
    }
  });

  test("a width formula reuses a horizontal dimension across the bottom corners", () => {
    const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 20 }));
    rect.selected = true;
    const width = makeDimension("horizontal", {
      points: ["br", "bl"].map((key) => ({ entityId: rect.id, key })),
      value: 50,
      offset: 4,
    });
    doc.addDimension(width);
    commit(mount(doc), "Width", "plateW");
    expect(doc.dimensions).toEqual([width]);
    expect(width.expr).toBe("plateW");
    evaluateAll(doc.variables, doc.dimensions, doc.displayUnit);
    expect(solve(doc).converged).toBe(true);
    expect(rect.width).toBeCloseTo(80, 3);
  });

  test("a height formula only blocks other full-height dimensions on the same rectangle", () => {
    const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 20 }));
    rect.selected = true;
    commit(mount(doc), "Height", "plateW/4");
    const measure = (type: "horizontal" | "vertical", a: string, b: string) =>
      referenceOnlyReason(
        makeDimension(type, {
          points: [a, b].map((key) => ({ entityId: rect.id, key })),
          value: 20,
          offset: 5,
        }),
        doc,
      );
    expect(measure("vertical", "bl", "tl")).toBeTruthy();
    expect(measure("vertical", "mid_t@0.25", "mid_b@0.25")).toBeTruthy();
    expect(measure("vertical", "bl", "mid_l")).toBeNull();
    expect(measure("horizontal", "bl", "br")).toBeNull();
  });

  test.each(["line-distance", "point-line-distance"] as const)(
    "width edits preserve %s witnesses",
    (type) => {
      const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 20 }));
      rect.selected = true;
      const entities = [rect.id + "#mid_r"];
      if (type === "line-distance") entities.push(rect.id + "#mid_l");
      const points = type === "point-line-distance" ? [{ entityId: rect.id, key: "tl" }] : [];
      const width = makeDimension(type, { entities, points, value: 50, offset: 5 });
      doc.addDimension(width);
      commit(mount(doc), "Width", "75");
      expect(width.value).toBe(75);
      expect(width.entities).toEqual(entities);
      expect(width.points).toEqual(points);
      expect(solve(doc).converged).toBe(true);
      expect(rect.width).toBeCloseTo(75, 3);
    },
  );
});

describe("text size and angle", () => {
  test("accept a literal", () => {
    const t = doc.add(new TextEntity("hi", "sans", 10, { x: 20, y: 20 }, 0));
    t.selected = true;
    const host = mount(doc);

    commit(host, "Size", "18");
    expect(t.sizeMM).toBeCloseTo(18, 6);

    commit(host, "Angle", "90");
    expect(t.angle).toBeCloseTo(Math.PI / 2, 6);
  });

  test("accept a formula, which lands as a solver binding", () => {
    const t = doc.add(new TextEntity("hi", "sans", 10, { x: 20, y: 20 }, 0));
    t.selected = true;
    const host = mount(doc);

    commit(host, "Size", "plateW/8");
    const b = doc.bindings.find((x) => x.entityId === t.id && x.scalarKey === "size");
    expect(b, "a size binding was created").toBeDefined();
    expect(b?.expr).toBe("plateW/8");
  });

  test("expose the scalars the binding engine needs — an unknown key is rejected", () => {
    const t = new TextEntity("hi", "sans", 10, { x: 0, y: 0 }, 0);
    // The solver throws on a scalar key the entity does not declare, so the
    // binding above is only legal because these exist.
    expect(
      t
        .dofScalars()
        .map((s) => s.key)
        .sort(),
    ).toEqual(["angle", "lineSpacing", "size"]);

    t.setScalar("size", 25);
    expect(t.sizeMM).toBe(25);
    t.setScalar("angle", 1);
    expect(t.angle).toBe(1);
  });

  test("refuse a size of zero — glyphs at scale 0 produce no contours", () => {
    const t = new TextEntity("hi", "sans", 10, { x: 0, y: 0 }, 0);
    t.setScalar("size", 0);
    expect(t.sizeMM).toBeGreaterThan(0);
  });

  test("suggest variable names", () => {
    const t = doc.add(new TextEntity("hi", "sans", 10, { x: 20, y: 20 }, 0));
    t.selected = true;
    const host = mount(doc);
    expect(hasAutocomplete(host, "Size")).toBe(true);
    expect(hasAutocomplete(host, "Angle")).toBe(true);
  });
});

describe("coordinates accept any position", () => {
  test("a line endpoint takes a negative X, and zero", () => {
    const line = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 90, y: 10 }));
    line.selected = true;
    const host = mount(doc);

    commit(host, "Ax", "-10");
    expect(line.a.x, "negative coordinate").toBe(-10);

    commit(host, "Ay", "0");
    expect(line.a.y, "zero coordinate").toBe(0);
  });

  test("a SIZE still refuses zero and negatives", () => {
    // The guard being relaxed for coordinates must not leak into sizes: there
    // is no such thing as a line of length -5.
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
    line.selected = true;
    const host = mount(doc);

    commit(host, "Length", "-5");
    expect(line.length).toBeCloseTo(40, 6);
    commit(host, "Length", "0");
    expect(line.length).toBeCloseTo(40, 6);
  });
});

describe("polyline vertices", () => {
  test("are parametric per coordinate and suggest variables", () => {
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        false,
      ),
    );
    poly.selected = true;
    const host = mount(doc);

    expect(hasAutocomplete(host, "0 X")).toBe(true);
    expect(hasAutocomplete(host, "1 Y")).toBe(true);

    commit(host, "1 X", "-25");
    expect(poly.points[1].x, "vertex takes a negative coordinate").toBe(-25);
    // Editing a vertex by hand drops any regular-polygon metadata.
    expect(poly.polygon).toBeUndefined();
  });

  test("a formula on a vertex creates a driving dimension", () => {
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        false,
      ),
    );
    poly.selected = true;
    const host = mount(doc);

    commit(host, "1 X", "plateW/2");
    const driven = doc.dimensions.find((d) => d.expr === "plateW/2");
    expect(driven, "a hidden driving dimension was created").toBeDefined();
    // Keyed by the vertex's STABLE id, so the formula survives renumbering.
    expect(driven?.points.some((p) => p.key === `v${poly.vertexIds[1]}`)).toBe(true);
  });
});

describe("bezier control points", () => {
  test("are parametric per coordinate — the type had no properties at all", () => {
    const curve = doc.add(
      new BezierEntity({ x: 0, y: 0 }, { x: 10, y: 30 }, { x: 30, y: 30 }, { x: 40, y: 0 }),
    );
    curve.selected = true;
    const host = mount(doc);

    // Named for what they do: the middle two are handles the curve misses.
    for (const label of ["Start X", "Handle 1 Y", "Handle 2 X", "End Y"])
      expect(hasAutocomplete(host, label), `${label} suggests variables`).toBe(true);

    commit(host, "Handle 1 X", "-15"); // negative: a handle may sit behind the start
    expect(curve.p1.x).toBe(-15);

    commit(host, "End Y", "plateW/4");
    const dim = doc.dimensions.find((d) => d.expr === "plateW/4");
    expect(dim, "a formula parks in a driving dimension").toBeDefined();
  });
});
