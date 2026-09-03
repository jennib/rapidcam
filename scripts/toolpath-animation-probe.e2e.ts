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
  entities: [
    { id: "ent1", type: "line", a: { x: 20, y: 62 }, b: { x: 100, y: 62 }, layerId: "layer-0" },
    { id: "ent2", type: "line", a: { x: 20, y: 30 }, b: { x: 100, y: 50 }, layerId: "layer-0" },
    { id: "ent3", type: "line", a: { x: 20, y: 55 }, b: { x: 100, y: 55 }, layerId: "layer-0" },
    { id: "ent4", type: "line", a: { x: 20, y: 45 }, b: { x: 100, y: 45 }, layerId: "layer-0" },
    { id: "ent5", type: "line", a: { x: 20, y: 20 }, b: { x: 100, y: 20 }, layerId: "layer-0" },
  ],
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
      entityIds: ["ent1", "ent2", "ent3", "ent4", "ent5"],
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

  // Resume, then exit via the stop button back to the full preview.
  await btn.click();
  await expect(btn).toHaveText("⏸ Pause");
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
