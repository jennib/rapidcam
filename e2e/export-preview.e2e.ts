import { expect, test } from "@playwright/test";

/**
 * Export preview dialog: it must draw a real backplot of the posted program and
 * resolve Export/Cancel correctly. The parser is unit-tested (gcodePath.test.ts);
 * this covers the browser-only parts — the canvas actually renders the cut path,
 * the run-time shows, findings render, and the buttons resolve the promise.
 */
declare global {
  interface Window {
    __harnessReady?: boolean;
    __openPreview?: (opts: Record<string, unknown>) => boolean;
    __cutPixels?: () => number;
    __result?: boolean;
  }
}

// A 40×30 rectangle cut: rapid to start, four G1 sides.
const RECT_GCODE = [
  "G21",
  "G90",
  "G0 X0 Y0",
  "G1 X40 Y0 F600",
  "G1 X40 Y30",
  "G1 X0 Y30",
  "G1 X0 Y0",
  "M30",
].join("\n");

test("draws a backplot, shows run time, and Export resolves true", async ({ page }) => {
  await page.goto("/e2e/fixtures/export-preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  await page.evaluate(
    (g) =>
      window.__openPreview!({
        gcode: g,
        filename: "part.nc",
        opCount: 1,
        stockLabel: "40 × 30mm",
        findings: [],
      }),
    RECT_GCODE,
  );

  await expect(page.locator(".tp-dialog h3")).toHaveText("Export preview");
  // The run-time line. Its clock is a drawn <svg> now, not a `⏱` in the
  // text, so assert the estimate itself plus the presence of the icon.
  await expect(page.locator(".tp-dialog")).toContainText(/~\d/);
  await expect(page.locator(".tp-dialog svg")).not.toHaveCount(0);
  await expect(page.locator(".tp-dialog")).toContainText("part.nc");

  // The backplot actually drew the cut path (many cut-coloured pixels). Poll so we
  // don't read before the requestAnimationFrame draw fires.
  await expect
    .poll(() => page.evaluate(() => window.__cutPixels!()), { timeout: 3000 })
    .toBeGreaterThan(50);

  // Clean job → primary button is "Export" and resolves true.
  const btn = page.locator(".tp-dialog-footer button", { hasText: /^Export$/ });
  await expect(btn).toBeVisible();
  await btn.click();
  await expect.poll(() => page.evaluate(() => window.__result)).toBe(true);
});

// Three drilled holes and nothing else: every feed move is straight down, so the
// program has no line to draw.
const DRILL_GCODE = [
  "G21",
  "G90",
  '; --- Drill "Holes"  T2 dia 6.35mm Drill(tip 118deg)  depth:-18mm ---',
  "G0 Z5",
  ...[45, 85, 125].flatMap((x) => [`G0 X${x} Y60`, "G1 Z-18 F400", "G0 Z5"]),
  "M30",
].join("\n");

test("drilled holes are marked in the picture", async ({ page }) => {
  await page.goto("/e2e/fixtures/export-preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);
  await page.evaluate(
    (g) =>
      window.__openPreview!({
        gcode: g,
        filename: "holes.nc",
        opCount: 1,
        stockLabel: "170 × 120 × 18mm",
        findings: [],
        setup: {
          project: "Holes",
          rows: [],
          scene: { stock: { min: { x: 0, y: 0 }, max: { x: 170, y: 120 } }, clamps: [] },
        },
      }),
    DRILL_GCODE,
  );
  // Before the holes were marked, three specks, 8 pixels in all.
  await expect
    .poll(() => page.evaluate(() => window.__cutPixels!()), { timeout: 3000 })
    .toBeGreaterThan(120);
});

test("Cancel resolves false; errors show findings and an 'Export anyway' button", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/export-preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);

  await page.evaluate(
    (g) =>
      window.__openPreview!({
        gcode: g,
        filename: "part.nc",
        opCount: 2,
        stockLabel: "40 × 30mm",
        findings: [
          { code: "cut-through", severity: "error", message: "A cut reaches below the stock." },
          { code: "small-tool", severity: "warning", message: "Tool is large for a slot." },
        ],
      }),
    RECT_GCODE,
  );

  await expect(page.locator(".tp-dialog")).toContainText("A cut reaches below the stock.");
  await expect(page.locator(".tp-dialog")).toContainText("1 error");
  const anyway = page.locator(".tp-dialog-footer button", { hasText: "Export anyway" });
  await expect(anyway).toBeVisible();

  await page.locator(".tp-dialog-footer button", { hasText: "Cancel" }).click();
  await expect.poll(() => page.evaluate(() => window.__result)).toBe(false);
});

test("Print setup sheet prints a page of its own, with the picture and the rows", async ({ page }) => {
  // Runs in the sheet's frame too: note what would have gone to the printer.
  await page.addInitScript(() => {
    window.print = () => {
      const img = document.querySelector("img");
      (window.parent as unknown as { __printed: unknown }).__printed = {
        text: document.body.innerText,
        picture: img ? img.naturalWidth : 0,
        inFrame: window !== window.parent,
      };
    };
  });
  await page.goto("/e2e/fixtures/export-preview-harness.html");
  await expect.poll(() => page.evaluate(() => window.__harnessReady === true)).toBe(true);
  await page.evaluate(
    (g) =>
      window.__openPreview!({
        gcode: g,
        filename: "part.nc",
        opCount: 1,
        stockLabel: "60 × 50mm",
        findings: [],
        setup: {
          project: "Shelf",
          rows: [{ label: "Zero", lines: [{ text: "Front left corner of the stock" }] }],
          scene: { stock: { min: { x: 0, y: 0 }, max: { x: 60, y: 50 } }, clamps: [] },
        },
      }),
    RECT_GCODE,
  );
  await page.locator(".tp-dialog-footer button", { hasText: "Print setup sheet" }).click();
  const printed = () =>
    page.evaluate(
      () =>
        (window as unknown as { __printed?: { text: string; picture: number; inFrame: boolean } })
          .__printed ?? null,
    );
  await expect.poll(printed).not.toBeNull();
  const sheet = (await printed())!;
  expect(sheet.inFrame).toBe(true);
  expect(sheet.picture).toBeGreaterThan(500);
  for (const text of ["Shelf", "Front left corner of the stock", "part.nc"]) {
    expect(sheet.text).toContain(text);
  }
  // Printing is not exporting: the window stays, and nothing has been decided.
  await expect(page.locator(".tp-dialog")).toBeVisible();
  expect(await page.evaluate(() => window.__result)).toBeUndefined();
});
