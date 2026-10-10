/**
 * Drift guard for the headless CLI/MCP core: every bundled example must
 * validate clean, and every example with CAM operations must post to
 * non-trivial G-code in Node — the same pipeline the browser export uses.
 * If a generator grows a DOM dependency, this is what catches it.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mergeRcamText, postRcamText, validateRcamText } from "../cli/core";

const here = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(here, "..", "examples");
const examples = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

/**
 * validate now dry-runs the real machine program(s) and surfaces the Apollo
 * pre-flight lint as warnings — the import check says what the export says.
 * These examples legitimately trip advisories the app itself shows at export:
 * the through-cut examples kiss 2 mm into the spoilboard, and the multi-tool
 * jobs rely on the sender pausing on the tool-change comment.
 *
 * box-joint used to be listed too, for an `out-of-bounds` ERROR — its panel sat
 * flush in the stock's corner, so an outside profile swung the cutter a radius
 * off the blank. That was recorded here as legitimate; it was not. Nothing
 * forced the layout: the panel is 120x60 on 140x80 stock, so there were 20 mm
 * going spare in each axis, and at -6.5 mm the cutter was past the material
 * rather than merely at its edge. The panel is centred now and the exception is
 * gone, which makes this guard stricter rather than looser.
 * Pinned 1:1 so a NEW finding on any example still fails the build.
 */
const knownLint: Record<string, [check: string, message: RegExp][]> = {
  // The two `below the stock bottom` entries that used to sit here went the same
  // way as the box-joint one, and for the same reason. Both examples cut to -12
  // on 10mm stock — 2mm past — where `build-surfaced-sign-blank.ts` uses
  // `-(STOCK + 1)` and explains why one millimetre is the number that frees the
  // part without gouging the spoilboard. Nothing forced the extra millimetre.
  // An exception with no cause is recording a bug; the depths are -11 now.
  //
  // `manual tool change` is the one advisory an example genuinely cannot fix:
  // whether the machine has an automatic changer is a MACHINE setting, and no
  // `.rcam` carries it, so every multi-tool job posts a commented `M0` and this
  // warning. That is the linter being right. It is listed per file rather than
  // waived by pattern so that a multi-tool example acquiring a SECOND advisory
  // still fails here.
  "block-hole-pattern.rcam": [["lint", /manual tool change/]],
  "mounting-plate-cam.rcam": [["lint", /manual tool change/]],
  "relief-medallion.rcam": [["lint", /manual tool change/]],
  "rotary-spiral-dowel.rcam": [["lint", /manual tool change/]],
  "round-bar-center-finder.rcam": [["lint", /manual tool change/]],
  "surfaced-sign-blank.rcam": [["lint", /manual tool change/]],
  "vcarve-sign.rcam": [["lint", /manual tool change/]],
};

describe("headless core over the bundled examples", () => {
  for (const f of examples) {
    const text = readFileSync(join(examplesDir, f), "utf8");

    it(`validate ${f} — clean apart from known pre-flight advisories`, () => {
      const r = validateRcamText(text);
      expect(r.ok, JSON.stringify(r.issues)).toBe(true);
      const expected = knownLint[f] ?? [];
      // Every issue must be a known lint warning, matched 1:1 and in order.
      expect(
        r.issues.map((i) => `${i.check}/${i.severity}`),
        JSON.stringify(r.issues),
      ).toEqual(expected.map(([check]) => `${check}/warning`));
      for (const [i, [, re]] of expected.entries()) expect(r.issues[i].message, f).toMatch(re);
    });

    const hasOps = ((JSON.parse(text).operations as unknown[]) ?? []).length > 0;
    if (hasOps) {
      it(`post ${f} — produces a program with only known lint errors`, () => {
        const post = postRcamText(text, "t");
        expect(post.programs.length).toBeGreaterThan(0);
        for (const p of post.programs) {
          expect(p.gcode.split("\n").length).toBeGreaterThan(10);
          const errorCodes = p.lint.filter((l) => l.severity === "error").map((l) => l.code);
          // No example may post an error. The one exception that used to live
          // here (box-joint, out-of-bounds) was a badly laid-out example, not a
          // legitimate advisory — see the note on knownLint above.
          expect(errorCodes, `${p.name}: ${JSON.stringify(p.lint)}`).toEqual([]);
        }
      });
    }
  }

  it("post refuses a file with no operations", () => {
    const noOps = readFileSync(join(examplesDir, "keychain-tag.rcam"), "utf8");
    const stripped = JSON.stringify({ ...JSON.parse(noOps), operations: [] });
    expect(() => postRcamText(stripped, "t")).toThrow(/no CAM operations/);
  });
});

