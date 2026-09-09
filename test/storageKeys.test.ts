import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * Enforces the claim `storageKeys.ts` makes about itself: that it is the ONLY
 * place a localStorage key is written as a literal.
 *
 * That sentence sat at the top of the registry for a long time and was false.
 * `rapidcam:stitch:settings` was typed straight into `stitchDialog.ts`, so it
 * appeared in no inventory, was missed when the keys were catalogued, and would
 * have been missed again by the rename that moved every *other* key — leaving
 * one dialog reading an address nothing else knew about. A comment cannot
 * prevent that recurring; this can.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY = join("src", "core", "storageKeys.ts");

function tsFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFilesUnder(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * Finds `localStorage.getItem("…")` and friends — a key written inline instead
 * of imported from the registry. Matches the quote styles the codebase uses.
 */
const LITERAL_KEY = /localStorage\s*\.\s*(?:get|set|remove)Item\s*\(\s*["'`]/g;

describe("the registry is the only place a storage key is spelled out", () => {
  test("no source file passes a literal string to localStorage", () => {
    const offenders: string[] = [];
    for (const file of tsFilesUnder(join(repoRoot, "src"))) {
      const rel = file.slice(repoRoot.length + 1);
      if (rel === REGISTRY) continue;
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(LITERAL_KEY)) {
        const line = src.slice(0, m.index).split("\n").length;
        offenders.push(`${rel}:${line}`);
      }
    }
    expect(
      offenders,
      `import a constant from ${REGISTRY} instead of retyping the key at:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  /**
   * Positive control. The assertion above is "this list is empty", which passes
   * just as happily when the walker found no files or the pattern matches
   * nothing at all. Prove both halves really work.
   */
  test("the detector finds a planted literal, and the walker finds real files", () => {
    const planted = 'localStorage.getItem("rcam:sneaky-key")';
    expect([...planted.matchAll(LITERAL_KEY)]).toHaveLength(1);
    // ...and does not fire on the correct, constant-based form.
    expect([...'localStorage.getItem(StorageKeys.machineBed)'.matchAll(LITERAL_KEY)]).toHaveLength(
      0,
    );

    const files = tsFilesUnder(join(repoRoot, "src"));
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.endsWith(join("src", "core", "storageKeys.ts")))).toBe(true);
  });

  test("no two entries in the registry share a value", () => {
    const values = Object.values(StorageKeys);
    expect(new Set(values).size, "two features would silently share one key").toBe(values.length);
  });
});
