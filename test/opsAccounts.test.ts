import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * ops/ACCOUNTS.md records account names and IDs. This repository is public, so
 * the file lives only on the maintainer's machine: gitignored, never tracked.
 * Pinned here: it stays out of git, no copy sits anywhere published, and the
 * local copy, where there is one, never holds a secret VALUE.
 *
 * Published means the repository itself, `docs/` (every *.md there is served at
 * rapidcam.app/docs/ by aiDocsPlugin in vite.config.ts) or `public/` (the
 * website itself).
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const accounts = join(repoRoot, "ops", "ACCOUNTS.md");

test("the accounts record is gitignored and not tracked", () => {
  const ignore = readFileSync(join(repoRoot, ".gitignore"), "utf8");
  expect(ignore.split(/\r?\n/)).toContain("/ops/ACCOUNTS.md");
  const tracked = execFileSync("git", ["ls-files", "--", "ops"], { cwd: repoRoot, encoding: "utf8" });
  expect(tracked.split(/\r?\n/).filter((n) => /accounts/i.test(n))).toEqual([]);
});

test("no copy of the accounts record sits anywhere published", () => {
  for (const dir of ["docs", "public"]) {
    const names = readdirSync(join(repoRoot, dir), { recursive: true }).map(String);
    expect(
      names.filter((n) => /accounts/i.test(n)),
      `${dir}/`,
    ).toEqual([]);
  }
  // And the docs route still reads docs/ only — if it ever reads the repo
  // root or ops/, the check above stops meaning anything.
  const vite = readFileSync(join(repoRoot, "vite.config.ts"), "utf8");
  expect(vite).toContain('readdirSync("docs")');
  expect(vite).not.toMatch(/readdirSync\("(\.|ops)"\)/);
});

// Only the maintainer's machine has the file; CI and a fresh clone skip this.
test.skipIf(!existsSync(accounts))("the local accounts record holds IDs, never a secret value", () => {
  const text = readFileSync(accounts, "utf8");
  // Microsoft Entra client secret: three chars, a digit, "Q~", then ~34 more.
  expect(text).not.toMatch(/[A-Za-z0-9_.-]{3}\dQ~[A-Za-z0-9_.~-]{30,}/);
  // GitHub tokens (classic and fine-grained).
  expect(text).not.toMatch(/\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/);
  // Supabase service-role / anon keys are JWTs.
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./);
  // PostHog project keys.
  expect(text).not.toMatch(/phc_[A-Za-z0-9]{20,}/);
});
