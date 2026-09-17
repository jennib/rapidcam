import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { LegacyStorageKeys } from "../src/core/storageMigration";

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

/**
 * Every directory whose code can touch a real browser's storage.
 *
 * `src/` alone was not enough, and the gap was not theoretical: nine keys were
 * typed straight into `cli/` and `e2e/`, where the rename's find-and-replace
 * reached them but this guard did not. An e2e `removeItem` on a key that has
 * since been renamed is a silent no-op — the spec keeps passing while testing
 * nothing at all.
 */
const SCANNED = ["src", "cli", "e2e", "mcp", "scripts"];

/**
 * The historical key names ARE data — `storageMigration.ts` and its tests have
 * to spell them out, because they are what sits on real users' disks and cannot
 * be derived from anything. Only CURRENT keys must come from the registry.
 */
const LEGACY_VALUES = new Set(LegacyStorageKeys.map(([legacy]) => legacy));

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
const LITERAL_KEY = /localStorage\s*\.\s*(?:get|set|remove)Item\s*\(\s*["'`]([^"'`]*)["'`]/g;

describe("the registry is the only place a storage key is spelled out", () => {
  test("no source file passes a literal string to localStorage", () => {
    const offenders: string[] = [];
    for (const dir of SCANNED) {
      for (const file of tsFilesUnder(join(repoRoot, dir))) {
        const rel = file.slice(repoRoot.length + 1);
        if (rel === REGISTRY) continue;
        const src = readFileSync(file, "utf8");
        for (const m of src.matchAll(LITERAL_KEY)) {
          // A pre-rename name is DATA — storageMigration and its tests must
          // spell those out, because they are what is on real users' disks.
          if (LEGACY_VALUES.has(m[1])) continue;
          const line = src.slice(0, m.index).split("\n").length;
          offenders.push(`${rel}:${line} ("${m[1]}")`);
        }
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
    expect([..."localStorage.getItem(StorageKeys.machineBed)".matchAll(LITERAL_KEY)]).toHaveLength(
      0,
    );

    // ...and a legacy name is deliberately allowed through.
    expect(
      [...'localStorage.getItem("rapidcam:machine:bed")'.matchAll(LITERAL_KEY)].every((m) =>
        LEGACY_VALUES.has(m[1]),
      ),
    ).toBe(true);

    // The registry's own doc comment names these five directories. Quietly
    // dropping one would shrink the scan while the comment kept promising it —
    // the same overstated-claim bug this guard exists to have fixed.
    expect(SCANNED).toEqual(["src", "cli", "e2e", "mcp", "scripts"]);

    const files = SCANNED.flatMap((d) => tsFilesUnder(join(repoRoot, d)));
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.endsWith(join("src", "core", "storageKeys.ts")))).toBe(true);
    // Prove the widened scan really reaches outside src/ — naming real files in
    // the two directories the nine hardcoded keys were actually found in, so a
    // separator or glob mistake cannot quietly shrink the scan back to src/.
    expect(files.some((f) => f.endsWith(join("e2e", "share-open.e2e.ts")))).toBe(true);
    expect(files.some((f) => f.endsWith(join("cli", "render.ts")))).toBe(true);
  });

  test("no two entries in the registry share a value", () => {
    const values = Object.values(StorageKeys);
    expect(new Set(values).size, "two features would silently share one key").toBe(values.length);
  });
});
