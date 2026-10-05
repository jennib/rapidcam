import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * A photo dropped on a small laser blank must land ON the blank, and its first export
 * must not be an error.
 *
 * Found by doing exactly this: on a 120 mm blank the picture arrived 132 mm square (it
 * was sized from the sheet around the stock) and the export said "85546 moves travel
 * outside the stock". The blank here is 20 mm so the program stays small.
 */

async function newLaserProject(page: Page, size: number): Promise<void> {
  await page.goto(APP_URL);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await page.locator("#npd-backdrop select").last().selectOption("laser");
  await page.getByLabel("Width").fill(String(size));
  await page.getByLabel("Height").fill(String(size));
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

/** Drop a 40 x 40 grey gradient PNG, made in the page so the spec needs no fixture file. */
async function dropPicture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 40;
    c.height = 40;
    const g = c.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 40, 40);
    grad.addColorStop(0, "#111");
    grad.addColorStop(1, "#eee");
    g.fillStyle = grad;
    g.fillRect(0, 0, 40, 40);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b as Blob), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "gradient.png", { type: "image/png" }));
    for (const t of ["dragenter", "dragover", "drop"])
      document.body.dispatchEvent(
        new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }),
      );
  });
  // The tone-adjust dialog: take the defaults.
  await page.locator(".tp-dialog .tp-apply-btn").first().click();
}

test("a picture dropped on a 20 mm laser blank lands on it, and the export is not an error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newLaserProject(page, 20);
  await dropPicture(page);

  await expect
    .poll(() => page.evaluate(() => (window as any).__app.doc.entities.length), { timeout: 5000 })
    .toBeGreaterThan(1);

  const { img, stock } = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const e = doc.entities.find((x: any) => x.id !== "__origin__");
    const b = e.bounds();
    return {
      img: { x0: b.min.x, y0: b.min.y, x1: b.max.x, y1: b.max.y },
      stock: doc.stockRect as { x: number; y: number; width: number; height: number },
    };
  });

  // Inside the blank on every side, centred, and 80% of it.
  expect(img.x0).toBeGreaterThanOrEqual(stock.x);
  expect(img.y0).toBeGreaterThanOrEqual(stock.y);
  expect(img.x1).toBeLessThanOrEqual(stock.x + stock.width);
  expect(img.y1).toBeLessThanOrEqual(stock.y + stock.height);
  expect((img.x0 + img.x1) / 2).toBeCloseTo(stock.x + stock.width / 2, 3);
  expect((img.y0 + img.y1) / 2).toBeCloseTo(stock.y + stock.height / 2, 3);
  expect(img.x1 - img.x0).toBeCloseTo(16, 3);
  // And the blank is NOT at the sheet corner, which is why a sheet-sized picture overflowed.
  expect(stock.x).toBeGreaterThan(0);

  // Engrave it with a dither and look at what export says.
  await page.locator('.rtab[data-tab="cam"]').click();
  await page
    .getByRole("button", { name: /Add Toolpath/ })
    .first()
    .click();
  await page.locator(".tp-dialog select").first().selectOption("engrave");
  await page
    .locator(".tp-dialog select")
    .filter({ hasText: "Floyd" })
    .first()
    .selectOption({ label: "Floyd–Steinberg" });
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await page.getByRole("button", { name: "Generate G-code" }).click();

  const dialog = page.locator(".tp-dialog").first();
  await expect(dialog).toContainText("Export preview");
  await expect(dialog).not.toContainText(/outside the stock/i);
  await expect(dialog.locator(".tp-dialog-footer button", { hasText: /^Export$/ })).toBeVisible();
});
