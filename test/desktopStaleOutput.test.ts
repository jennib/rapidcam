import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { base } from "../electron-builder.config.mjs";

/**
 * Stale desktop output. `tsc` writes the files it compiles and never deletes one, so a
 * module removed from electron/ left its compiled file in dist-electron/. electron-builder
 * packs all of dist-electron/**, so that file shipped. These checks hold the three places
 * that prevent it: the build clears the folder first, `clean.js` removes it, and the clear
 * is wired into every script that compiles the shell.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const clearScript = join(repoRoot, "scripts", "clear-dist-electron.mjs");

describe("the desktop build output is cleared before it is written", () => {
  it("removes stale dist-electron files, and leaves the web build alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "rcam-clear-"));
    try {
      mkdirSync(join(dir, "dist-electron", "ai"), { recursive: true });
      writeFileSync(join(dir, "dist-electron", "ai", "removedModule.js"), "stale");
      writeFileSync(join(dir, "dist-electron", "main.js"), "old");
      mkdirSync(join(dir, "dist"));
      writeFileSync(join(dir, "dist", "index.html"), "web");

      // A positive control first: the stale file really is there before the script runs.
      expect(existsSync(join(dir, "dist-electron", "ai", "removedModule.js"))).toBe(true);

      execFileSync(process.execPath, [clearScript], { cwd: dir });

      expect(existsSync(join(dir, "dist-electron"))).toBe(false);
      // Only the desktop folder: the web build is a separate output.
      expect(existsSync(join(dir, "dist", "index.html"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("succeeds when there is nothing to clear, as on a first build", () => {
    const dir = mkdtempSync(join(tmpdir(), "rcam-clear-"));
    try {
      expect(() => execFileSync(process.execPath, [clearScript], { cwd: dir })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("desktop:build clears dist-electron before tsc emits into it", () => {
    expect(pkg.scripts["desktop:build"]).toBe(
      "node scripts/clear-dist-electron.mjs && tsc -p electron/tsconfig.json",
    );
  });

  it("every script that packages or runs the desktop app compiles it through desktop:build", () => {
    // A new script that calls electron-builder or `electron .` with its own tsc step would
    // skip the clear. Holding them all to desktop:build keeps that from happening silently.
    const runsTheShell = Object.entries(pkg.scripts).filter(
      ([name, cmd]) =>
        !name.startsWith("//") &&
        name !== "desktop:build" &&
        (cmd.includes("electron-builder") || /\belectron \./.test(cmd)),
    );
    // The control: there are such scripts to check.
    expect(runsTheShell.length).toBeGreaterThan(0);
    for (const [name, cmd] of runsTheShell) {
      expect(cmd, name).toContain("npm run desktop:build");
    }
  });
});

describe("clean.js removes the desktop output", () => {
  // clean.js deletes node_modules, so it is read, not run. The list is the thing under test.
  const clean = readFileSync(join(repoRoot, "clean.js"), "utf8");
  const folders = /const foldersToClean = \[([\s\S]*?)\];/.exec(clean)?.[1] ?? "";

  it("lists dist-electron and release", () => {
    expect(folders, "foldersToClean not found in clean.js").not.toBe("");
    expect(folders).toContain('path.join(__dirname, "dist-electron")');
    expect(folders).toContain('path.join(__dirname, "release")');
  });

  it("names the same release folder electron-builder writes to", () => {
    // If the builder's output folder moves, clean.js must follow it.
    const output = base.directories?.output;
    expect(output).toBe("release");
    expect(folders).toContain(`path.join(__dirname, "${output}")`);
  });
});
