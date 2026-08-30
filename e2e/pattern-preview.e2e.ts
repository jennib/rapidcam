/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
/**
 * The pattern dialogs' live ghost, driven in a real browser.
 *
 * Unit tests cannot reach any of this. happy-dom has no layout and no canvas, so
 * it can confirm the preview sink was CALLED but never that anything was drawn —
 * and "the sink fired" was true the whole time the mapper silently dropped text.
 * What matters to a user is three things this spec asserts against real pixels:
 * the canvas changes as you type, the dialog is in peek mode so you can SEE the
 * canvas it draws on, and nothing is committed until Apply.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import { createHash } from "node:crypto";

const shot = async (page: any): Promise<string> =>
  createHash("sha1")
    .update(await page.locator("#scene").screenshot())
    .digest("hex");

test("linear pattern dialog ghosts copies live, and clears them on cancel", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  // Something to pattern.
  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  await page.keyboard.press("Control+a");
  const baseline = await shot(page);
  const entitiesBefore = await page.evaluate(() => (window as any).__app.doc.entities.length);

  // Edit ▸ Linear Pattern…
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const menuItem = page.locator(".fmenu-item", { hasText: /^Linear Pattern/ });
  await expect(menuItem).toBeVisible();
  await menuItem.click();

  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  // The dialog must be in peek mode, or it dims/covers the canvas it is
  // previewing onto and the whole feature is pointless.
  await expect(page.locator(".tp-backdrop--peek")).toHaveCount(1);

  const fields = dialog.locator("input.dim");
  await expect(fields).toHaveCount(4); // Count X, Spacing X, Count Y, Spacing Y
  await fields.nth(0).fill("4");
  await fields.nth(1).fill("120");
  await fields.nth(1).dispatchEvent("input");
  await expect(dialog).toContainText("4 total instances");

  const withGhost = await shot(page);
  const entitiesDuring = await page.evaluate(() => (window as any).__app.doc.entities.length);

  // The canvas must actually have changed — this is the whole feature.
  expect(withGhost).not.toBe(baseline);
  // ...and nothing may be committed while merely previewing.
  expect(entitiesDuring).toBe(entitiesBefore);

  // Cancel clears the ghost and restores the canvas exactly.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => await shot(page), { message: "ghost never cleared after Cancel" })
    .toBe(baseline);

  const entitiesAfter = await page.evaluate(() => (window as any).__app.doc.entities.length);
  expect(entitiesAfter).toBe(entitiesBefore);
});
