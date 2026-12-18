import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
// vitest's defineConfig is vite's plus the `test` block below; vite itself reads
// the result unchanged and ignores that key.
import { configDefaults, defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };
import { assembleLlmsFull } from "./scripts/llmsFull.ts";
import { pluginRuntimePlugin } from "./scripts/pluginRuntime.ts";

const repoRoot = dirname(fileURLToPath(import.meta.url));

/**
 * /llms-full.txt — the llms.txt convention's single-fetch variant: the index
 * plus every document it links, inlined into one plain-text file. Field
 * testing showed some AI fetch tools may only open URLs the user handed them
 * (no second hop to links found in a fetched page); this one URL carries the
 * whole authoring contract. Exported for the tripwire test.
 */
export function llmsFullText(): string {
  const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
  return assembleLlmsFull({
    llmsTxt: read("public/llms.txt"),
    formatGuide: read("docs/rcam-format-v3.md"),
    schema: read("public/schema/rcam-v3.schema.json"),
    aiGuide: read("docs/ai-integration.md"),
    versionControl: read("docs/version-control.md"),
  });
}

/**
 * Publishes the .rcam authoring contract for external tools (including LLMs)
 * at stable URLs, next to the schema already served from public/schema:
 *
 *   /docs/<name>.md           ← docs/<name>.md (format guide, AI guide, …)
 *   /examples/index.json      ← generated list of bundled examples
 *   /examples/<name>.rcam     ← examples/<name>.rcam
 *
 * The repo files stay the single source of truth; this plugin serves them in
 * dev and emits them into dist/ on build, so nothing can drift.
 */
function aiDocsPlugin(): Plugin {
  function entries(): { route: string; type: string; body: () => Buffer }[] {
    const examples = readdirSync("examples")
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    const docs = readdirSync("docs")
      .filter((f) => f.endsWith(".md"))
      .sort();
    return [
      ...docs.map((f) => ({
        route: `/docs/${f}`,
        type: "text/markdown; charset=utf-8",
        body: () => readFileSync(join("docs", f)),
      })),
      {
        route: "/llms-full.txt",
        type: "text/plain; charset=utf-8",
        body: () => Buffer.from(llmsFullText()),
      },
      {
        route: "/examples/index.json",
        type: "application/json",
        body: () => Buffer.from(JSON.stringify(examples, null, 2)),
      },
      ...examples.map((f) => ({
        route: `/examples/${f}`,
        type: "application/json",
        body: () => readFileSync(join("examples", f)),
      })),
    ];
  }
  return {
    name: "rcam-ai-docs",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        // A query string means it's Vite's own module request for the same path
        // (the app imports examples/*.rcam via `?raw` glob) — leave those alone
        // and serve only bare document fetches.
        if (url.includes("?")) return next();
        const hit = entries().find((e) => e.route === url);
        if (!hit) return next();
        res.setHeader("Content-Type", hit.type);
        res.end(hit.body());
      });
    },
    generateBundle() {
      for (const e of entries()) {
        this.emitFile({ type: "asset", fileName: e.route.slice(1), source: e.body() });
      }
    },
  };
}

