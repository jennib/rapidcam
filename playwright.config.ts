import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright E2E config. Specs live in e2e/ and are named *.e2e.ts so vitest's
 * default {test,spec} glob never picks them up. Playwright starts the Vite dev
 * server itself (reusing an already-running one locally).
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  /**
   * Two browsers at a time, not the default ~half the cores.
   *
   * Every worker is a Chromium driving a WebGL CAM app against one shared Vite
   * dev server. Uncapped on a 12-logical-core dev box that starved the server
   * itself: a run right after `npm run validate` produced 58 failures, all of
   * them `page.goto: Test timeout` rather than any assertion — the specs never
   * reached the page. A suite whose result depends on what else is running is a
   * benchmark with an assertion on it (see vite.config.ts, where the unit
   * suite's worker cap carries the same reasoning and the same evidence).
   */
  workers: 2,
  forbidOnly: !!process.env.CI,
  // Cap the whole run so a hung dev server / stuck spec fails CI in minutes
  // instead of blocking the pipeline until the outer job timeout. Raised with
  // the worker cap above: fewer workers is a longer wall-clock, and the point of
  // this timeout is to catch a HANG, not to police how long honest work takes.
  globalTimeout: 25 * 60_000,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "list" : "html",
  use: {
    // 127.0.0.1, not "localhost". "localhost" resolves to both ::1 and
    // 127.0.0.1 while Vite listens on IPv4 only, so the family a given client
    // picks decides whether it connects. Pinning the literal address takes name
    // resolution out of the picture. (This was NOT what broke CI — see the
    // teardown note below — but it is one less thing that can.)
    baseURL: "http://127.0.0.1:5173",
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // The LAYOUT specs only, not the suite. Firefox, unlike Chromium, does not
    // widen a wrapping flex column for its extra columns: the tool palette's
    // second column sat under the canvas there, invisible to a Chromium-only run
    // whose "no column overflows the palette" check passed. The user works in
    // Firefox. A whole second browser would double the e2e minutes; these are
    // the specs that measure layout, which is where the engines differ.
    // Plus `plugins`: the plugin sandbox's isolation is enforced by the browser
    // engine itself (opaque-origin iframe, inherited worker CSP), and Chromium
    // and Firefox report those refusals differently.
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        // GitHub's runners have no graphics card, and Firefox refuses WebGL there unless
        // told to use software. It lifts that refusal only: the limits cuts-layer
        // is about stay. The other half is the virtual screen in ci.yml.
        ...(process.env.CI
          ? { launchOptions: { firefoxUserPrefs: { "webgl.force-enabled": true } } }
          : {}),
      },
      testMatch:
        /(tool-palette-sizing|welcome-gallery|welcome-hub-designs|properties-mixed-selection|cuts-layer|cuts-view|toolpath-list|toolpath-list-edit|toolpath-form|design-panel|plugins|post-plugins|tool-import-plugins|selection-commands|bar-buttons|default-origin|part-question)\.e2e\.ts$/,
    },
  ],
  // TEARDOWN ONLY. Never globalSetup — see e2e/freePort.ts.
  //
  // Playwright starts `webServer` BEFORE it runs globalSetup, so a setup hook
  // that frees the port kills the server the run is about to use. Every test
  // then fails with ERR_CONNECTION_REFUSED while the server looks like it
  // started fine, which is exactly how this reached CI: green locally, because
  // the ordering is only exposed once there is something on the port to find.
  globalTeardown: "./e2e/freePort.ts",
  webServer: {
    // Vite invoked directly rather than through `npm run dev`, which buries the
    // server four processes deep (cmd → npm → cmd → vite). Fewer wrappers is
    // not the fix — freePort.ts is — but there is no reason to make the tree
    // deeper than it needs to be.
    command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort",
    url: "http://127.0.0.1:5173",
    // --strictPort matters as much as the command: without it Vite silently
    // moves to 5174 when 5173 is taken, so a leaked server from a previous run
    // leaves the suite testing a DIFFERENT server than the one it just
    // started — which fails in ways that look exactly like flaky tests.
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
