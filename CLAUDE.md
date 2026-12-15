# Working in this repo

## Running the tests — read this before you debug a failure

**This machine reports 12 logical cores and cannot feed them.** Every unit test
here is CAM work (rasterising, posting real designs, gzipping), and every e2e
worker is a Chromium driving a WebGL app against one shared Vite dev server. Run
either suite uncapped and it fails on the clock, not on the code.

Measured on an idle machine, 2026-08-29:

| | uncapped | capped |
|---|---|---|
| `vitest run` | 4–5 failures per run, **all timeouts**, different files each time | whole suite green |
| `playwright test` | **58 failures**, all `page.goto: Test timeout` | whole suite green |

Deliberately no test counts above. They were here, they drifted — the table said
316 files / 3101 tests long after the suite passed 340 — and a reader who sees a
bigger number then has to work out whether the doc is stale or their run is
wrong. Nothing decides on the count; the *comparison* is the evidence. Don't add
one back.

The caps are in the configs, with the evidence in the comments —
`maxWorkers: 4` in [vite.config.ts](vite.config.ts), `workers: 2` in
[playwright.config.ts](playwright.config.ts). **Do not raise them, and do not
override them on the command line.** Raising `testTimeout` was the previous
answer to this same symptom, twice; it only moves the threshold, and a timeout
that no longer means "this hung" is worth nothing.

### The rule that saves the most time

**A timeout failure here is load until proven otherwise. Do not read the code
first.**

1. `npm run doctor` — it samples repo processes by CPU *rate* and names anything
   burning the machine. `npm run doctor -- --kill` clears them.
2. Re-run just the failing file. If it passes alone, it was load.
3. Still failing? Re-run the suite with `--no-file-parallelism` (~6 min). Green
   there and red in parallel is load, full stop — that is the controlled
   comparison, and it is cheap next to debugging a bug that isn't there.

Only after that is it worth suspecting the diff. Hours have gone into chasing
"failures" that were four workers fighting over one box.

### Do not run things concurrently

- Never start a second suite, a build, or a `validate` while one is running. An
  **interrupted tool call may already have started its command** — a stray
  `npm run validate` has made the e2e suite flaky and slow more than once, and
  `doctor` does not catch that.
- Don't leave a `vite` dev server running during a suite. One left up for a
  driving session was later found burning 1.5 cores; it starves the tests and
  the failures look like real ones.
- Kill what you start. A hand-started `tsx mcp/server.ts` whose parent is
  `cmd.exe` has no client to exit with and will outlive the session.

## The desktop app

`electron/` wraps the unchanged web build in Electron — see
[electron/README.md](electron/README.md) for what is verified and what is not.
Two things to know before touching it:

- **Bumping Electron can strand Mac users.** A new major may raise the macOS
  floor; `test/desktopBuild.test.ts` fails on an Electron major it has no floor
  for, on purpose. Look the floor up, add the row — never just delete the check.
- **Kill what you launch.** A test launch leaves `electron.exe` (dev) or
  `RapidCAM.exe` (packaged) running, and `doctor` does not look for either.

## Deploying: `main` is staging

Merging to `main` does **not** ship to users. Vercel deploys:

| branch | where | who sees it |
|---|---|---|
| `main` | next.rapidcam.app (staging, `noindex`) | you |
| `production` | rapidcam.app | everyone |
| any other branch | a Vercel preview URL | whoever has the link |

To ship: drive staging, then `npm run promote` to see what would go out, and
`npm run promote -- --yes` to push it. Without `--yes` nothing is pushed: from
PowerShell the `--` is dropped and npm swallows the flags, which once turned a
`--dry-run` into a real push (the script now reads what npm swallowed too). It fast-forwards `production` to `origin/main`, and refuses unless that
exact commit's CI *push* run passed. It never force-pushes and never moves
production backwards. **Roll back with Vercel's Instant Rollback**, not git.

- A hotfix straight to `production` must be merged back into `main` before the
  next promote. The script refuses until it is.
- Staging talks to the **production** hub (Supabase) with the real account.
  Designs saved from staging are real.
