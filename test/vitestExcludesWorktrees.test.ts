import { matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import config from "../vite.config";

/**
 * Guards the `test.exclude` in vite.config.ts that keeps vitest out of `.claude/`.
 *
 * The Claude desktop app makes its worktrees INSIDE the repo, at
 * `.claude/worktrees/<name>/`, each a full checkout with its own `test/`. Vitest's
 * default exclude skips only `node_modules` and `.git`, so without this it ran
 * every worktree's copy of the suite as well: 477 files became 954 and a ~196s run
 * ~343s (2026-10-04). Worse, a copy in a worktree reads the REPO ROOT's files by
 * cwd-relative path while importing its own modules, so it failed over a lint key
 * that existed only in the main tree. Nothing about that failure points at the
 * exclude, which is why it is pinned rather than left to a comment.
 *
 * The patterns are checked with Node's own glob matcher on root-relative paths,
 * which is how vitest applies them. That is a stand-in for vitest's matcher, not
 * the matcher itself; the end-to-end check (a worktree present, `vitest list`
 * reports the same files) was made by hand when this was written.
 */
// No `exclude` in the config means vitest's defaults apply, so model that rather
// than an empty list: the failure should name the missing `.claude/**`, not
// report node_modules as un-excluded when it isn't.
const exclude = config.test?.exclude ?? configDefaults.exclude;
const excluded = (path: string) => exclude.some((pattern) => matchesGlob(path, pattern));

describe("vitest exclude", () => {
  it("skips test files in a worktree under .claude/", () => {
    // The concrete file that failed, and a source-side test, one worktree deep.
    expect(excluded(".claude/worktrees/sad-montalcini-3de9e9/test/lintI18n.test.ts")).toBe(true);
    expect(excluded(".claude/worktrees/objective-carson-a12995/src/cam/gcode.test.ts")).toBe(true);
  });

  it("still finds this repo's own tests", () => {
    for (const path of [
      "test/lintI18n.test.ts",
      "test/vitestExcludesWorktrees.test.ts",
      "src/cam/gcode.test.ts",
      "scripts/doctor.test.ts",
    ]) {
      expect(excluded(path), path).toBe(false);
    }
  });

  it("keeps vitest's own default excludes", () => {
    // Replacing `exclude` instead of extending it would let node_modules and .git
    // back in, so the defaults are compared by value, not assumed.
    for (const pattern of configDefaults.exclude) {
      expect(exclude, pattern).toContain(pattern);
    }
  });
});
