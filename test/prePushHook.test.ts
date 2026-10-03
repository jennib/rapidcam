// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { CHECKS, needsChecks, runChecks } from "../scripts/pre-push.mjs";

/**
 * The pre-push net under "everything reaches main through a pull request".
 *
 * CI runs e2e on pull requests only, so a direct push to `main` is the one way to land a change no
 * browser test has seen; nine did, and one turned `Type check & build` red for seven minutes over a
 * type error. The hook runs lint and both type checks before a push leaves the machine. These tests
 * drive its decisions rather than assert prose about them: what it checks, when it stays out of the
 * way, that a failing check stops the push, and that `npm install` wires it up.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUSH = "refs/heads/work 1111111111111111111111111111111111111111 refs/heads/work 2222222222222222222222222222222222222222\n";
const ZEROS = "0".repeat(40);
const DELETE = `(delete) ${ZEROS} refs/heads/merged 3333333333333333333333333333333333333333\n`;

describe("when the hook checks", () => {
  it("a push of work does", () => {
    expect(needsChecks(PUSH)).toBe(true);
  });

  it("a push that only deletes refs (a merged branch) does not", () => {
    expect(needsChecks(DELETE)).toBe(false);
    expect(needsChecks(DELETE + DELETE)).toBe(false);
  });

  it("a push that deletes one ref and sends another does", () => {
    expect(needsChecks(DELETE + PUSH)).toBe(true);
  });

  it("a longer all-zero id (SHA-256 repositories) still means a deletion", () => {
    expect(needsChecks(`(delete) ${"0".repeat(64)} refs/heads/x ${"3".repeat(64)}\n`)).toBe(false);
  });

  it("run by hand, with nothing on stdin, it checks", () => {
    expect(needsChecks("")).toBe(true);
    expect(needsChecks("\n\n")).toBe(true);
  });
});

describe("what it runs", () => {
  it("lint and the type checks, each a real npm script", () => {
    expect(CHECKS).toEqual(["npm run lint", "npm run typecheck"]);
    for (const command of CHECKS) {
      const script = command.replace(/^npm run /, "");
      expect((pkg.scripts as Record<string, string>)[script], `${command} must exist in package.json`).toBeTruthy();
    }
  });

  it("nothing slow: no test suite, no build, no e2e (those stay with CI)", () => {
    expect(CHECKS.join(" ")).not.toMatch(/e2e|validate|vitest|playwright|build|npm test/);
  });
});

describe("running it", () => {
  const quiet = () => ({ log: vi.fn(), error: vi.fn() });

  it("runs every check, in order, and lets the push through when they pass", () => {
    const spawn = vi.fn(() => ({ status: 0 }));

    expect(runChecks(PUSH, { spawn, out: quiet() })).toBe(0);

    expect(spawn.mock.calls.map((c: unknown[]) => c[0])).toEqual(CHECKS);
  });

  it("a failing check stops the push with that check's status, and says which one", () => {
    const spawn = vi.fn((command: string) => ({ status: command === CHECKS[0] ? 2 : 0 }));
    const out = quiet();

    expect(runChecks(PUSH, { spawn, out })).toBe(2);

    expect(spawn).toHaveBeenCalledTimes(1); // the second check never ran: no point in a second failure
    expect(out.error.mock.calls[0][0]).toContain(CHECKS[0]);
    expect(out.error.mock.calls[0][0]).toContain("--no-verify");
  });

  it("a check killed by a signal still stops the push", () => {
    const spawn = vi.fn(() => ({ status: null }));

    expect(runChecks(PUSH, { spawn, out: quiet() })).toBe(1);
  });

  it("a push that only deletes refs runs nothing at all", () => {
    const spawn = vi.fn(() => ({ status: 1 })); // would fail the push if it were ever called

    expect(runChecks(DELETE, { spawn, out: quiet() })).toBe(0);

    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("how it is wired", () => {
  const sh = (args: string[], cwd = repoRoot) => spawnSync("git", args, { cwd, encoding: "utf8" });

  it("the hook file is a shell shim that hands git's stdin to the script, and is executable in git", () => {
    const hook = readFileSync(join(repoRoot, ".githooks/pre-push"), "utf8");
    expect(hook.startsWith("#!/bin/sh\n")).toBe(true);
    expect(hook).toContain('exec node scripts/pre-push.mjs "$@"');
    // Windows ignores the mode, but a Mac or Linux checkout needs it to run the hook at all.
    expect(sh(["ls-files", "-s", ".githooks/pre-push"]).stdout).toMatch(/^100755 /);
  });

  it("`npm install` runs the installer", () => {
    expect((pkg.scripts as Record<string, string>).prepare).toBe("node scripts/install-hooks.mjs");
    expect(existsSync(join(repoRoot, "scripts/install-hooks.mjs"))).toBe(true);
  });

  describe("the installer", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    });
    const scratch = () => {
      const d = mkdtempSync(join(tmpdir(), "rcam-hooks-"));
      dirs.push(d);
      return d;
    };
    const install = (cwd: string) =>
      spawnSync("node", [join(repoRoot, "scripts/install-hooks.mjs")], { cwd, encoding: "utf8" });

    it("outside a git checkout (a Vercel build, a tarball) it does nothing and never fails the install", () => {
      const dir = scratch();
      mkdirSync(join(dir, ".githooks"));

      const run = install(dir);

      expect(run.status).toBe(0);
      expect(run.stdout).toBe("");
    });

    it("from a folder inside someone else's repository, it leaves that repository alone", () => {
      const outer = scratch();
      expect(sh(["init", "-q"], outer).status).toBe(0);
      const inner = join(outer, "sub");
      mkdirSync(join(inner, ".githooks"), { recursive: true }); // a .githooks, but no .git of its own

      const run = install(inner);

      expect(run.status).toBe(0);
      expect(run.stdout).toBe("");
      expect(sh(["config", "--get", "core.hooksPath"], outer).stdout.trim()).toBe("");
    });

    it("in a checkout it points git at .githooks, once", () => {
      const dir = scratch();
      expect(sh(["init", "-q"], dir).status).toBe(0);
      mkdirSync(join(dir, ".githooks"));
      expect(sh(["config", "--get", "core.hooksPath"], dir).stdout.trim(), "control: not set yet").toBe("");

      const first = install(dir);
      const second = install(dir);

      expect(first.status).toBe(0);
      expect(first.stdout).toContain("pre-push check enabled");
      expect(sh(["config", "--get", "core.hooksPath"], dir).stdout.trim()).toBe(".githooks");
      expect(second.stdout, "already set: say nothing the second time").toBe("");
    });
  });
});
