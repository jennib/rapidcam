import { expect, test } from "@playwright/test";

/**
 * The 3-D preview survives losing its GPU context.
 *
 * Reproduces the failure reported from a Lenovo TB375FC: the preview became a
 * blank rectangle partway through a simulation, while audio and the rest of the
 * UI kept working, and never came back.
 *
 * What this test does and does not reproduce, because the difference matters:
 *
 *  - It DOES reproduce the failure the user sees. `WEBGL_lose_context` tears the
 *    context down through the same path a driver does, and the page receives the
 *    identical `webglcontextlost` event and the identical "every GL object you
 *    held is now invalid" state. Before the fix, the canvas stays blank from here
 *    on — that is the reported bug, in a real browser.
 *
 *  - It does NOT reproduce the driver's *decision* to drop the context. That is
 *    device-specific (a Mali GPU under memory pressure at 144 Hz) and a desktop
 *    GPU with headroom will not make it. The allocation churn that provoked it is
 *    measured separately, in the unit test that pins zero reallocations across
 *    twenty animation frames.
 *
 *  - `loseContext()` does not auto-restore, so the test calls `restoreContext()`
 *    where the browser would make its own attempt. The browser only makes that
 *    attempt when the lost event was cancelled, which is asserted in the unit
 *    test; what is checked here is the half a unit test cannot see — that the
 *    preview rebuilds real GPU objects and draws real pixels again afterwards.
 */

declare global {
  interface Window {
    __preview?: { isContextLost: boolean };
    __mountPreview?: (opts?: Record<string, unknown>) => boolean;
    __frameMean?: () => number;
    __killContext?: () => boolean;
    __restoreContext?: () => void;
    __lostSeen?: boolean;
    __restoredSeen?: boolean;
  }
}

test("the 3-D preview goes blank when the GPU context is lost, and comes back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  const mounted = await page.evaluate(() => window.__mountPreview?.() === true);
  const mountErr = await page.evaluate(() => window.__err ?? "");
  expect(mountErr, "the preview must mount without throwing").toBe("");
  expect(mounted).toBe(true);

  // Positive control. A probe that reads the drawing buffer at the wrong moment
  // reports every frame as blank and would "prove" the bug on a healthy canvas,
  // so nothing below is worth anything until a live preview measures non-blank.
  const healthy = await page.evaluate(() => window.__frameMean?.() ?? -1);
  expect(healthy, "a mounted preview must draw a non-blank frame").toBeGreaterThan(5);

  // --- the reported failure ------------------------------------------------
  const killed = await page.evaluate(() => window.__killContext?.() === true);
  expect(killed, "WEBGL_lose_context must be available to drive this").toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lostSeen === true)).toBe(true);
  expect(await page.evaluate(() => window.__preview?.isContextLost)).toBe(true);

  const blank = await page.evaluate(() => window.__frameMean?.() ?? -1);
  expect(blank, "a lost context draws nothing — this is the reported symptom").toBeLessThan(
    healthy * 0.25,
  );

  // --- and the recovery ----------------------------------------------------
  await page.evaluate(() => window.__restoreContext?.());
  await expect.poll(() => page.evaluate(() => window.__restoredSeen === true)).toBe(true);
  expect(await page.evaluate(() => window.__preview?.isContextLost)).toBe(false);

  const recovered = await page.evaluate(() => window.__frameMean?.() ?? -1);
  // Back to a real frame: every program, buffer and texture behind these pixels
  // was rebuilt, since none of the originals survived the loss.
  expect(recovered, "the preview must draw again after the context is restored").toBeGreaterThan(
    healthy * 0.75,
  );
});
