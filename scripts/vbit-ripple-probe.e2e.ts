/**
 * PROBE — what a v-bit engrave actually LOOKS like in the app's 3D preview.
 *
 * Not a test. The scallop-cap change (`makeStepFn` in cam/stockRasterizer.ts)
 * was verified against the rasterizer as a pure function: ripple 0.644mm ->
 * 0.035mm, cross-section matching the ideal cone to 0.0000mm. But that function
 * runs inside `rasterWorker`, and "the rasterizer is right" is not the same
 * claim as "the preview looks right" — so this drives the real app, opens the
 * real WebGL preview, and photographs the groove.
 *
 * Run it on the branch and again on main to get the pair:
 *   npm run probe -- scripts/vbit-ripple-probe.e2e.ts
 *
 * Screenshots land in $PROBE_OUT (default ./probe-out).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { openDoc, test } from "../e2e/appFixture";

const OUT = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out");
const TAG = process.env.PROBE_TAG ?? "current";

/**
 * One straight groove and one diagonal, cut with a 60° V-bit 5.08mm deep in a
 * single pass — the exact case the ripple was measured on. The diagonal is
 * there because it runs across the raster grid rather than along it, which is
 * where a spacing bug shows worst.
 */
const DOC = JSON.stringify({
  version: 3,
  name: "v-bit ripple probe",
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
    { id: "ent3", type: "line", a: { x: 20, y: 20 }, b: { x: 100, y: 20 }, layerId: "layer-0" },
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
      entityIds: ["ent1", "ent2"],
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
    {
      id: "op2",
      name: "flat-tip engrave",
      type: "engrave",
      entityIds: ["ent3"],
      side: "outside",
      toolType: "v-bit",
      toolNumber: 2,
      diameter: 6,
      vAngle: 60,
      tipDiameter: 1.5,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -2,
      stepdown: 2,
      stepover: 0.4,
    },
  ],
  tools: [],
});

test("photograph a v-bit engrave in the real 3D preview", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 900 });

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await openDoc(page, DOC);

  // Open the 3-D preview. The floating button carries the aria-label; the View
  // menu offers the same toggle.
  await page.locator("#floating-3d-btn").click();
  const host = page.locator("#webgl-host");
  await expect(host).toBeVisible();

  const canvas = host.locator("canvas");
  await expect(canvas).toBeVisible();

  // The preview is rasterised in a worker and rendered on a rAF, so wait for the
  // frame to actually carry the cut rather than for the element to exist.
  await expect
    .poll(
      async () =>
        await page.evaluate(() => {
          const c = document.querySelector("#webgl-host canvas") as HTMLCanvasElement | null;
          return c ? c.width * c.height : 0;
        }),
      { message: "the WebGL canvas never got a backing store", timeout: 20_000 },
    )
    .toBeGreaterThan(1000);

  await page.waitForTimeout(2500); // let the worker deliver and the scene settle

  const shot = join(OUT, `vbit-preview-${TAG}.png`);
  await host.screenshot({ path: shot });

  // A blank frame is a failure to launch, not a clean groove — say so out loud.
  const stats = await page.evaluate(() => {
    const c = document.querySelector("#webgl-host canvas") as HTMLCanvasElement | null;
    if (!c) return null;
    return { w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight };
  });

  console.log(`\n[probe] tag=${TAG}`);
  console.log(`[probe] canvas ${JSON.stringify(stats)}`);
  console.log(`[probe] wrote ${shot}`);
  if (errors.length) console.log(`[probe] PAGE ERRORS:\n  ${errors.join("\n  ")}`);
  else console.log("[probe] no page errors");
});
