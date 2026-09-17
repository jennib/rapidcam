import { test, expect } from "vitest";
import { diffRcam } from "../src/io/rcamDiff";
import type { RcamFile } from "../src/io/fileio";

/**
 * The comparison behind Compare With. Every case here is one the legibility
 * probe (`scripts/diff-legibility-probe.e2e.ts`) put on screen first — these
 * pin the classification the canvas then colours.
 */

function circle(id: string, x: number, y: number, r = 5): Record<string, unknown> {
  return { type: "circle", center: { x, y }, radius: r, id, isConstruction: false, layerId: "l0" };
}

function doc(entities: Record<string, unknown>[], extra: Partial<RcamFile> = {}): RcamFile {
  return {
    version: 3,
    name: "t",
    canvas: { width: 100, height: 100 },
    displayUnit: "mm",
    layers: [{ id: "l0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "l0",
    entities,
    constraints: [],
    dimensions: [],
    ...extra,
  } as unknown as RcamFile;
}

test("classifies added, removed and changed by id", () => {
  const a = doc([circle("c1", 10, 10), circle("c2", 20, 20), circle("c3", 30, 30)]);
  const b = doc([circle("c1", 10, 10), circle("c2", 20, 25), circle("c4", 40, 40)]);
  const d = diffRcam(a, b);

  expect(d.entities.map((e) => [e.id, e.cls])).toEqual([
    ["c2", "changed"],
    ["c4", "added"],
    ["c3", "removed"],
  ]);
  expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1 });
});

test("an unchanged entity is not reported at all", () => {
  const a = doc([circle("c1", 10, 10)]);
  expect(diffRcam(a, doc([circle("c1", 10, 10)])).entities).toEqual([]);
});

test("key order is not a change", () => {
  const a = doc([{ id: "c1", type: "circle", radius: 5, center: { y: 10, x: 10 } }]);
  const b = doc([{ type: "circle", center: { x: 10, y: 10 }, radius: 5, id: "c1" }]);
  expect(diffRcam(a, b).entities).toEqual([]);
});

/**
 * A field that is present-but-undefined and a field that is absent are the same
 * fact: neither reaches the file. Comparing a parsed file against `serializeDoc`
 * output is the only place the distinction can arise — and it did. Constraints
 * are built carrying `params: undefined`, which `JSON.stringify` drops and
 * `Object.keys` keeps, so opening the mounting plate and comparing it against
 * the very file it came from reported all ten of its constraints as edited.
 */
test("an undefined field is not a change", () => {
  const a = doc([{ id: "c1", type: "circle", radius: 5, center: { x: 1, y: 1 } }]);
  const b = doc([
    { id: "c1", type: "circle", radius: 5, center: { x: 1, y: 1 }, params: undefined },
  ]);
  expect(diffRcam(a, b).entities).toEqual([]);
  expect(diffRcam(b, a).entities).toEqual([]); // and symmetrically
});

test("...but an explicit null IS a change — it is a value, and it persists", () => {
  const a = doc([{ id: "c1", type: "circle", radius: 5 }]);
  const b = doc([{ id: "c1", type: "circle", radius: 5, params: null }]);
  expect(diffRcam(a, b).entities).toHaveLength(1);
});

test("names the fields that differ, not just the entity", () => {
  const a = doc([circle("c1", 10, 10, 5)]);
  const b = doc([circle("c1", 10, 12, 7)]);
  const [d] = diffRcam(a, b).entities;
  expect(d.cls).toBe("changed");
  expect(d.fields?.sort()).toEqual(["center.y", "radius"]);
});

/**
 * The tolerance has to hold both ends at once, so both ends are pinned.
 *
 * Solve drift is real and was measured, not imagined: moving one hole on the
 * mounting plate re-solves the whole sketch and shifts four untouched entities
 * by 1e-8 mm. Report those and the feature cries wolf the first time it is used
 * honestly. Widen the tolerance to where it would swallow a 0.2 mm move and it
 * has stopped being a diff.
 */
test("solver noise is not a change", () => {
  const d = diffRcam(doc([circle("c1", 10, 10)]), doc([circle("c1", 10 + 6.82e-8, 10 + 2.4e-10)]));
  expect(d.entities).toEqual([]);
});

test("a 0.2 mm move IS a change — the tolerance does not swallow an edit", () => {
  const d = diffRcam(doc([circle("c1", 10, 10)]), doc([circle("c1", 10.2, 10)]));
  expect(d.entities).toHaveLength(1);
  expect(d.entities[0]).toMatchObject({ cls: "changed", fields: ["center.x"] });
});

test("and neither does it swallow 0.01 mm, which is a dimension somebody chose", () => {
  expect(
    diffRcam(doc([circle("c1", 10, 10)]), doc([circle("c1", 10.01, 10)])).entities,
  ).toHaveLength(1);
});

test("re-identification survives a solver hair — the whole point of quantising", () => {
  const before = Array.from({ length: 40 }, (_, i) =>
    circle(`c${i}`, (i % 8) * 18, Math.floor(i / 8) * 18),
  );
  // Regenerated: new ids AND recomputed coordinates that land a hair off.
  const after = before.map((e, i) => ({
    ...e,
    id: `c${i}-regen`,
    center: { x: (i % 8) * 18 + 3e-9, y: Math.floor(i / 8) * 18 - 7e-9 },
  }));
  expect(diffRcam(doc(before), doc(after)).entities).toEqual([]);
});

