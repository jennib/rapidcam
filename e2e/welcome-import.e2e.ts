/**
 * The start screen's "Open or Import a File" card: the way in for a file you already
 * have, before you have made anything.
 *
 * It used to be two: a card that opened projects only, and a small "Import a file" link
 * under it that took everything else. The one a newcomer with a photo or a 3D model
 * needed was the one that was easy to miss. So this drives the card through a real file
 * chooser, and the 3D model all the way to its toolpaths.
 */

import type { Page } from "@playwright/test";
import { binarySTL, hemisphere } from "../test/stlFixtures";
import { APP_URL, expect, test } from "./appFixture";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
  <rect x="10" y="10" width="20" height="20"/>
</svg>`;

/** Chromium's own picker cannot be driven. Without it the app opens the one Firefox gets. */
async function startScreen(page: Page) {
  await page.addInitScript(() => {
    delete (window as any).showOpenFilePicker;
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  const welcome = page.locator(".welcome-backdrop");
  await expect(welcome).toBeVisible();
  return welcome;
}

test("the start screen's file card picks an SVG and brings it in", async ({ page }) => {
  const welcome = await startScreen(page);
  const chooser = page.waitForEvent("filechooser");
  await welcome.locator(".welcome-card", { hasText: /open or import a file/i }).click();
  const picker = await chooser;
  // Nothing is chosen yet, and closing the picker should not cost you this screen.
  await expect(welcome).toBeVisible();
  await picker.setFiles({
    name: "logo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(SVG),
  });

  await expect(welcome).toHaveCount(0);
  await expect
    .poll(
      async () =>
        page.evaluate(
          () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
        ),
      { timeout: 5000 },
    )
    .toBe(1);
});

test("a 3D model goes from the start screen to a program ready to export", async ({ page }) => {
  test.setTimeout(120_000);
  const welcome = await startScreen(page);
  const chooser = page.waitForEvent("filechooser");
  await welcome.locator(".welcome-card", { hasText: /open or import a file/i }).click();
  await (await chooser).setFiles({
    name: "dome.stl",
    mimeType: "model/stl",
    buffer: Buffer.from(binarySTL(hemisphere(20, 24, 48))),
  });

  // 20 mm tall, on the 10 mm board a new drawing starts with.
  const dialog = page.locator("#stl-backdrop");
  await expect(dialog.locator("[data-stl=stock]")).toBeChecked();
  await expect(dialog).toContainText("22.0 mm thick");
  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  // The list is in front of you, in the order it will be cut, and can be generated.
  await expect(page.locator("#cambar")).toBeVisible();
  await expect(page.locator("#cambar")).toContainText("dome — Relief");
  const job = await page.evaluate(() => {
    const { doc } = (window as any).__app;
    return { ops: doc.operations.map((o: any) => o.type), thickness: doc.stockThickness };
  });
  expect(job).toEqual({ ops: ["relief-rough", "engrave", "profile"], thickness: 22 });
  await expect(page.getByRole("button", { name: "Generate G-code" })).toBeEnabled();
});
