import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source files must be text.
 *
 * Three files carried a **raw NUL byte** inside a string literal — a legitimate
 * idiom (NUL is a separator no font id, entity id or user string can contain, so
 * it makes a collision-proof cache key or sentinel) written the wrong way. As a
 * raw byte rather than a `\u0000` escape it is invisible in an editor, and it
 * makes the whole file binary to the tools you read code with:
 *
 *     $ grep -n 'from "' src/ui/propertiesBar.ts
 *     Binary file src/ui/propertiesBar.ts matches
 *     $ file src/ui/propertiesBar.ts
 *     src/ui/propertiesBar.ts: data
 *
 * grep reports a match and prints nothing, which reads as "no results" if you
 * are skimming — that is how a 2468-line file came to be worked on with half the
 * usual tooling silently not working on it. `git diff` can treat such a file as
 * binary too, so a change inside one may show as "Binary files differ" rather
 * than as a reviewable diff.
 *
 * The escape compiles to exactly the same string, so this is source hygiene with
 * no runtime meaning — which is precisely why nothing else in the suite would
 * ever catch it coming back.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const ROOTS = ["src", "test", "e2e", "cli", "mcp", "scripts"];
const EXTS = [".ts", ".tsx", ".css", ".json", ".md"];

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sourceFiles(p);
    else if (EXTS.some((e) => name.endsWith(e))) yield p;
  }
}

describe("source files are text", () => {
  it("no source file contains a raw NUL byte", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const root of ROOTS) {
      for (const file of sourceFiles(join(repoRoot, root))) {
        scanned++;
        if (readFileSync(file).includes(0)) offenders.push(relative(repoRoot, file));
      }
    }
    // Positive control: the walk really visited the tree, so an empty
    // `offenders` means "none found" rather than "nothing was looked at".
    expect(scanned).toBeGreaterThan(200);
    expect(
      offenders,
      `write NUL as a \\u0000 escape — a raw byte makes the file binary to grep, file and diff:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  /**
   * The separators are load-bearing and invisible, which is a bad combination
   * for a later tidy-up. `fontManager` keys its ink cache on
   * `fontId \u0000 sizeMM \u0000 text`, and `regions` keys a loop on its sorted
   * ids joined by one; delete the separator and two different inputs collide
   * into one cache entry, which shows up as a wrong text box or a mis-picked
   * region rather than as an error. Nothing else asserts they are there.
   */
  it("the NUL separators are still present, as escapes", () => {
    const sites = [
      ["src/core/fontManager.ts", 2],
      ["src/cam/regions.ts", 1],
      ["src/ui/propertiesBar.ts", 1],
    ] as const;
    for (const [rel, count] of sites) {
      const text = readFileSync(join(repoRoot, rel), "utf8");
      const found = text.split("\\u0000").length - 1;
      expect(found, `${rel} should carry ${count} \\u0000 separator(s)`).toBe(count);
    }
    // And the escape means what the raw byte meant.
    expect("\u0000").toHaveLength(1);
    expect("\u0000".charCodeAt(0)).toBe(0);
  });
});
