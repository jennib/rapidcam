// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

/**
 * Every folder the lint and format scripts name must be inside biome's own `files.includes`.
 *
 * `biome lint src ... cli mcp ...` looks like it covers `cli/` and `mcp/`, but biome intersects the
 * paths on the command line with `files.includes`, and `biome.json` did not list them: both folders
 * were skipped silently, a deliberate lint error in `mcp/` passed `npm run lint`, and nothing said
 * so. Two lists that must agree, and nothing made them. This does.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const biome = JSON.parse(readFileSync(join(repoRoot, "biome.json"), "utf8")) as {
  files: { includes: string[] };
};
const scripts = pkg.scripts as Record<string, string>;

/** The paths a `biome <command> [flags] dir dir ...` script names. */
const pathsOf = (script: string): string[] =>
  script
    .split(/\s+/)
    .slice(2) // "biome" and the subcommand
    .filter((arg) => arg !== "" && !arg.startsWith("-"));

/** The named paths biome would silently skip, because `includes` does not cover them. */
const uncovered = (script: string, includes: string[]): string[] =>
  pathsOf(script).filter((p) => !includes.includes(`${p}/**`) && !includes.includes(p));

describe("biome's file scope matches the scripts that name folders", () => {
  it.each(["lint", "format"])("every folder `npm run %s` names is covered", (name) => {
    expect(uncovered(scripts[name], biome.files.includes)).toEqual([]);
  });

  it("the scripts do name the folders this guard is about (it is not passing over an empty list)", () => {
    expect(pathsOf(scripts.lint)).toEqual(expect.arrayContaining(["src", "test", "cli", "mcp", "electron"]));
  });

  it("control: a folder named in a script but missing from `includes` IS reported", () => {
    expect(uncovered("biome lint src mcp", ["src/**"])).toEqual(["mcp"]);
    expect(uncovered("biome format --write src cli", ["src/**", "cli/**"])).toEqual([]);
  });
});
