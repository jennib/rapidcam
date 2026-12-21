import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";

/**
 * The Tool Library's list in a real browser: a real drag (happy-dom has no
 * layout, so the unit tests can only fire the events), a fraction typed into a
 * real text box, and a delete that survives a reload.
 */

function mmDoc(): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 50 }));
  return JSON.stringify(serializeDoc(doc, "tlib-manage"));
}

async function openLibrary(page: import("@playwright/test").Page) {
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.locator("button.cam-add-btn", { hasText: "Manage Tools" }).click();
  const dialog = page.locator(".tlib-dialog");
  await expect(dialog.locator(".tlib-list-item").first()).toBeVisible();
  return dialog;
}

const names = (dialog: import("@playwright/test").Locator) =>
  dialog.locator(".tlib-list-item > div:first-child span:nth-child(2)").allTextContents();

test("drag reorders, 1/8\" reads as 3.175 mm, and a deleted built-in stays deleted", async ({ page }) => {
  await openDoc(page, mmDoc());
  let dialog = await openLibrary(page);

  // Drag the 3mm Ball Nose to the top.
  const before = await names(dialog);
  expect(before[0]).toBe('1/8" End Mill');
  await dialog
    .locator(".tlib-list-item", { hasText: "3mm Ball Nose" })
    .dragTo(dialog.locator(".tlib-list-item").first(), { targetPosition: { x: 20, y: 3 } });
  expect((await names(dialog))[0]).toBe("3mm Ball Nose");

  // A fraction with an inch mark in a mm tool.
  await dialog.locator(".tlib-list-item", { hasText: "3mm Ball Nose" }).click();
  const diam = dialog.locator(".tp-field", { hasText: "Diameter (mm)" }).locator("input");
  await diam.fill('1/8"');
  await diam.press("Tab");
  // 3.175 mm, shown at the app's 2 decimals (toFixed rounds the binary 3.175 down).
  await expect(diam).toHaveValue(/^3\.1[78]$/);
  await expect(dialog.locator(".tlib-field-error")).toHaveCount(0);

  // Something unreadable is refused out loud.
  await diam.fill("abc");
  await diam.press("Tab");
  await expect(dialog.locator(".tlib-field-error")).toContainText('"abc"');

  // Delete a built-in and reload: it must not come back.
  await dialog.locator(".tlib-list-item", { hasText: '1/4" End Mill' }).click();
  await dialog.locator("[data-testid=tlib-delete]").click();
  await page.locator(".tp-dialog-footer button", { hasText: "Delete" }).last().click();
  await expect(dialog.locator(".tlib-list-item", { hasText: '1/4" End Mill' })).toHaveCount(0);

  // Close and reopen: opening reads the library afresh, which is the load the
  // deleted built-in used to come back on.
  await dialog.locator(".tp-dialog-close").click();
  await expect(dialog).toHaveCount(0);
  dialog = await openLibrary(page);
  await expect(dialog.locator(".tlib-list-item", { hasText: '1/4" End Mill' })).toHaveCount(0);
  expect((await names(dialog))[0]).toBe("3mm Ball Nose");
});
