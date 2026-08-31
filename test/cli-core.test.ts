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
import { postRcamText, validateRcamText } from "../cli/core";

const here = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(here, "..", "examples");
const examples = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

/**
 * validate now dry-runs the real machine program(s) and surfaces the Apollo
 * pre-flight lint as warnings — the import check says what the export says.
 * These examples legitimately trip advisories the app itself shows at export:
 * box-joint cuts a profile on the stock edge, the through-cut examples kiss
 * 2 mm into the spoilboard, and the multi-tool jobs rely on the sender
 * pausing on the tool-change comment.
 * Pinned 1:1 so a NEW finding on any example still fails the build.
 */
const knownLint: Record<string, [check: string, message: RegExp][]> = {
  "box-joint-tab-slot.rcam": [["lint", /outside the stock/]],
  "enclosure-lid.rcam": [["lint", /below the stock bottom/]],
  "mounting-plate-cam.rcam": [
    ["lint", /below the stock bottom/],
    ["lint", /manual tool change/],
  ],
  "rotary-spiral-dowel.rcam": [["lint", /manual tool change/]],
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
          // box-joint cuts a profile on the stock edge, so the tool centre
          // legitimately swings a radius outside the stock — the app surfaces
          // the same advisory and lets the user export anyway.
          const known = f === "box-joint-tab-slot.rcam" ? ["out-of-bounds"] : [];
          expect(errorCodes, `${p.name}: ${JSON.stringify(p.lint)}`).toEqual(known);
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
    constraints: [{ id: "c1", type: "fixedPoint", points: [{ entityId: "e1", key: "a" }], entities: [], params: [10, 10] }],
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
