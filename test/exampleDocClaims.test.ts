import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A depth the examples README names must be a depth an example actually cuts.
 *
 * This drifted the moment the examples changed. `enclosure-lid` and
 * `mounting-plate-cam` were moved from -12 to -11 — they were cutting 2mm past
 * 10mm stock and tripping their own pre-flight — and the README went on saying
 * "Both cut to Z−12 — 2 mm past the 10 mm stock", twice, including inside the
 * safety note telling the reader to check that depth against their setup.
 *
 * That is the [[help-content-fabrications]] shape: prose about the shipped files
 * with nothing tying it to them. The numbers are small and the consequence is
 * not — a reader trusts the safety note precisely because it is specific.
 *
 * Deliberately narrow. It does not try to understand the prose; it takes every
 * `Z−<n>` the README states and asks whether ANY bundled operation cuts to that
 * depth. A number nothing cuts is either a typo or a stale claim, and both are
 * worth failing on.
 */

const root = process.cwd();
const README = join(root, "examples", "README.md");
const exDir = join(root, "examples");

/** Depths one example's operations cut to, as positive millimetres. */
function depthsOf(file: string): Set<number> {
  const out = new Set<number>();
  const doc = JSON.parse(readFileSync(join(exDir, file), "utf8")) as {
    operations?: { depth?: number; startDepth?: number }[];
  };
  for (const op of doc.operations ?? []) {
    if (typeof op.depth === "number") out.add(Math.abs(op.depth));
    if (typeof op.startDepth === "number" && op.startDepth !== 0) {
      out.add(Math.abs(op.startDepth));
    }
  }
  return out;
}

/** Every depth any bundled operation cuts to. */
function shippedDepths(): Set<number> {
  const out = new Set<number>();
  for (const f of readdirSync(exDir).filter((n) => n.endsWith(".rcam"))) {
    for (const d of depthsOf(f)) out.add(d);
  }
  return out;
}

/**
 * The README's `##` sections, paired with the example each is ABOUT.
 *
 * Scoping matters more than it looks. A first version asked only whether SOME
 * example cut to a named depth, and it passed happily when `mounting-plate-cam`
 * was changed from -12 to -11 — because another example still cuts 12mm. A guard
 * that cannot fail on the drift it was written for is worse than none.
 */
function sectionsNamingAnExample(text: string): { file: string; body: string }[] {
  const out: { file: string; body: string }[] = [];
  const parts = text.split(/^##+ /m);
  for (const part of parts) {
    const m = /^([a-z0-9-]+\.rcam)/.exec(part);
    if (m) out.push({ file: m[1], body: part });
  }
  return out;
}

describe("the examples README describes the files that ship", () => {
  const text = readFileSync(README, "utf8");

  it("the README and the examples are both readable", () => {
    // Assert the instrument: a wrong path reads nothing and every claim below
    // passes for want of anything to check.
    expect(text.length).toBeGreaterThan(2000);
    expect(shippedDepths().size).toBeGreaterThan(3);
  });

  // Both spellings: the prose uses a real minus sign (U+2212), a contributor will
  // reach for a hyphen, and a guard that knew only one would quietly stop
  // checking the day somebody retyped a line.
  const namedDepths = (s: string) =>
    [...s.matchAll(/Z[−-](\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));

  it("names at least one depth somewhere, or the check is vacuous", () => {
    expect(
      namedDepths(text).length,
      "no Z depths in the README — has the wording changed?",
    ).toBeGreaterThan(0);
    expect(shippedDepths().size).toBeGreaterThan(3);
  });

  const sections = sectionsNamingAnExample(text);

  it("has sections that name an example file", () => {
    // The instrument again: a heading reworded past the regex leaves nothing to
    // scope, and every per-section assertion below would pass over an empty list.
    expect(sections.map((s) => s.file)).toContain("mounting-plate-cam.rcam");
  });

  for (const { file, body } of sections) {
    const named = [...new Set(namedDepths(body))];
    if (named.length === 0) continue;
    it(`${file}: the depths its own section names are depths it cuts`, () => {
      const mine = depthsOf(file);
      const orphans = named.filter((d) => !mine.has(d));
      expect(
        orphans,
        `${file}'s section names Z depth(s) it does not cut: ${orphans.join(", ")} ` +
          `(it cuts: ${[...mine].sort((a, b) => a - b).join(", ") || "nothing"})`,
      ).toEqual([]);
    });
  }
});
