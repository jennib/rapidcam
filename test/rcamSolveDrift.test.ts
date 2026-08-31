import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { registerBundledFonts } from "../cli/core";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { solve } from "../src/solver/solver";

/**
 * A solve must not move geometry that is already where its constraints want it.
 *
 * Converging and being SOLVED are different things. A file whose stored
 * geometry sits away from where its own driving dimensions put it converges
 * perfectly well — the solver simply moves it on the way — so it looks healthy
 * to any check that only asks "did it converge", and then jumps the moment
 * someone opens it and touches anything. What was saved is not what gets cut.
 *
 * Compared numerically, not by bytes: a converged solve still tightens its
 * residual by ~1e-5 mm when run again, which changes the last digits without
 * moving anything a machine could hold. A byte comparison would be red on every
 * constrained file, and the only way to quiet it would be to loosen it until it
 * meant nothing — the same trap as a test timeout that no longer says "this
 * hung".
 */

// Fonts first, and for every test in this file: a design dimensioned to the ink
// width of a word reads a DIFFERENT width when the font is missing (the 0.6-em
// fallback in TextEntity.localBox), so an unregistered run measures drift
// against fiction. That requirement is the opposite of the byte round-trip's —
// serializeDoc embeds the outlines of any registered font a text entity uses,
// and the examples are stored without them — so the two live in separate files.
// vitest isolates per file; sharing a process would make each depend on which
// test ran first.
registerBundledFonts();

const EXAMPLES = fileURLToPath(new URL("../examples", import.meta.url));
const files = readdirSync(EXAMPLES).filter((n) => n.endsWith(".rcam"));

const TOLERANCE_MM = 1e-3;

const coords = (text: string): number[] => {
  const out: number[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "number") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(JSON.parse(text));
  return out;
};

test("there are example files to check", () => {
  // The instrument first: a mistyped path makes every test below vacuous by
  // iterating nothing, and test.each over an empty list is silently green.
  expect(files.length).toBeGreaterThan(5);
});

test.each(files)("%s does not drift when solved", (name) => {
  const file = parseRcam(readFileSync(join(EXAMPLES, name), "utf8"));
  const doc = new CADDocument(file.canvas);
  applyFile(doc, file);

  const before = coords(JSON.stringify(serializeDoc(doc, name)));
  solve(doc);
  const after = coords(JSON.stringify(serializeDoc(doc, name)));

  expect(after.length).toBe(before.length);
  expect(before.length).toBeGreaterThan(10); // never vacuous
  let worst = 0;
  let at = -1;
  for (let i = 0; i < before.length; i++) {
    const d = Math.abs(after[i] - before[i]);
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  expect(worst, `value #${at}: ${before[at]} -> ${after[at]}`).toBeLessThan(TOLERANCE_MM);
});
