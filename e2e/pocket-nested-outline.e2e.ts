import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * A pocket picked from a rectangle AND the circle inside it clears the circle too, and the
 * pre-flight now says so.
 *
 * Found building the "cut a pocket from a DXF" guide: a DXF with an 80 x 50 rectangle and a 16 mm
 * circle inside it, both picked, exported a program that cut 100% of the circle's area (measured by
 * sweeping the tool over the exported G-code's floor). The export preview passed clean, and the
 * app's help said islands are detected automatically. They are, but only for flood-fill areas.
 *
 * The DXF is the one the guide uses: a closed polyline and a circle, millimetres, so it imports
 * without the units question.
 */

const DXF = [
  "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
  "0", "SECTION", "2", "ENTITIES",
  "0", "LWPOLYLINE", "8", "0", "90", "4", "70", "1",
  "10", "10.0", "20", "10.0", "10", "90.0", "20", "10.0",
  "10", "90.0", "20", "60.0", "10", "10.0", "20", "60.0",
  "0", "CIRCLE", "8", "0", "10", "50.0", "20", "35.0", "40", "8.0",
  "0", "ENDSEC", "0", "EOF",
].join("\n");

async function importTrayAndOpenPocket(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await page.getByLabel("Width").fill("100");
  await page.getByLabel("Height").fill("70");
  await page.getByLabel("Thickness").fill("12");
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);

  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], "tray.dxf", { type: "" }));
    for (const t of ["dragenter", "dragover", "drop"])
      document.body.dispatchEvent(
        new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }),
      );
  }, DXF);

  // It arrives as one group named after the file. Ungroup so the shapes can be picked.
  await page.getByRole("button", { name: "Ungroup" }).click();
  await page.keyboard.press("Control+a");

  await page.locator('.rtab[data-tab="cam"]').click();
  await page
    .getByRole("button", { name: /Add Toolpath/ })
    .first()
    .click();
  const dlg = page.locator(".tp-dialog").first();
  await dlg.locator("select").first().selectOption("pocket");
  await expect(dlg).toContainText("2 shapes");
}

async function applyAndPreflight(page: Page): Promise<string> {
  const dlg = page.locator(".tp-dialog").first();
  const depth = dlg
    .locator(".tp-dialog-section", { hasText: "Depth (mm)" })
    .locator("input:visible")
    .first();
  await depth.fill("-6");
  await depth.press("Tab");
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await page.getByRole("button", { name: "Generate G-code" }).click();
  const preview = page.locator(".tp-dialog").first();
  await expect(preview).toContainText("Export preview");
  return preview.innerText();
}

test("rectangle + the circle inside it: the export preview warns the circle is cleared too", async ({
  page,
}) => {
  await importTrayAndOpenPocket(page);
  const text = await applyAndPreflight(page);

  expect(text).toMatch(/Pocket 1/);
  expect(text).toMatch(/lies inside another picked outline/);
  expect(text).toMatch(/Click inside an area \(flood fill\)/);
  // A warning, not an error: Export stays the plain button.
  await expect(
    page.locator(".tp-dialog-footer button", { hasText: /^Export$/ }),
  ).toBeVisible();
});

test("control: the rectangle alone raises no such warning", async ({ page }) => {
  await importTrayAndOpenPocket(page);
  // Drop the circle from the toolpath with its own ✕, as a user would.
  const dlg = page.locator(".tp-dialog").first();
  await dlg.locator("div", { hasText: /^Circle ⌀16\.00 mm/ }).locator("button").first().click();
  await expect(dlg).toContainText("1 shape");

  const text = await applyAndPreflight(page);
  expect(text).not.toMatch(/lies inside another picked outline/);
});