export default defineConfig({
  root: ".",
  plugins: [aiDocsPlugin(), pluginRuntimePlugin()],
  // The version the About dialog shows, taken from package.json so the two
  // cannot disagree. It was typed out by hand there, which meant a release
  // silently shipped the previous number unless someone remembered a file with
  // no other reason to be opened.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: "es2022",
    outDir: "dist",
    /**
     * No source maps in the deployed build. A `.map` carries the original source of
     * every module (about 340 app files here), and it is public: Vercel serves all of
     * `dist/`. Nothing in the deploy path needs one, and the desktop installer already
     * leaves `*.map` out.
     *
     * `RCAM_SOURCEMAP=1 npm run build` writes them for local analysis, such as the
     * chunk attribution quoted above, which needs them. Nothing in the repo's scripts
     * sets it. test/webBuildSourcemaps.test.ts holds this default.
     */
    sourcemap: process.env.RCAM_SOURCEMAP === "1",
    /**
     * Set just above the current main chunk so real growth still warns, rather
     * than silenced outright. A limit that fires on every build is not a
     * warning — it is noise people learn to scroll past — so the number is
     * re-baselined against a MEASUREMENT each time, never just raised.
     *
     * It counts UNCOMPRESSED bytes, and what crosses the wire is far less.
     * Measured on a production build served by `vite preview`, browser cache
     * disabled, server warmed, via scripts/load-probe.e2e.ts:
     *
     *                    chunk    transferred   TTI unthr / fast4G / slow4G
     *   2026-08 baseline ~1044kB     ~295kB      306ms /  591ms / 1,279ms
     *   2026-09-08       ~1526kB      494kB      323ms /  898ms / 1,728ms
     *
     * Growth is real — that is the tripwire working — but 1.7s to interactive
     * on slow 4G is not a user-visible problem, and code-splitting is not the
     * lever it looks like: attributing the chunk through its sourcemap puts
     * ~82% of it in FIRST-PARTY code (src/ui 939kB, src/cam 905kB, src/model
     * 374kB, src/tools 330kB). The only sizeable dependencies are opentype.js
     * (516kB), needed the moment any text renders — and the featured example
     * has text — and clipper2-ts (217kB), needed as soon as anyone makes a
     * toolpath. Splitting either buys ~0.2-0.3s on slow 4G for real complexity
     * in the load path.
     *
     * THE LINE, so it is a decision and not a drift: at roughly +50% again
     * (~2300kB / ~750kB transferred) slow-4G TTI lands near 2.5s, and that is
     * the point to split rather than re-baseline. Re-measure with the probe
     * before acting on this warning either way.
     */
    chunkSizeWarningLimit: 1600,
  },
  test: {
    /**
     * Vitest's 5s default is sized for tests that do almost no work. This suite
     * is CAM: a single test legitimately generates ~290k G-code moves into a
     * ~9MB string, and several gzip or rasterise real designs. Those run in
     * ~1-2.4s alone, which looks safe and is not — the files run in parallel
     * worker processes, so on a loaded machine (or a slower CI runner) each gets
     * a fraction of the CPU and memory, and a ~1s test on a 5s budget only needs
     * a 5x slowdown to fail. That is not a flake to retry: a test whose result
     * depends on what else is running is a benchmark with an assertion on it.
     *
     * 30s restores real headroom (~12-40x) across the suite. It costs nothing
     * on a passing run — a timeout only elapses when something is already wrong
     * — and still catches the hangs it exists for: a stack overflow or infinite
     * loop throws or spins immediately, it does not finish in 29 seconds. A few
     * specs that emit full relief programs or render the image-backed CAM dialog
     * carry their own 60s override in-file, because under parallel load those
     * have exceeded 30s.
     */
    testTimeout: 30_000,
    /**
     * Cap the worker pool well below the core count.
     *
     * Vitest sizes the pool from logical cores (12 here), and every worker is a
     * CAM test rasterising or posting a real design — memory-hungry, not just
     * CPU-hungry. Left uncapped on this machine the suite fails 4-5 tests per
     * run on TIMEOUTS ALONE, reproducibly and in different files each time
     * (adaptive clearing, relief lint, STL relief, a properties-bar refresh),
     * while `--no-file-parallelism` passes the whole suite. Measured on an idle
     * machine, twice, before setting this: the failures are load, not logic.
     * (No test count here on purpose: it drifts, and CLAUDE.md keeps them out.)
     *
     * Raising `testTimeout` was the previous answer to the same symptom and it
     * only moved the threshold — the note above explains why a 5s budget was
     * not enough, and 30s stopped being enough too. Giving each worker real CPU
     * is what makes a timeout mean "this hung" again, which is the only thing a
     * timeout is useful for.
     *
     * 4 keeps the wall-clock near the uncapped run; fully serial costs ~6min.
     */
    maxWorkers: 4,
    /**
     * Keep vitest out of `.claude/`. The Claude desktop app creates its
     * worktrees INSIDE the repo, at `.claude/worktrees/<name>/`, and each one
     * holds a full checkout — its own `test/`. Vitest's default `exclude` only
     * skips `node_modules` and `.git`, so it descended into them: measured
     * 2026-10-04, 477 test files became 954 and a ~196s run became ~343s.
     *
     * Slower is the lesser harm. A test copy in a worktree reads the REPO
     * ROOT's files through cwd-relative paths while importing its OWN modules,
     * so it fails for a reason that has nothing to do with the change under
     * test: `test/lintI18n.test.ts` read `src/cam/lint.ts` from the main tree,
     * found a lint key that exists only there, then looked it up in the
     * worktree's locale dictionaries, which lack it. The main tree's own copy of
     * that test passed.
     *
     * Root-relative, naming the one directory the app uses. Checked from INSIDE
     * a worktree too (where `.claude` is an ancestor of the root, which is where
     * an exclude like this could plausibly swallow everything): that tree's own
     * test files are all still found, and a copy nested under its `.claude/` is
     * not. An any-depth `**` + `/.claude/**` behaved the same there, so nothing
     * rides on the choice; this one is simply the narrower.
     *
     * biome, tsc and playwright already skip it (biome via .gitignore's
     * `.claude/*`, tsc and playwright through explicit include / testDir);
     * test/vitestExcludesWorktrees.test.ts holds this line.
     */
    exclude: [...configDefaults.exclude, ".claude/**"],
    /**
     * Two ways of making this suite faster have been measured here. Neither is
     * in force; both are written down so the next person does not re-run the
     * experiment blind.
     *
     * `isolate: false` — REJECTED, and not on speed. It reaches ~60s against a
     * ~130s baseline, but it is not a faster run of the same suite, it is a
     * different suite: two runs failed DIFFERENT files (propertiesBarFontStyle
     * plus two others, then collectClosedLoopsDrift) and the wall-clock swung
     * 60s to 116s, because sharing one module registry across ~400 files leaks
     * state between them. A result that depends on what else ran is the thing
     * the cap above exists to prevent. Do not trade it back for 30 seconds.
     *
     * `pool: "threads"` — INCONCLUSIVE on this machine, which is the finding.
     * Threads reliably cut the per-file overhead (`import` and `environment`,
     * the phases that dominate a ~400-file run) and just as reliably raised
     * `tests`, since four threads share one process heap on a 16GB box. Net
     * wall-clock, whole suite green every time, 2026-09-13:
     *
     *                       forks          threads
     *     session 1      185s, 134s      94s, 119s   → threads wins
     *     after reboot   173s, 116s     140s, 167s   → threads loses
     *
     * The spread WITHIN each pool (116-185s for forks) is wider than the gap
     * between them, and the two sessions disagree about the sign. At n=4 this
     * box cannot resolve a ~20% difference, so there is nothing here to act on
     * — and a min-of-2 in either direction is how you would talk yourself into
     * believing otherwise. If this is revisited, settle it with many more runs
     * on a quiet machine, not with a pair.
     *
     * Note that `doctor` cannot see the usual culprit: it samples repo-owned JS
     * runtimes, so an IDE, a language server or a browser — which is what moved
     * these numbers — is invisible to it.
     */
    /**
     * Makes the suite's `fetch` deterministic offline: serves the .rcam schema so
     * `loadSchemaValidator` returns a real validator instead of `null`, and
     * answers the bundled-font requests instead of dialling localhost:3000.
     */
    setupFiles: ["./test/setup/offlineFetch.ts"],
  },
});
