import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The authoring guide's "Reference examples" list must name every bundled file.
 *
 * It is hand-written prose — deliberately, because the value is the one-line
 * "what this file is the example OF", which nothing can generate. The cost of
 * hand-written is drift, and it drifted: the list named ten files while
 * `examples/` held twenty-one, and the eleven it omitted included every example
 * of blocks, features, flip, fixtures, adaptive clearing and nesting. Precisely
 * the capabilities somebody reads the canonical reference to find out about.
 *
 * The guide is published to the public format mirror and is half of the pair the
 * schema is sold with, so a stale list there is worse than a stale list here.
 *
 * `llms.txt` needs no equivalent check: it points at `examples/index.json`,
 * which the publish step generates from the directory. That indirection keeps
 * itself current, and is the better pattern where a bare list will do.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUIDE = join(repoRoot, "docs", "rcam-format-v3.md");

/** The `- \`name.rcam\` — …` bullets under the Reference examples heading. */
function listedInGuide(): string[] {
  const text = readFileSync(GUIDE, "utf8");
  const start = text.indexOf("## Reference examples");
  expect(start, "the guide has no 'Reference examples' section").toBeGreaterThan(-1);
  // To the next top-level heading, so a later section mentioning a file in
  // passing cannot be mistaken for a listing.
  const rest = text.slice(start + 1);
  const end = rest.indexOf("\n## ");
  const section = end === -1 ? rest : rest.slice(0, end);
  return [...section.matchAll(/^-\s+`([a-z0-9-]+\.rcam)`/gm)].map((m) => m[1]).sort();
}

describe("the authoring guide's example list", () => {
  it("names every file in examples/, and no file that is not there", () => {
    const onDisk = readdirSync(join(repoRoot, "examples"))
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    // Assert the instrument before comparing: a mis-typed directory lists
    // nothing, and two empty sets are equal.
    expect(onDisk.length).toBeGreaterThan(10);

    const listed = listedInGuide();
    expect(listed.length, "the section parser matched no bullets at all").toBeGreaterThan(10);

    const missing = onDisk.filter((f) => !listed.includes(f));
    const phantom = listed.filter((f) => !onDisk.includes(f));

    expect(
      missing,
      "these examples ship but the authoring guide does not mention them — add a " +
        "line saying what each one is the example OF, which is the whole value of " +
        "the list",
    ).toEqual([]);
    expect(
      phantom,
      "the guide lists these but they are not in examples/ — renamed or deleted",
    ).toEqual([]);
  });

  it("gives each example a description, not just a filename", () => {
    const text = readFileSync(GUIDE, "utf8");
    const start = text.indexOf("## Reference examples");
    const rest = text.slice(start + 1);
    const end = rest.indexOf("\n## ");
    const section = end === -1 ? rest : rest.slice(0, end);

    // A bullet naming a file and stopping is a placeholder, and placeholders are
    // how a list rots while still passing a name check.
    const bare = [...section.matchAll(/^-\s+`([a-z0-9-]+\.rcam)`\s*$/gm)].map((m) => m[1]);
    expect(bare, "these entries name a file but say nothing about it").toEqual([]);
  });
});
