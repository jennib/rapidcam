import { expect, test } from "vitest";
import type { RcamFile } from "../src/io/fileio";
import { mergeRcam } from "../src/io/rcamMerge";

/**
 * The merge exists because git's text merge cannot do this job: two branches
 * that each append an entity write to the same lines and conflict every time,
 * on edits that do not overlap at all. Measured, before this was written —
 * plain `git merge` on a real design:
 *
 *   two branches ADD a different entity ......... CONFLICT
 *   two branches edit DIFFERENT entities ........ clean
 *   different fields of ONE entity .............. clean
 *
 * So the bar is not "merges things" — it is "merges the first case, and does
 * not LOSE the other two", which an object-granularity merge does (it calls two
 * corners of one rectangle a conflict). Hence mergeValue recursing to the field.
 */

const rect = (id: string, x = 0, y = 0) => ({
  type: "rectangle",
  id,
  p0: { x, y },
  p1: { x: x + 10, y: y + 10 },
  layerId: "layer-0",
});

function file(over: Partial<RcamFile> = {}): RcamFile {
  return {
    version: 3,
    name: "fixture",
    canvas: { width: 100, height: 100 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities: [rect("ent-a"), rect("ent-b", 20)],
    constraints: [],
    dimensions: [],
    ...over,
  } as RcamFile;
}

/** The entity with this id in a merged file, for asserting on one shape. */
const ent = (f: RcamFile, id: string) =>
  (f.entities as { id: string }[]).find((e) => e.id === id) as Record<string, never> | undefined;

const ids = (f: RcamFile) => (f.entities as { id: string }[]).map((e) => e.id);

test("merging a file with itself changes nothing and reports nothing", () => {
  const base = file();
  const r = mergeRcam(base, structuredClone(base), structuredClone(base));
  expect(r.conflicts).toEqual([]);
  expect(r.ok).toBe(true);
  expect(r.merged.entities).toEqual(base.entities);
});

test("two branches each adding an entity keep both — the case git always conflicts on", () => {
  const base = file();
  const ours = file({ entities: [...base.entities, rect("ent-ours")] });
  const theirs = file({ entities: [...base.entities, rect("ent-theirs", 50)] });

  const r = mergeRcam(base, ours, theirs);
  expect(r.conflicts).toEqual([]);
  // Ours first, then theirs' additions: entity order is DRAW order, and a thing
  // added on the other branch belongs on top rather than silently under.
  expect(ids(r.merged)).toEqual(["ent-a", "ent-b", "ent-ours", "ent-theirs"]);
});

test("different fields of one entity both survive", () => {
  const base = file();
  const ours = structuredClone(base);
  const theirs = structuredClone(base);
  (ours.entities[0] as { p0: { x: number } }).p0.x = 111;
  (theirs.entities[0] as { p1: { y: number } }).p1.y = 222;

  const r = mergeRcam(base, ours, theirs);
  expect(r.conflicts).toEqual([]);
  expect(ent(r.merged, "ent-a")).toMatchObject({ p0: { x: 111 }, p1: { y: 222 } });
  // The untouched half of each edit is still the base value, not a stale copy.
  expect(ent(r.merged, "ent-a")).toMatchObject({ p0: { y: 0 }, p1: { x: 10 } });
});

test("the same field set to two values is a conflict, and ours is kept", () => {
  const base = file();
  const ours = structuredClone(base);
  const theirs = structuredClone(base);
  (ours.entities[0] as { p0: { x: number } }).p0.x = 111;
  (theirs.entities[0] as { p0: { x: number } }).p0.x = 222;

  const r = mergeRcam(base, ours, theirs);
  expect(r.ok).toBe(false);
  expect(r.conflicts).toHaveLength(1);
  expect(r.conflicts[0].where).toBe("entities[ent-a].p0.x");
  // Still a complete, loadable file — never markers that stop it parsing.
  expect(ent(r.merged, "ent-a")).toMatchObject({ p0: { x: 111 } });
});

test("a delete the other side did not touch is honoured", () => {
  const base = file();
  const ours = file({ entities: [base.entities[0]] }); // dropped ent-b
  const r = mergeRcam(base, ours, structuredClone(base));
  expect(r.conflicts).toEqual([]);
  expect(ids(r.merged)).toEqual(["ent-a"]);
});

test("deleting what the other side edited is a conflict, and the edit is kept", () => {
  const base = file();
  const ours = file({ entities: [base.entities[0]] }); // dropped ent-b
  const theirs = structuredClone(base);
  (theirs.entities[1] as { p0: { x: number } }).p0.x = 99;

  const r = mergeRcam(base, ours, theirs);
  expect(r.ok).toBe(false);
  expect(r.conflicts[0].where).toBe("entities[ent-b]");
  // Keeping the edit is the recoverable choice: deleting it again is one click,
  // recovering geometry that was silently dropped means redrawing it.
  expect(ids(r.merged)).toContain("ent-b");
});

test("an array is merged whole, never spliced element by element", () => {
  const poly = (pts: { x: number; y: number }[]) => ({
    type: "polyline",
    id: "ent-p",
    points: pts,
    vertexIds: pts.map((_, i) => String(i)),
    closed: true,
    layerId: "layer-0",
  });
  const base = file({
    entities: [
      poly([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ],
  });
  const ours = file({
    entities: [
      poly([
        { x: 5, y: 5 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ],
  });
  const theirs = file({
    entities: [
      poly([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 99, y: 99 },
      ]),
    ],
  });

  const r = mergeRcam(base, ours, theirs);
  // Both moved a vertex of one polyline. Merging the lists positionally would
  // produce a shape neither person drew and call it clean; that is the failure
  // this format cannot afford, so it is a conflict.
  expect(r.ok).toBe(false);
  expect(r.conflicts[0].where).toBe("entities[ent-p].points");
  expect((ent(r.merged, "ent-p") as unknown as { points: unknown }).points).toEqual(
    (ours.entities[0] as { points: unknown }).points,
  );
});

test("two variables with the same name are reported, though the merge is clean", () => {
  const v = (id: string, name: string, value: string) => ({ id, name, expr: value });
  const base = file({ variables: [] });
  const ours = file({ variables: [v("var-1", "w", "10")] });
  const theirs = file({ variables: [v("var-2", "w", "25")] });

  const r = mergeRcam(base, ours, theirs);
  // Unique ids cannot help here: the ids differ, so both are kept and nothing
  // structural is wrong. Expressions reference a variable BY NAME, which is why
  // this is the one collision the id change does not fix.
  expect(r.merged.variables).toHaveLength(2);
  expect(r.ok).toBe(false);
  expect(r.conflicts.some((c) => c.reason.includes('named "w"'))).toBe(true);
});

test("a serial counter takes the higher value rather than conflicting", () => {
  const r = mergeRcam(file({ counter: 4 }), file({ counter: 9 }), file({ counter: 6 }));
  expect(r.conflicts).toEqual([]);
  expect(r.merged.counter).toBe(9);
  // Absent means 1, and 1 is written by omission — so a merge of untouched
  // files must not introduce the key. (serializeDoc omits it at the default.)
  expect("counter" in mergeRcam(file(), file(), file()).merged).toBe(false);
});

test("one side widening the sheet and the other making it taller is not a conflict", () => {
  const base = file();
  const r = mergeRcam(
    base,
    file({ canvas: { width: 200, height: 100 } }),
    file({ canvas: { width: 100, height: 300 } }),
  );
  expect(r.conflicts).toEqual([]);
  expect(r.merged.canvas).toEqual({ width: 200, height: 300 });
});

test("the merged file comes out in the key order the app writes", () => {
  const r = mergeRcam(file(), file(), file());
  const keys = Object.keys(r.merged);
  // Not an aesthetic point: the app's own save is byte-stable (see
  // rcamCanonicalForm.test.ts), and a merge commit that reordered every key
  // would bury the real change under a whole-file diff.
  expect(keys).toEqual([
    "version",
    "name",
    "canvas",
    "displayUnit",
    "stockThickness",
    "origin",
    "groups",
    "layers",
    "activeLayerId",
    "entities",
    "constraints",
    "dimensions",
    "variables",
    "bindings",
    "patterns",
    "operations",
    "tools",
  ]);
});

test("which collections are written follows serializeDoc, empty ones included", () => {
  const r = mergeRcam(file(), file(), file());
  // The optional ones are omitted when empty, exactly as a save writes them —
  // this is the same rule as the key-order test above, and for the same reason:
  // the merge is one more author of the file, not a second dialect of it.
  expect("features" in r.merged).toBe(false);
  expect("blockDefinitions" in r.merged).toBe(false);
  expect("fonts" in r.merged).toBe(false);
  // The always-written ones stay, even empty. `[]` and absent are NOT the same
  // thing here: an empty `layers` array once made a document draw half itself,
  // so this must never become "omit when empty" for the whole set.
  expect(r.merged.constraints).toEqual([]);
  expect(r.merged.dimensions).toEqual([]);
  expect(r.merged.layers).toHaveLength(1);

  // And a non-empty optional collection does come through.
  const feat = { id: "feat-1", kind: "gear", params: {} };
  const withFeature = mergeRcam(file(), file({ features: [feat] }), file());
  expect(withFeature.merged.features).toEqual([feat]);
});

/**
 * A merged list conflict says "entityIds changed on both sides". It does not say
 * that a shape has fallen out of the job — and that is the half that costs
 * material. These lists are merged whole, so when both sides change one, ours
 * wins and theirs' additions come loose while the entities themselves, having
 * unique ids, are kept as plain additions.
 */
const circ = (id: string, x: number) => ({
  type: "circle",
  id,
  center: { x, y: 40 },
  radius: 3,
  isConstruction: false,
  layerId: "layer-0",
});

const orphans = (r: ReturnType<typeof mergeRcam>) =>
  r.conflicts.filter((c) => c.reason.includes("belongs to nothing")).map((c) => c.where);

test("a shape the other side added to a toolpath is reported, not quietly left uncut", () => {
  const op = (entityIds: string[]) => ({
    id: "op1",
    name: "cut",
    type: "profile",
    entityIds,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 3,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: 3,
  });
  const base = file({ operations: [op(["ent-a"])] } as Partial<RcamFile>);
  const ours = file({
    entities: [...base.entities, circ("ent-ours", 20)],
    operations: [op(["ent-a", "ent-ours"])],
  } as Partial<RcamFile>);
  const theirs = file({
    entities: [...base.entities, circ("ent-theirs", 60)],
    operations: [op(["ent-a", "ent-theirs"])],
  } as Partial<RcamFile>);

  const r = mergeRcam(base, ours, theirs);
  // The shape survives — it is drawn — and it is in no toolpath. Drawn and not
  // cut is the quiet half of a wrong part, so it has to be said out loud.
  expect(ids(r.merged)).toContain("ent-theirs");
  expect(orphans(r)).toEqual(["entities[ent-theirs]"]);
  expect(r.conflicts.some((c) => c.where === "operations[op1].entityIds")).toBe(true);
});

test("both regenerating one pattern reports every instance left over", () => {
  const inst = (tag: string, n: number) =>
    Array.from({ length: n }, (_, i) => circ(`ent-${tag}-${i}`, i * 10));
  const withPattern = (tag: string, n: number) =>
    file({
      entities: [circ("ent-src", 0), ...inst(tag, n)],
      patterns: [
        {
          id: "pat-1",
          kind: "linear",
          sourceIds: ["ent-src"],
          instanceIds: [inst(tag, n).map((e) => e.id)],
          params: { countX: n, countY: 1, spacingX: 10, spacingY: 0 },
        },
      ],
    } as Partial<RcamFile>);

  // Regeneration mints fresh ids for every copy, so to the merge they look like
  // additions by one side — and additions are kept. Both sets survive: five
  // loose circles sitting exactly where the pattern is, which would be cut.
  const r = mergeRcam(withPattern("base", 3), withPattern("A", 4), withPattern("B", 5));
  expect(orphans(r)).toEqual([
    "entities[ent-B-0]",
    "entities[ent-B-1]",
    "entities[ent-B-2]",
    "entities[ent-B-3]",
    "entities[ent-B-4]",
  ]);
});

test("ungrouping something on purpose is NOT reported", () => {
  const grp = (entityIds: string[]) => ({
    id: "grp-1",
    name: "Fixture",
    entityIds,
    rigid: true,
    origin: { x: 0, y: 0 },
    angle: 0,
  });
  const base = file({ groups: [grp(["ent-a", "ent-b"])] } as Partial<RcamFile>);
  const ours = file({ groups: [grp(["ent-a"])] } as Partial<RcamFile>);

  // ent-b now belongs to nothing, and that is exactly what was asked for. Only
  // an ADDITION that got lost is a problem; reporting deliberate removals too
  // would train people to skip the whole message.
  const r = mergeRcam(base, ours, structuredClone(base));
  expect(orphans(r)).toEqual([]);
  expect(r.ok).toBe(true);
});

/**
 * Resolving a conflict means CHOOSING between two values. The report used to
 * show only the one that survived, so to see the alternative you had to dig the
 * other side's file out of git and read the raw JSON — the work this driver
 * exists to save.
 */
const base = (): Record<string, unknown> => ({
  version: 3,
  name: "n",
  canvas: { width: 300, height: 200 },
  displayUnit: "mm",
  stockThickness: 12,
  origin: { x: "left", y: "bottom", z: "top" },
  groups: [],
  layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
  activeLayerId: "layer-0",
  entities: [
    { type: "circle", id: "e1", center: { x: 40, y: 60 }, radius: 4, layerId: "layer-0" },
    {
      type: "arc",
      id: "e2",
      center: { x: 10, y: 10 },
      radius: 5,
      startAngle: 0,
      endAngle: 1,
      layerId: "layer-0",
    },
  ],
  constraints: [],
  dimensions: [],
  variables: [],
  bindings: [],
  patterns: [],
  operations: [],
  tools: [],
});
const twoWay = (
  edit: (f: any, side: "ours" | "theirs") => void,
  tweak: (f: any) => void = () => {},
) => {
  const b = base();
  tweak(b);
  const o = JSON.parse(JSON.stringify(b));
  const t = JSON.parse(JSON.stringify(b));
  edit(o, "ours");
  edit(t, "theirs");
  return mergeRcam(b as never, o as never, t as never).conflicts;
};

test("conflict values: a geometry disagreement shows both values, converted to the display unit", () => {
  const c = twoWay((f, side) => {
    f.entities[0].center.x = side === "ours" ? 44 : 52;
  });
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ ours: "44.00 mm", theirs: "52.00 mm" });
});

test("conflict values: in inches when that is the file's unit", () => {
  const c = twoWay(
    (f, side) => {
      f.entities[0].center.x = side === "ours" ? 25.4 : 50.8;
    },
    (f) => {
      f.displayUnit = "in";
    },
  );
  expect(c[0]).toMatchObject({ ours: "1.000 in", theirs: "2.000 in" });
});

/**
 * The trap this allow-list exists for. `startAngle` is a number on the same
 * entity as `radius`, and it is not a length — printing a radian count as
 * "1.05 mm" would be the units bug in a new hat.
 */
test("conflict values: a number that is NOT a length gets no unit suffix", () => {
  const c = twoWay((f, side) => {
    f.entities[1].startAngle = side === "ours" ? 1 : 2;
  });
  expect(c[0]).toMatchObject({ ours: "1", theirs: "2" });
  expect(c[0].ours).not.toContain("mm");
});

test("conflict values: a document-level setting reports its two values too", () => {
  const c = twoWay((f, side) => {
    f.stockThickness = side === "ours" ? 18 : 25;
  });
  expect(c[0]).toMatchObject({
    what: "Stock thickness",
    ours: "18.00 mm",
    theirs: "25.00 mm",
  });
});

/**
 * Arrays are atomic to the merge, so a polyline whose points both sides
 * rewrote is one conflict about the whole list. Two point lists side by side
 * would bury the report rather than offer a choice.
 */
test("conflict values: values that are not simple are left off rather than dumped", () => {
  const b = base();
  (b.entities as any[]).push({
    type: "polyline",
    id: "p1",
    points: [{ x: 0, y: 0 }],
    closed: false,
    layerId: "layer-0",
  });
  const o = JSON.parse(JSON.stringify(b));
  const t = JSON.parse(JSON.stringify(b));
  o.entities[2].points = [{ x: 1, y: 1 }];
  t.entities[2].points = [{ x: 2, y: 2 }];
  const c = mergeRcam(b as never, o as never, t as never).conflicts;
  expect(c).toHaveLength(1);
  expect(c[0].ours).toBeUndefined();
  expect(c[0].theirs).toBeUndefined();
});

test("conflict values: `where` still addresses the conflict exactly — it is the programmatic seam", () => {
  const c = twoWay((f, side) => {
    f.entities[0].center.x = side === "ours" ? 44 : 52;
  });
  expect(c[0].where).toBe("entities[e1].center.x");
});
