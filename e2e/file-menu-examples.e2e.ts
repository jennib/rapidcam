import { expect, test, waitForApp } from "./appFixture";

/**
 * File ▸ Examples is one row that opens a flyout beside the File menu, not the
 * examples laid out inline. The flyout is placed by measurement, so this checks
 * the geometry a real layout produces — beside the menu and on screen — which a
 * unit test under happy-dom cannot see.
 */
test("File ▸ Examples opens a flyout beside the menu, and a click opens the example", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await waitForApp(page);

  // The welcome screen covers the top bar, so start a blank project first.
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  const npd = page.locator("#npd-backdrop");
  await npd.getByRole("button", { name: "Create Project" }).click();
  await expect(npd).toHaveCount(0);

  await page.getByRole("button", { name: "File", exact: true }).click();

  // The examples are not rows of the File menu itself …
  const fileRows = page.locator(".fmenu-dropdown:not(.fmenu-flyout)");
  await expect(fileRows.locator(".fmenu-item", { hasText: "Keychain Tag" })).toHaveCount(0);

  // … they are behind one row, which opens the flyout on hover.
  const row = page.locator(".fmenu-item", { hasText: /^Examples/ });
  await row.hover();
  const flyout = page.locator(".fmenu-flyout");
  await expect(flyout).toBeVisible();
  await expect(flyout.locator(".fmenu-item", { hasText: "Keychain Tag" })).toBeVisible();

  const rowBox = await row.boundingBox();
  const flyoutBox = await flyout.boundingBox();
  expect(rowBox && flyoutBox, "the row and the flyout both have a box").toBeTruthy();
  // Its left edge sits at the menu's right edge (the 2px overlap is the design)…
  expect(Math.abs(flyoutBox!.x - (rowBox!.x + rowBox!.width - 2))).toBeLessThanOrEqual(2);
  // … and it is fully on screen.
  expect(flyoutBox!.x + flyoutBox!.width).toBeLessThanOrEqual(1280);
  expect(flyoutBox!.y + flyoutBox!.height).toBeLessThanOrEqual(900);

  // A click on an example opens it, and both menus go away.
  await flyout.locator(".fmenu-item", { hasText: "Keychain Tag" }).click();
  await expect(flyout).toHaveCount(0);
  await expect(page.locator(".topbar-filename")).toContainText("Keychain Tag");
});