// A file whose stored geometry sits away from where its own driving dimensions
// put it converges perfectly well — the solver just moves it on the way — so a
// check that only asked "did it converge" called such a file OK. What you saved
// is then not what gets cut.
it("validate warns when the stored geometry does not satisfy its own constraints", () => {
  const base = {
    version: 3,
    name: "drifter",
    canvas: { width: 100, height: 100 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities: [
      { type: "line", id: "e1", a: { x: 10, y: 10 }, b: { x: 60, y: 10 }, layerId: "layer-0" },
    ],
    constraints: [
      {
        id: "c1",
        type: "fixedPoint",
        points: [{ entityId: "e1", key: "a" }],
        entities: [],
        params: [10, 10],
      },
    ],
    dimensions: [
      {
        id: "d1",
        type: "horizontal",
        points: [
          { entityId: "e1", key: "a" },
          { entityId: "e1", key: "b" },
        ],
        entities: [],
        value: 50,
        driving: true,
        offset: -8,
      },
    ],
  };

  // Control: the line IS 50 long, exactly as its driving dimension says.
  const clean = validateRcamText(JSON.stringify(base));
  expect(clean.issues.filter((i) => i.check === "solver")).toEqual([]);
  expect(clean.ok).toBe(true);

  // Now store it 5mm too long. Still converges — the solver pulls it back — but
  // the file on disk draws something the toolpath will not cut.
  const drifted = structuredClone(base);
  drifted.entities[0].b.x = 65;
  const result = validateRcamText(JSON.stringify(drifted));
  const solver = result.issues.filter((i) => i.check === "solver");
  expect(solver).toHaveLength(1);
  expect(solver[0].severity).toBe("warning");
  expect(solver[0].message).toContain("5.000 mm");
  expect(result.ok).toBe(true); // a warning, not an error: the file still loads
});

// Merging and validating are separate passes on purpose: `mergeRcam` reconciles
// two documents object by object and cannot see that the RESULT stopped making
// sense as a design. This is the seam between them.
describe("merge, then check what came out", () => {
  const base = {
    version: 3,
    name: "m",
    canvas: { width: 100, height: 100 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities: [
      { type: "line", id: "e1", a: { x: 10, y: 10 }, b: { x: 60, y: 10 }, layerId: "layer-0" },
      { type: "circle", id: "e2", center: { x: 30, y: 40 }, radius: 5, layerId: "layer-0" },
    ],
    constraints: [],
    dimensions: [],
  };
  const txt = (o: unknown) => JSON.stringify(o, null, 2);

  it("a clean merge of unrelated additions validates", () => {
    const ours = structuredClone(base);
    ours.entities.push({
      type: "circle",
      id: "e-ours",
      center: { x: 80, y: 80 },
      radius: 4,
      layerId: "layer-0",
    } as never);
    const theirs = structuredClone(base);
    theirs.entities.push({
      type: "circle",
      id: "e-theirs",
      center: { x: 20, y: 80 },
      radius: 4,
      layerId: "layer-0",
    } as never);

    const out = mergeRcamText(txt(base), txt(ours), txt(theirs));
    expect(out.conflicts).toEqual([]);
    expect(out.check.issues, JSON.stringify(out.check.issues)).toEqual([]);
    expect(out.ok).toBe(true);
    const merged = JSON.parse(out.text);
    expect(merged.entities.map((e: { id: string }) => e.id)).toEqual([
      "e1",
      "e2",
      "e-ours",
      "e-theirs",
    ]);
  });

  it("a structurally clean merge that breaks the design is caught by the check, not the merge", () => {
    // One side dimensions the circle. The other deletes it. Neither edit
    // touches the other's object, so the MERGE has nothing to complain about —
    // and the result references an entity that is gone.
    const ours = structuredClone(base);
    ours.dimensions.push({
      id: "d1",
      type: "diameter",
      points: [],
      entities: ["e2"],
      value: 10,
      driving: true,
      offset: 2,
    } as never);
    const theirs = structuredClone(base);
    theirs.entities = theirs.entities.filter((e) => e.id !== "e2");

    const out = mergeRcamText(txt(base), txt(ours), txt(theirs));
    expect(out.conflicts, "the merge itself sees no disagreement").toEqual([]);
    expect(out.check.ok).toBe(false);
    expect(out.check.issues.some((i) => i.check === "refs" && i.message.includes("e2"))).toBe(true);
    expect(out.ok, "so the outcome is only ok when BOTH passes are").toBe(false);
  });

  it("the merged text is canonical, so re-saving it is a no-op", () => {
    const out = mergeRcamText(txt(base), txt(base), txt(base));
    const again = mergeRcamText(out.text, out.text, out.text);
    expect(again.text).toBe(out.text);
  });
});

// A formula naming a variable that is not there does not fail loudly: evalExpr
// returns null and the dimension keeps whatever value it last held. The design
// opens, cuts, and has quietly stopped being parametric.
describe("formulas that cannot be resolved", () => {
  const doc = (over: Record<string, unknown> = {}) =>
    JSON.stringify(
      {
        version: 3,
        name: "v",
        canvas: { width: 100, height: 100 },
        displayUnit: "mm",
        layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
        activeLayerId: "layer-0",
        entities: [
          { type: "line", id: "e1", a: { x: 10, y: 10 }, b: { x: 60, y: 10 }, layerId: "layer-0" },
        ],
        constraints: [],
        dimensions: [],
        variables: [],
        ...over,
      },
      null,
      2,
    );

  const dim = (expr: string) => ({
    id: "d1",
    type: "horizontal",
    points: [
      { entityId: "e1", key: "a" },
      { entityId: "e1", key: "b" },
    ],
    entities: [],
    value: 50,
    driving: true,
    offset: -8,
    expr,
  });
  const width = { id: "v1", name: "width", expr: "50", value: 50 };

  it("a formula naming a real variable is clean, and a built-in keyword is too", () => {
    // The control, and it is load-bearing twice over: it proves the check can
    // pass, and that the map really carries the built-ins. A checker with its
    // own idea of which names exist reports `stock` as undefined.
    expect(
      validateRcamText(doc({ variables: [width], dimensions: [dim("width / 2")] })).issues,
    ).toEqual([]);
    expect(validateRcamText(doc({ dimensions: [dim("stock * 2")] })).issues).toEqual([]);
  });

  it("a formula naming a variable that is not there is an error", () => {
    const r = validateRcamText(doc({ variables: [width], dimensions: [dim("pcd / 2")] }));
    expect(r.ok).toBe(false);
    const refs = r.issues.filter((i) => i.check === "refs");
    expect(refs).toHaveLength(1);
    expect(refs[0].message).toContain("pcd / 2");
  });

  it("a variable's own expr is left alone — it has a unit-aware grammar", () => {
    // "1/2in" and "50mm" are legal there and this parser rejects them, so
    // checking them here would fail every file that uses a plain length.
    const r = validateRcamText(
      doc({ variables: [{ id: "v1", name: "w", expr: "1/2in", value: 12.7 }] }),
    );
    expect(r.issues).toEqual([]);
  });

  it("catches the merge that breaks a formula neither side broke", () => {
    // One branch renames `pcd` to `boltCircle`, rewriting its own users as the
    // app does. The other adds a NEW dimension driven by `pcd`. Neither side is
    // wrong; the merge is structurally clean; the result names a variable that
    // does not exist.
    const base = doc({ variables: [{ id: "v1", name: "pcd", expr: "80", value: 80 }] });
    const ours = doc({ variables: [{ id: "v1", name: "boltCircle", expr: "80", value: 80 }] });
    const theirs = doc({
      variables: [{ id: "v1", name: "pcd", expr: "80", value: 80 }],
      dimensions: [dim("pcd / 2")],
    });

    const out = mergeRcamText(base, ours, theirs);
    expect(out.conflicts, "structurally there is nothing to disagree about").toEqual([]);
    expect(out.check.issues.some((i) => i.check === "refs" && i.message.includes("pcd"))).toBe(
      true,
    );
    expect(out.ok).toBe(false);
  });
});
