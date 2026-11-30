import { expect, test } from "@playwright/test";

/**
 * The 3-D preview must draw a full-size sheet in Firefox.
 *
 * A 48 x 98 in sheet at the app's 0.5 mm grid is 2,439 x 4,979 cells. One vertex
 * per cell made a 71-million-index mesh, and Firefox refuses any draw over 30
 * million indices ("webgl.max-vert-ids-per-draw"): the surface was never drawn,
 * so every cut on a big sheet was invisible there — while Chromium, which has no
 * such limit, showed them all. The user works in Firefox; that is why this spec
 * is on the Firefox list in playwright.config.ts.
 *
 * Baseline-free: the same sheet with one engraved line and uncut, compared pixel
 * by pixel. A surface that is not drawn changes nothing.
 */
declare global {
  interface Window {
    __harnessReady?: boolean;
    __err?: string;
    __renderPreview?: (opts?: Record<string, unknown>) => boolean;
    __px?: Uint8ClampedArray | null;
  }
}

test("a full 48 x 98 in sheet draws its cuts", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  const r = await page.evaluate(() => {
    const w = window;
    // The app's own grid at this size: 2 cells/mm (MIN_RES in stockRasterizer).
    const sheet = { stockW: 1219.2, stockH: 2489.2, stockT: 19.05, RES: 2 };
    w.__renderPreview?.({ ...sheet, thinGroove: true });
    const A = w.__px?.slice();
    const errA = w.__err;
    w.__renderPreview?.({ ...sheet, noCuts: true });
    const B = w.__px;
    if (!A || !B || errA || w.__err) return { error: errA || w.__err || "no frame" };
    const width = 640;
    let n = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < A.length; i += 4) {
      const d =
        Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]);
      if (d <= 30) continue;
      n++;
      const px = (i / 4) % width;
      lo = Math.min(lo, px);
      hi = Math.max(hi, px);
    }
    return { n, spanX: n ? hi - lo : 0 };
  });
  expect(r, JSON.stringify(r)).not.toHaveProperty("error");
  console.log(`large sheet: ${JSON.stringify(r)}`);
  // The groove runs the board's length, which crosses most of the frame.
  expect(r.spanX, "the groove must be drawn along the board").toBeGreaterThan(250);
  expect(r.n, "the groove must be drawn as a line").toBeGreaterThan(500);
});
