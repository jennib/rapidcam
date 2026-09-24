/**
 * A `.rcam` this build cannot fully read must lose only the parts it cannot
 * read — never the document.
 *
 * `File → Open` does not validate against the schema (that check lives on the
 * AI-assistant path), so a hand- or AI-authored file with a typo, or one from a
 * later RapidCAM, arrives intact and is trusted. Three ways that used to go
 * wrong, all found by probing after the same defect was fixed for dimensions:
 *
 *   unknown CONSTRAINT type → `constraintResiduals` fell off the end of its
 *     switch and returned undefined, and the solver's
 *     `for (const v of constraintResiduals(...))` THREW on it. One bad word in
 *     a file and the whole document stopped solving.
 *   unknown ENTITY type → `restore`'s switch left `e` undefined and `return e!`
 *     put a HOLE in `doc.entities`; the first thing downstream to read `.id`
 *     off it threw.
 *   non-numeric GEOMETRY → a coordinate that is a string or missing becomes
 *     NaN, which becomes a NaN residual, and the document stops converging —
 *     reported in the status bar as a conflict in geometry that is fine.
 */
import { describe, expect, it } from "vitest";
import { applyFile } from "../src/io/fileio";
import { unreadableConstraintTypes } from "../src/model/constraints";
import {
  CADDocument,
  entitiesWithNaNGeometry,
  entitiesWithNullFields,
  unreadableEntityTypes,
} from "../src/model/document";
import { LineEntity, type PolylineEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

const file = (entities: unknown[], constraints: unknown[] = []) =>
  ({
    version: 3,
    canvas: { width: 200, height: 160 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities,
    constraints,
    dimensions: [],
    variables: [],
    bindings: [],
    patterns: [],
    operations: [],
  }) as never;
const line = (id: string, ax: number, ay: number, bx: number, by: number) => ({
  type: "line",
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  isConstruction: false,
  layerId: "layer-0",
});
const ids = (doc: CADDocument) => doc.entities.map((e) => e.id).filter((i) => i !== "__origin__");

describe("a constraint type this build cannot read", () => {
  function docWithAlienConstraint(): CADDocument {
    const doc = new CADDocument({ width: 200, height: 160 });
    const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const b = doc.add(new LineEntity({ x: 0, y: 50 }, { x: 100, y: 60 }));
    doc.constraints.push({
      id: "x1",
      type: "from-the-future" as never,
      points: [],
      entities: [a.id, b.id],
      params: [],
    });
    return doc;
  }

  it("does not stop the document solving", () => {
    // It used to THROW — `for (const v of undefined)` — taking the solve with it.
    const doc = docWithAlienConstraint();
    expect(() => solve(doc)).not.toThrow();
    expect(solve(doc).converged).toBe(true);
  });

  it("constrains nothing, so the DOF is what it would be without it", () => {
    const doc = docWithAlienConstraint();
    const plain = new CADDocument({ width: 200, height: 160 });
    plain.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    plain.add(new LineEntity({ x: 0, y: 50 }, { x: 100, y: 60 }));
    expect(solve(doc).dof).toBe(solve(plain).dof);
  });

  it("is reported by name, so the file gets the blame", () => {
    expect(unreadableConstraintTypes([{ type: "from-the-future" }, { type: "parallel" }])).toEqual([
      "from-the-future",
    ]);
  });

  it("says nothing about a document whose constraints are all readable", () => {
    // The positive control: a check that fires on everything is no check.
    expect(unreadableConstraintTypes([{ type: "parallel" }, { type: "coincident" }])).toEqual([]);
  });
});

describe("an entity type this build cannot read", () => {
  it("is dropped, and the rest of the file still opens", () => {
    // It used to leave `undefined` in `entities`; the first `.id` downstream threw.
    const doc = new CADDocument({ width: 200, height: 160 });
    expect(() =>
      applyFile(
        doc,
        file([line("ok", 0, 0, 50, 0), { type: "hypercube", id: "h", layerId: "layer-0" }]),
      ),
    ).not.toThrow();
    expect(ids(doc)).toEqual(["ok"]);
    expect(solve(doc).converged).toBe(true);
  });

  it("is reported by name — read from the FILE, since restore drops it", () => {
    expect(unreadableEntityTypes([{ type: "line" }, { type: "hypercube" }])).toEqual(["hypercube"]);
    expect(unreadableEntityTypes([{ type: "line" }, { type: "circle" }])).toEqual([]);
  });
});

describe("geometry that is not a number", () => {
  it("drops an entity whose coordinate is a string, and keeps the document solving", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        line("ok", 0, 0, 50, 0),
        { type: "line", id: "str", a: { x: "8mm", y: 0 }, b: { x: 50, y: 40 }, layerId: "layer-0" },
      ]),
    );
    expect(ids(doc)).toEqual(["ok"]);
    expect(solve(doc).converged).toBe(true);
  });

  it("drops an entity missing a coordinate entirely", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        line("ok", 0, 0, 50, 0),
        { type: "line", id: "gone", b: { x: 50, y: 40 }, layerId: "layer-0" },
      ]),
    );
    expect(ids(doc)).toEqual(["ok"]);
  });

  it("keeps an empty polyline — ±Infinity bounds are an empty shape, not corruption", () => {
    // The distinction the guard turns on. Dropping every non-finite extent
    // would take ordinary empty geometry with it.
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        {
          type: "polyline",
          id: "empty",
          points: [],
          vertexIds: [],
          closed: false,
          layerId: "layer-0",
        },
      ]),
    );
    expect(ids(doc)).toEqual(["empty"]);
  });

  it("drops an entity whose coordinate is NULL — the case no number-check can see", () => {
    // This was a pinned KNOWN LIMIT until 2026-08-22. JSON has no NaN, so
    // `{"x": null}` coerces to 0: the extent comes out finite and every guard
    // that inspects the numbers is blind to it. The shape loaded at the ORIGIN,
    // silently, which is worse than not loading — geometry drawn in the wrong
    // place gets cut in the wrong place.
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        line("ok", 0, 0, 50, 0),
        { type: "line", id: "nul", a: { x: null, y: 0 }, b: { x: 50, y: 40 }, layerId: "layer-0" },
      ]),
    );
    expect(ids(doc)).toEqual(["ok"]);
  });

  it("catches a null however deep it is nested", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        line("ok", 0, 0, 50, 0),
        {
          type: "polyline",
          id: "deep",
          points: [
            { x: 0, y: 0 },
            { x: 10, y: null },
          ],
          vertexIds: ["v1", "v2"],
          closed: false,
          layerId: "layer-0",
        },
      ]),
    );
    expect(ids(doc)).toEqual(["ok"]);
  });

  it("counts them for the load warning, so the drop is not silent", () => {
    expect(
      entitiesWithNullFields([line("ok", 0, 0, 50, 0), { type: "line", a: { x: null } }]),
    ).toBe(1);
  });

  it("keeps every ordinary entity — the positive control this guard needs", () => {
    // A rule as broad as "any null anywhere" has to be shown NOT to fire on
    // real geometry, or it would quietly empty documents instead of fixing one.
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        line("a", 0, 0, 50, 0),
        { type: "circle", id: "b", center: { x: 30, y: 30 }, radius: 12, layerId: "layer-0" },
        {
          type: "polyline",
          id: "c",
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 5 },
          ],
          vertexIds: ["v1", "v2"],
          closed: false,
          layerId: "layer-0",
        },
        {
          type: "rectangle",
          id: "d",
          p0: { x: 0, y: 0 },
          p1: { x: 20, y: 10 },
          layerId: "layer-0",
        },
      ]),
    );
    expect(ids(doc)).toEqual(["a", "b", "c", "d"]);
    expect(entitiesWithNullFields([])).toBe(0);
  });

  it("no bundled example contains a null inside any collection", () => {
    // The premise the whole guard rests on: inside an entity, `null` is never a
    // legitimate value. The v3 schema allows it in exactly five places, all
    // document-level. If a future feature ever writes one INSIDE a collection,
    // that entity would start being dropped on load — so this fails first.
    const bad: string[] = [];
    const files = import.meta.glob("../examples/*.rcam", {
      eager: true,
      query: "?raw",
      import: "default",
    }) as Record<string, string>;
    // Without this the test passes by finding no files at all — the glob
    // resolving to nothing looks exactly like every example being clean.
    expect(Object.keys(files).length).toBeGreaterThan(5);
    for (const [name, text] of Object.entries(files)) {
      const doc = JSON.parse(text) as Record<string, unknown[]>;
      for (const key of ["entities", "constraints", "dimensions", "patterns", "operations"]) {
        for (const item of doc[key] ?? []) {
          if (JSON.stringify(item).includes("null")) bad.push(`${name} ${key}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("a polyline whose points is not an array", () => {
  it("does not throw and loads as an empty polyline", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    expect(() =>
      applyFile(
        doc,
        file([
          {
            type: "polyline",
            id: "bad",
            points: "garbage",
            closed: false,
            layerId: "layer-0",
          },
        ]),
      ),
    ).not.toThrow();
    // Junk points reduce to an empty polyline — kept as the ordinary empty
    // shape, not NaN geometry that would take the whole solve down.
    expect(ids(doc)).toEqual(["bad"]);
  });

  it("keeps the valid points and drops the junk ones", () => {
    const doc = new CADDocument({ width: 200, height: 160 });
    applyFile(
      doc,
      file([
        {
          type: "polyline",
          id: "mixed",
          points: [{ x: 0, y: 0 }, "bad", { x: 10, y: 5 }],
          vertexIds: ["v1", "v2", "v3"],
          closed: false,
          layerId: "layer-0",
        },
      ]),
    );
    const pl = doc.entities.find((e): e is PolylineEntity => e.id === "mixed");
    expect(pl?.points).toHaveLength(2);
  });
});

describe("entitiesWithNaNGeometry", () => {
  it("counts a readable type whose numbers are not numbers", () => {
    expect(
      entitiesWithNaNGeometry([
        line("ok", 0, 0, 50, 0),
        { type: "circle", id: "c", center: { x: 30, y: 30 }, radius: "ten", layerId: "layer-0" },
        // b is missing, so the line's extent is NaN.
        { type: "line", id: "miss", a: { x: 0, y: 0 }, layerId: "layer-0" },
      ]),
    ).toBe(2);
  });

  it("does not count a null-bearing entity — that is the other class of drop", () => {
    expect(
      entitiesWithNaNGeometry([
        { type: "line", id: "nul", a: { x: null, y: 0 }, b: { x: 1, y: 1 } },
      ]),
    ).toBe(0);
  });

  it("counts zero for clean geometry", () => {
    expect(entitiesWithNaNGeometry([line("ok", 0, 0, 50, 0)])).toBe(0);
  });
});
