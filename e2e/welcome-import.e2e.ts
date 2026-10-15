/**
 * The start screen's "Import a file" row: the way in for a drawing you already
 * have, before you have made anything.
 *
 * It opens a picker filtered to what a drop takes, then runs the same importer a
 * drop runs (ProjectManager.importFile). The row is the only place a newcomer who
 * has never dragged a file will find import, so this drives it through the real
 * chooser rather than trusting the unit tests that the picker and the importer
 * agree.
 */

import { APP_URL, expect, test } from "./appFixture";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
  <rect x="10" y="10" width="20" height="20"/>
</svg>`;

test("the start screen's Import row picks an SVG and brings it in", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);

  const welcome = page.locator(".welcome-backdrop");
  await expect(welcome).toBeVisible();
  const row = welcome.locator(".welcome-import");
  await expect(row).toContainText(/import a file/i);

  // Clicking the row closes the start screen and opens the picker, so the chooser
  // is what delivers the file.
  const chooser = page.waitForEvent("filechooser");
  await row.click();
  await (await chooser).setFiles({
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
