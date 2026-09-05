/**
 * The 3-D preview's top-right overlays must not bury one another.
 *
 * The close button, the "preview up to toolpath" scope select and the
 * removed-nothing notice were each `position: absolute; top: 10px; right: 10px`
 * with the same z-index, so they stacked in DOM order. The ✕ is static markup
 * and therefore first, so the select — appended by JS when the preview opens —
 * covered it completely: the control for getting OUT of the preview was the one
 * you could not press.
 *
 * `toBeVisible()` does not catch this; an occluded element is still visible.
 * `click()` does, because Playwright checks the click actually lands on the
 * element and fails with "intercepts pointer events" when something is on top.
 * So these tests press the controls rather than measuring them.
 */
import { readFileSync } from "node:fs";
import { expect, openDoc, test } from "./appFixture";

const rcam = readFileSync("e2e/fixtures/empty-pocket.rcam", "utf8");

test("every top-right preview overlay can actually be pressed", async ({ page }) => {
  await openDoc(page, rcam);
  await page.locator("#floating-3d-btn").click();
  const host = page.locator("#webgl-host");
  await expect(host).not.toHaveClass(/hidden/);

  // The worst case for crowding: this fixture's pocket cuts nothing, so the
  // notice is up too and all three overlays share the corner.
  await expect(page.locator(".webgl-silent-notice")).toBeVisible();

  const closeBtn = page.locator("#floating-3d-close-btn");
  const scope = page.locator(".webgl-focus-select");
  await expect(closeBtn).toBeVisible();
  await expect(scope).toBeVisible();

  // Neither may sit on top of the other.
  const closeBox = await closeBtn.boundingBox();
  const scopeBox = await scope.boundingBox();
  expect(closeBox).not.toBeNull();
  expect(scopeBox).not.toBeNull();
  if (closeBox && scopeBox) {
    const overlaps =
      closeBox.x < scopeBox.x + scopeBox.width &&
      scopeBox.x < closeBox.x + closeBox.width &&
      closeBox.y < scopeBox.y + scopeBox.height &&
      scopeBox.y < closeBox.y + closeBox.height;
    expect(overlaps).toBe(false);
  }

  // The scope select still works — the fix must not have won the corner for the
  // close button by pushing the select out of reach instead.
  await scope.selectOption({ index: 0 });

  // THE regression: the close button takes a real click and closes the preview.
  // This is the assertion that failed before the overlays were given one frame.
  await closeBtn.click({ timeout: 5000 });
  await expect(host).toHaveClass(/hidden/);
});

test("the close button stays pressable on a narrow preview pane", async ({ page }) => {
  // The cluster wraps its notice rather than growing, so a narrow split must not
  // push the ✕ off the edge or under the select. 1024 is the app's own floor —
  // below it main.ts replaces the whole UI with a small-screen notice, so a
  // narrower viewport would test nothing but that overlay.
  await page.setViewportSize({ width: 1024, height: 700 });
  await openDoc(page, rcam);
  await page.locator("#floating-3d-btn").click();
  const host = page.locator("#webgl-host");
  await expect(host).not.toHaveClass(/hidden/);

  const closeBtn = page.locator("#floating-3d-close-btn");
  const box = await closeBtn.boundingBox();
  const hostBox = await host.boundingBox();
  expect(box).not.toBeNull();
  expect(hostBox).not.toBeNull();
  if (box && hostBox) {
    expect(box.x).toBeGreaterThanOrEqual(hostBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(hostBox.x + hostBox.width + 1);
  }

  await closeBtn.click({ timeout: 5000 });
  await expect(host).toHaveClass(/hidden/);
});