- **A preview or deployment URL (`*.vercel.app`) cannot save to rcamhub.** Sign-in
  only works from the origins registered on the hub's OAuth client
  (`SIGN_IN_ORIGINS` in [src/io/hubAuth.ts](src/io/hubAuth.ts)); anywhere else
  Supabase answers `invalid redirect_uri`. The Save dialog says so. Test saving
  at `next.rapidcam.app`, not at a preview.
- Desktop releases build from tags and the format mirror publishes from `main`.
  Neither goes through `production`.

**Everything reaches `main` through a pull request.** CI runs e2e on pull requests
only ([ci.yml](.github/workflows/ci.yml)), so a direct push to `main` is the one way to
land a change no browser test has seen: nine did, in four days, and one turned
`Type check & build` red over a type error. A `pre-push` hook
([.githooks/pre-push](.githooks/pre-push), wired by `npm install`) is the net under that
rule. It runs lint and both type checks, seconds, and nothing else: not
`npm run validate`, never e2e, because a gate people wait minutes for is a gate they
bypass. Don't push with `--no-verify`. `test/prePushHook.test.ts` holds what the hook
checks and when it stays out of the way.

**Accounts, sign-ins, IDs and what expires** (GitHub, Vercel, Supabase,
PostHog, Microsoft Partner Center/Entra): `ops/ACCOUNTS.md`, a **local file, not
in git** — this repo is public. It is gitignored; the copy lives on the
maintainer's machine. IDs only, never secret values, and never under `docs/` or
`public/`; `test/opsAccounts.test.ts` holds all three lines.

## Verification commands

- `npm run validate` — doctor + biome lint + `tsc --noEmit` + vitest + build.
  This is the pre-push gate; `tsc` and lint are part of it, and vitest does not
  typecheck.
- `npm run test:e2e` — Playwright. Not included in `validate`; run it separately
  when a change touches the UI or the toolpath surfaces.
- `npm run validate:all` — both, in sequence. Slow; prefer running them apart so
  a failure is attributable.

## When you change a persisted `.rcam` field

Every `$defs` in the schema is `additionalProperties: false`, so a new persisted
field loads fine and then breaks the app's own validators. Update all four:
[public/schema/rcam-v3.schema.json](public/schema/rcam-v3.schema.json),
[docs/rcam-format-v3.md](docs/rcam-format-v3.md), `public/llms.txt` if it
mentions the field, and the kitchen-sink case in
[test/rcam-schema.test.ts](test/rcam-schema.test.ts) — a shape that never
appears there has no drift guard.

## The public format mirror

The `.rcam` format is open-sourced by **mirror-publish**, not by moving the
format elsewhere. This repo stays the single source of truth; after CI passes on
`main`, `.github/workflows/publish-format.yml` runs
`scripts/stage-format-publish.ts`, which assembles the schema, authoring guide,
examples, `llms.txt`, and merge driver into the public
[`jennib/rcamhub-rcam-format`](https://github.com/jennib/rcamhub-rcam-format)
repo (CC0-1.0 for the data, MIT for the code). You never edit that repo — it is
derived and overwritten by the next publish.

- `format-mirror/` holds the mirror's **own** files (README, LICENSE,
  CODE_OF_CONDUCT, SECURITY, `scripts/check.mjs`) and is copied verbatim by the
  staging script. It is not the source of truth — the source is
  `public/schema/`, `docs/`, `examples/`, and `public/llms.txt`.
- The one transformation the staging script makes is rewriting the guide's
  `public/schema/` links to `schema/` (the mirror layout).
  `test/stage-format-publish.test.ts` pins this; a new `public/schema` reference
  in the guide trips the rewrite check.
- A format change is just the checklist above plus `npm run validate`; the
  publish is automatic. The mirror intentionally has no CI workflow — its
  `scripts/check.mjs` is a manual self-check.

## A note on claims

Prose asserting a safety property is a TODO until a test drives it. A comment
here once said a stale region reference "fails to resolve, never a silent
miscut"; it was written into the format guide and the schema too, and it was
false in both — the reference silently re-pointed at a different letter and cut
it. Write the failing test first, then the sentence.
