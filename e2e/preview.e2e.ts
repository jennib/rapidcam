import { expect, test } from "@playwright/test";

/**
 * 3D-preview wall-quality regression guard.
 *
 * Renders the real WebGL height-map preview (src/cam/webglPreview.ts) against a
 * synthetic worst-case pocket whose vertical walls run diagonally to the raster
 * grid — the exact case that used to stair-step ("crenellate") into a bright
 * zipper. The scene is deterministic (fixed stock, camera, and canvas size), so
 * a shader/rasterizer regression that brings the crenellation back shows up as a
 * screenshot diff.
 *
 * The screenshot baseline is GPU-/OS-specific (Playwright suffixes it per
 * platform). Regenerate after an intentional look change, or on a new platform:
 *   npx playwright test preview.e2e.ts --update-snapshots
 */
declare global {
  interface Window {
    __harnessReady?: boolean;
    __err?: string;
    __renderPreview?: (opts?: Record<string, unknown>) => boolean;
    /** Mean-free frame pixels (RGBA) captured on the last render, for pixel checks. */
    __px?: Uint8ClampedArray | null;
  }
}

test("3D preview renders cut walls cleanly (no crenellation)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/preview-harness.html");

  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  // Render, and surface a shader compile/link failure as a clear error.
  const ok = await page.evaluate(() => window.__renderPreview?.() === true);
  const err = await page.evaluate(() => window.__err ?? "");
  expect(err, "WebGL shader must compile and link").toBe("");
  expect(ok, "preview must render without throwing").toBe(true);

  // The harness captures the WebGL frame into a static <img> (see harness for
  // why); compare that to the golden image.
  const shot = page.locator("#preview-shot");
  await expect(shot).toBeVisible();
  await expect(shot).toHaveScreenshot("preview-walls.png", {
    // The baseline is per-GPU/OS (Playwright suffixes it), and same-GPU renders
    // are deterministic run-to-run, so the tolerance can be tight — enough to
    // absorb only trivial jitter while a crenellation regression (a bright
    // zipper along every cut-wall edge) trips the diff.
    maxDiffPixelRatio: 0.004,
    animations: "disabled",
  });
});

test("rotary 3D preview wraps the height map onto a cylinder", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/preview-harness.html");

  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  // Render through the cylinder (rotary) path — catches a shader compile/link
  // failure in VERT_CYL/FRAG_CYL.
  const ok = await page.evaluate(() => window.__renderPreview?.({ rotary: true }) === true);
  const err = await page.evaluate(() => window.__err ?? "");
  expect(err, "cylinder shader must compile and link").toBe("");
  expect(ok, "rotary preview must render without throwing").toBe(true);
  await expect(page.locator("#preview-shot")).toBeVisible();

  // Mirror-orientation guard, baseline-free (so it needs no per-GPU/OS snapshot).
  // A shallow cut placed at HIGH v wraps — correctly — onto the visible top of the
  // cylinder. We render it, and a plain uncut cylinder, and count pixels that
  // differ: the cut is a big visible change (~5% of the frame). If the wrap
  // regresses to a mirror image (v not flipped), that cut lands on the hidden
  // underside and the two frames are nearly identical (<0.5%). Comparing two live
  // renders on the same GPU avoids any stored baseline. Threshold 2% sits well
  // between the measured correct (~5%) and mirrored (~0.4%) cases.
  const diffFrac = await page.evaluate(() => {
    const w = window;
    w.__renderPreview?.({ rotary: true, mark: true, pitch: Math.PI / 2 });
    const A = w.__px?.slice();
    w.__renderPreview?.({ rotary: true, noCuts: true, pitch: Math.PI / 2 });
    const B = w.__px;
    if (!A || !B) return -1;
    let diff = 0;
    for (let i = 0; i < A.length; i += 4) if (Math.abs(A[i] - B[i]) > 25) diff++;
    return diff / (A.length / 4);
  });
  expect(
    diffFrac,
    "a high-v cut must be visible on the cylinder top (not mirrored under)",
  ).toBeGreaterThan(0.015);

  // The swapped wrap axis (X wraps, Y = length) exercises the mirrored JS
  // branches (viewMetrics, caps, uniforms) and the uWrapX shader path.
  const okX = await page.evaluate(
    () => window.__renderPreview?.({ rotary: true, wrapAxis: "x" }) === true,
  );
  const errX = await page.evaluate(() => window.__err ?? "");
  expect(errX, "wrapAxis 'x' must render without error").toBe("");
  expect(okX).toBe(true);
});

