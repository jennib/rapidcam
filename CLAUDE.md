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

## A note on claims

Prose asserting a safety property is a TODO until a test drives it. A comment
here once said a stale region reference "fails to resolve, never a silent
miscut"; it was written into the format guide and the schema too, and it was
false in both — the reference silently re-pointed at a different letter and cut
it. Write the failing test first, then the sentence.
