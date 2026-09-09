/**
 * Drives scripts/stage-format-publish.ts, the assembler for the public
 * rcam-format mirror. The mirror is derived from this repo, so this test pins
 * the contract: the staged tree must contain the schema, guide, examples,
 * llms.txt, and merge driver; the guide's schema link must be rewritten to the
 * mirror layout; and the assembled llms-full.txt must reflect that rewrite.
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stageFormatPublish } from "../scripts/stage-format-publish";
import type { StageResult } from "../scripts/stage-format-publish";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "rcam-format-"));
const outDir = join(scratch, "mirror");
const mergeDriverFixture = join(scratch, "fake-merge-driver.mjs");
writeFileSync(mergeDriverFixture, 'import { readFileSync } from "node:fs";\nconsole.log("hi");\n');

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("stage-format-publish", () => {
  let result: StageResult;
  beforeAll(() => {
    result = stageFormatPublish(outDir, { mergeDriverPath: mergeDriverFixture });
  });

  const read = (rel: string) => readFileSync(join(outDir, rel), "utf8");

  it("copies the schema unchanged", () => {
    expect(read("schema/rcam-v3.schema.json")).toBe(
      readFileSync(join(repoRoot, "public", "schema", "rcam-v3.schema.json"), "utf8"),
    );
  });

  it("rewrites the guide's schema link to the mirror layout", () => {
    const guide = read("docs/rcam-format-v3.md");
    expect(guide).not.toContain("public/schema");
    expect(guide).toContain("](../schema/rcam-v3.schema.json)");
    expect(guide).toContain("](../examples/)");
  });

  it("mirrors every example and generates a matching index", () => {
    const src = readdirSync(join(repoRoot, "examples"))
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    expect(result.exampleCount).toBe(src.length);
    expect(JSON.parse(read("examples/index.json"))).toEqual(src);
    for (const name of src) {
      expect(read(`examples/${name}`)).toBe(readFileSync(join(repoRoot, "examples", name), "utf8"));
    }
  });

  it("assembles llms-full.txt from the rewritten guide", () => {
    const full = read("llms-full.txt");
    expect(full).toContain('"$id": "https://rcamhub.com/schema/rcam-v3.schema.json"');
    expect(full).not.toContain("../public/schema/");
    expect(full).toContain("../schema/rcam-v3.schema.json");
    expect(full).toContain("## Stable URLs for web-connected AIs");
  });

  it("writes the merge driver with an MIT header", () => {
    const driver = read("rcam-merge.mjs");
    expect(driver.startsWith("// SPDX-License-Identifier: MIT")).toBe(true);
    expect(driver).toContain('console.log("hi")');
  });

  it("copies the mirror-owned files (README, LICENSE, CI, check script)", () => {
    expect(read("README.md")).toContain("CC0");
    expect(read("LICENSE-MIT")).toContain("MIT License");
    expect(existsSync(join(outDir, ".github", "workflows", "ci.yml"))).toBe(true);
    expect(existsSync(join(outDir, "scripts", "check.mjs"))).toBe(true);
  });

  it("refuses to overwrite the repository", () => {
    expect(() => stageFormatPublish(repoRoot)).toThrow(/refusing to stage/);
  });
});