/**
 * Wrap every WebGL2 context the page makes so a call that raises a GL error is
 * recorded. A rejected upload is silent: the preview draws on with an empty or
 * stale texture and the user sees "no cut". Two of those were found building the
 * thin-cut fix (an R8 upload under the default 4-byte row alignment; a float
 * upload landing in the wrong bound texture), and neither changed a pixel count
 * on a grid whose width happened to be a multiple of 4.
 */
const RECORD_GL_ERRORS = () => {
  const failures: string[] = [];
  (window as unknown as { __glFailures: string[] }).__glFailures = failures;
  const orig = HTMLCanvasElement.prototype.getContext;
  // biome-ignore lint/suspicious/noExplicitAny: wrapping an overloaded DOM method
  (HTMLCanvasElement.prototype as any).getContext = function (
    this: HTMLCanvasElement,
    ...args: unknown[]
  ) {
    // biome-ignore lint/suspicious/noExplicitAny: forwarding the overloads as-is
    const gl = (orig as any).apply(this, args);
    if (!gl || args[0] !== "webgl2") return gl;
    const getError = gl.getError.bind(gl);
    return new Proxy(gl, {
      get(target, key) {
        const v = target[key];
        if (key === "getError") return getError;
        if (typeof v !== "function") return v;
        return (...a: unknown[]) => {
          const r = v.apply(target, a);
          const e = getError();
          if (e) failures.push(`${String(key)} -> ${e}`);
          return r;
        };
      },
    });
  };
};

/**
 * Measured on Chromium's software GPU, groove vs. the same sheet uncut:
 *
 * | shading                                | pixels changed | extent |
 * |----------------------------------------|---------------:|-------:|
 * | one cell per pixel (before the mask)   |            511 | 412 px |
 * | cut mask (`withSubPixelCuts`)          |          1,458 | 416 px |
 *
 * Both span the board — the old line was there, as a scatter of dots — so the
 * EXTENT only proves the groove is the one being drawn; the COUNT is what tells a
 * line from dots. Each bar sits well clear of the other case.
 */
const THIN_GROOVE_MIN_PX = 900;
const THIN_GROOVE_MIN_EXTENT = 300;

test("a cut narrower than a pixel still shows on a full sheet", async ({ page }) => {
  // A 1/4 in groove down a 48 x 98 in board, seen whole. One pixel covers several
  // cells, and the surface was shaded from the one cell under each pixel's
  // centre, so the groove came and went along its length and read as nothing.
  // Baseline-free: the same sheet uncut is the control, and we measure what the
  // groove changes. See `withSubPixelCuts` in src/cam/webglPreview.ts.
  //
  // 1 mm cells, not the 0.5 mm the app uses at this size: still several cells per
  // pixel (the case under test), at a quarter of the work, which the software GPU
  // in CI needs. The width is an ODD number of cells (1219) on purpose: an even
  // multiple of 4 hid an upload the GPU rejected.
  test.setTimeout(120_000);
  await page.addInitScript(RECORD_GL_ERRORS);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  const r = await page.evaluate(() => {
    const w = window;
    const sheet = { stockW: 1218.6, stockH: 2489.2, stockT: 19.05, RES: 1 };
    w.__renderPreview?.({ ...sheet, thinGroove: true });
    const A = w.__px?.slice();
    const errA = w.__err;
    w.__renderPreview?.({ ...sheet, noCuts: true });
    const B = w.__px;
    if (!A || !B || errA || w.__err) return null;
    const width = Math.round(Math.sqrt((A.length / 4) * (4 / 3)));
    let n = 0;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < A.length; i += 4) {
      const d =
        Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]);
      if (d <= 30) continue;
      n++;
      const px = (i / 4) % width;
      const py = Math.floor(i / 4 / width);
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
    }
    const failures = (window as unknown as { __glFailures: string[] }).__glFailures;
    return { n, extent: n ? Math.hypot(x1 - x0, y1 - y0) : 0, failures };
  });
  expect(r, "both renders must succeed").not.toBeNull();
  console.log(`thin groove: ${r!.n} px changed, extent ${Math.round(r!.extent)} px`);
  expect(r!.failures, "no WebGL call may fail").toEqual([]);
  // The groove runs the board's whole length, so what it changes must too.
  expect(r!.extent, "the change must run the board's length").toBeGreaterThan(
    THIN_GROOVE_MIN_EXTENT,
  );
  expect(r!.n, "a continuous line, not a scatter of dots").toBeGreaterThan(THIN_GROOVE_MIN_PX);
});