test("an array is a leaf: a moved vertex reports `points`, never a spliced index", () => {
  const poly = (pts: number[][]): Record<string, unknown> => ({
    type: "polyline",
    id: "p1",
    points: pts.map(([x, y]) => ({ x, y })),
    closed: true,
  });
  const [d] = diffRcam(
    doc([
      poly([
        [0, 0],
        [10, 0],
        [10, 10],
      ]),
    ]),
    doc([
      poly([
        [0, 0],
        [10, 0],
        [10, 12],
      ]),
    ]),
  ).entities;
  expect(d.fields).toEqual(["points"]);
});

/**
 * The probe's worst frame: a regenerated pattern mints new ids for identical
 * geometry, and an id-only diff paints the whole array red. Positive control
 * below, because "no differences reported" is exactly what a diff that had
 * stopped working would also say.
 */
test("a regenerated pattern — new ids, identical geometry — is not a change", () => {
  const before = Array.from({ length: 40 }, (_, i) =>
    circle(`c${i}`, (i % 8) * 18, Math.floor(i / 8) * 18),
  );
  const after = before.map((e) => ({ ...e, id: `${e.id as string}-regen` }));
  expect(diffRcam(doc(before), doc(after)).entities).toEqual([]);
});

test("...but re-identified geometry that ALSO moved still reports", () => {
  const before = [circle("c1", 10, 10), circle("c2", 20, 20)];
  const after = [circle("c1-regen", 10, 10), circle("c2-regen", 20, 26)];
  const d = diffRcam(doc(before), doc(after));
  // c1 cancels; c2 moved, so it survives as the add/remove pair it truly is.
  expect(d.entities.map((e) => [e.id, e.cls]).sort()).toEqual([
    ["c2", "removed"],
    ["c2-regen", "added"],
  ]);
});

test("re-identification pairs as a multiset — a genuinely duplicated shape still reports", () => {
  const a = doc([circle("c1", 10, 10)]);
  const b = doc([circle("x1", 10, 10), circle("x2", 10, 10)]);
  const d = diffRcam(a, b);
  expect(d.counts).toEqual({ added: 1, removed: 0, changed: 0 });
});

/**
 * A compare view that drew only geometry would report "no changes" on a file
 * whose cut depth had doubled. These are the changes the canvas CANNOT show.
 */
test("reports changes outside the geometry", () => {
  const a = doc([circle("c1", 10, 10)], {
    operations: [{ id: "op1", type: "profile", depth: 3 }],
    stockThickness: 12,
  } as Partial<RcamFile>);
  const b = doc([circle("c1", 10, 10)], {
    operations: [{ id: "op1", type: "profile", depth: 6 }],
    stockThickness: 18,
  } as Partial<RcamFile>);
  const d = diffRcam(a, b);

  expect(d.entities).toEqual([]); // the canvas has nothing to colour
  // before/after ride along so the change list can print the numbers rather
  // than only a count — "12.00 mm -> 18.00 mm", not "1 change".
  expect(d.other).toMatchObject([
    { collection: "operations", id: "op1", cls: "changed", fields: ["depth"] },
    {
      collection: "document",
      id: "stockThickness",
      cls: "changed",
      before: { value: 12 },
      after: { value: 18 },
    },
  ]);
  // ...and those must NOT inflate the geometry counts, which label the canvas's
  // class toggles. A "Changed 2" swatch that draws nothing is a lie.
  expect(d.counts).toEqual({ added: 0, removed: 0, changed: 0 });
});

test("embedded fonts and images are payload, not a design change", () => {
  const a = doc([circle("c1", 10, 10)], { fonts: [] } as Partial<RcamFile>);
  const b = doc([circle("c1", 10, 10)], {
    fonts: [{ id: "roboto", data: "…100 KB of outlines…" }],
  } as unknown as Partial<RcamFile>);
  const d = diffRcam(a, b);
  expect(d.entities).toEqual([]);
  expect(d.other).toEqual([]);
});

test("entity order follows the after-file's draw order, unsorted", () => {
  const a = doc([circle("z", 1, 1), circle("m", 2, 2)]);
  const b = doc([circle("z", 1, 9), circle("m", 2, 9)]);
  expect(diffRcam(a, b).entities.map((e) => e.id)).toEqual(["z", "m"]);
});

/**
 * `RcamFile.name` is not a design field — it is the filename the document was
 * last saved under (`serializeDoc(doc, currentFileName)` at every save site).
 * Comparing two files therefore always found it different, because having
 * different names is what makes them two files. Every compare between
 * `part-v1.rcam` and `part-v2.rcam` opened with "1 change outside the drawing"
 * and a row saying so, before the user had looked at anything real.
 */
test("the document name is not a design change", () => {
  const a = doc([circle("c1", 10, 10)], { name: "mergetest1" } as Partial<RcamFile>);
  const b = doc([circle("c1", 10, 10)], { name: "mergetest2" } as Partial<RcamFile>);
  const d = diffRcam(a, b);
  expect(d.entities).toEqual([]);
  expect(d.other).toEqual([]);
});

test("...but a real document-level change is still reported", () => {
  // The positive control: dropping `name` must not have dropped the SCALARS
  // walk with it.
  const a = doc([circle("c1", 10, 10)], { name: "x", stockThickness: 12 } as Partial<RcamFile>);
  const b = doc([circle("c1", 10, 10)], { name: "y", stockThickness: 18 } as Partial<RcamFile>);
  expect(diffRcam(a, b).other).toMatchObject([
    { collection: "document", id: "stockThickness", cls: "changed" },
  ]);
});
