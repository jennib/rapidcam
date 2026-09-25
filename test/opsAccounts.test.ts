import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * ops/ACCOUNTS.md records account names and IDs. Two promises in its header,
 * pinned here: it is never published, and it never holds a secret VALUE.
 *
 * Published means `docs/` (every *.md there is served at rapidcam.app/docs/ by
 * aiDocsPlugin in vite.config.ts) or `public/` (the website itself).
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const accounts = join(repoRoot, "ops", "ACCOUNTS.md");

test("the accounts record lives in ops/, and no copy sits anywhere published", () => {
  expect(existsSync(accounts)).toBe(true);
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

test("the accounts record holds IDs, never a secret value", () => {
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
