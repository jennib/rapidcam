/**
 * PROBE — does the "Simulate" button actually animate the tool marker?
 *
 * Drives the real app, opens the real 3-D preview, and starts the toolpath
 * animation. The marker itself is WebGL (not DOM), so the observable proofs are:
 *   1. the button flips "▶ Simulate" → "⏸ Pause", which means the whole path
 *      (post → parse → walk → setToolpath → play) ran without throwing, and
 *   2. no page errors, which means the marker shader compiled, linked and drew.
 * A screenshot of the pane lands next to it so the marker can be eyeballed.
 *
 * Run:
 *   npm run probe -- scripts/toolpath-animation-probe.e2e.ts
 *
 * Screenshots land in $PROBE_OUT (default ./probe-out).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { openDoc, test } from "../e2e/appFixture";

const OUT = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out");
const TAG = process.env.PROBE_TAG ?? "current";

/** Several lines engraved with a V-bit — a toolpath with rapids, plunges and cuts. */
// ~30 parallel lines keep the reveal long enough (~20 s at 120 mm/s) that it can't
// finish while the slow CI box is still booting the worker and running assertions.
const LINES = Array.from({ length: 30 }, (_, i) => ({
  id: `ent${i + 1}`,
  type: "line",
  a: { x: 20, y: 2 + i * 2.5 },
  b: { x: 100, y: 2 + i * 2.5 },
  layerId: "layer-0",
}));

const DOC = JSON.stringify({
  version: 3,
  name: "toolpath animation probe",
  canvas: { width: 120, height: 80 },
  displayUnit: "mm",
  stockThickness: 10,
  origin: { x: "left", y: "front", z: "top" },
  groups: [],
  layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
  activeLayerId: "layer-0",
  entities: LINES,
  constraints: [],
  dimensions: [],
  variables: [],
  bindings: [],
  patterns: [],
  operations: [
    {
      id: "op1",
      name: "V engrave",
      type: "engrave",
      entityIds: LINES.map((l) => l.id),
      side: "outside",
      toolType: "v-bit",
      toolNumber: 1,
      diameter: 12,
      vAngle: 60,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -5.08,
      stepdown: 5.08,
      stepover: 0.4,
    },
  ],
  tools: [],
});

test("the Simulate button animates the tool marker without page errors", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 900 });

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await openDoc(page, DOC);

  await page.locator("#floating-3d-btn").click();
  const host = page.locator("#webgl-host");
  await expect(host).toBeVisible();

  // The raster is produced in a worker and drawn on a rAF, so wait for the
  // canvas to get a backing store before starting — the marker needs a surface
  // to be drawn over.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const c = document.querySelector("#webgl-host canvas") as HTMLCanvasElement | null;
          return c ? c.width * c.height : 0;
        }),
      { message: "the WebGL canvas never got a backing store", timeout: 20_000 },
    )
    .toBeGreaterThan(1000);

  const btn = host.locator(".webgl-play-btn");
  await expect(btn).toBeVisible();
  const box = await btn.boundingBox();
  expect(box?.width).toBeGreaterThan(0);

  // Start: the label flip is the one DOM-observable proof the full pipeline ran.
  await btn.click();
  await expect(btn).toHaveText("⏸ Pause");

  // These toolpaths DO cut, so the "remove no material" warning must not appear.
  await expect(host.locator(".webgl-status")).toBeHidden();

  // The scrubber appears so the user can see (and drag) their progress.
  await expect(host.locator(".webgl-scrub")).toBeVisible();

  // The toolpath scope selector lists "All toolpaths" plus each operation.
  const focusSel = host.locator(".webgl-focus-select");
  await expect(focusSel).toBeVisible();
  await expect(focusSel.locator("option")).toHaveCount(2); // All + the one engrave op

  // Pause promptly so the (finite) reveal can't complete under us while we take
  // the screenshot and exercise the remaining controls.
  await btn.click();
  await expect(btn).toHaveText("▶ Resume");

  const shot = join(OUT, `toolpath-animation-${TAG}.png`);
  await host.screenshot({ path: shot });

  // Exercise resume, then pause again so we stop from a stable paused state
  // (a stop while playing could race the reveal finishing and resetting the UI).
  await btn.click();
  await expect(btn).toHaveText("⏸ Pause");
  await btn.click();
  await expect(btn).toHaveText("▶ Resume");

  const stop = host.locator(".webgl-stop-btn");
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(btn).toHaveText("▶ Simulate");
  await expect(stop).toBeHidden();

  console.log(`\n[probe] tag=${TAG}`);
  console.log(`[probe] wrote ${shot}`);
  if (errors.length) {
    console.log(`[probe] PAGE ERRORS:\n  ${errors.join("\n  ")}`);
    expect(errors).toEqual([]);
  } else {
    console.log("[probe] no page errors");
  }
});
