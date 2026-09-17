import { expect, test, waitForApp } from "./appFixture";

/**
 * Double-clicking the middle button fits the drawing — Zoom Extents, as AutoCAD
 * and Fusion both spell it.
 *
 * An e2e rather than a unit test because the thing under test IS the gesture.
 * `App.onPointerDown` decides between panning and fitting from the timing and
 * position of two real presses, and neither happy-dom nor a hand-built
 * `PointerEvent` exercises that decision honestly.
 *
 * The single-click half is the control, and it is the half that can actually
 * regress: middle-press still has to start a PAN. A "fix" that fitted on every
 * middle press would satisfy the double-click assertion perfectly and break the
 * gesture the app already had.
 *
 * Note what is NOT used here. The obvious implementation reads
 * `PointerEvent.detail` for the click count; on `pointerdown` Chrome leaves it 0
 * — measured, on both presses of a real double-click — so that version compiles,
 * runs, and silently never fires. This test would have caught it, which is why
 * it asserts a scale CHANGE rather than merely that nothing threw.
 */

const scale = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () => (window as unknown as { __app: { view: { scale: number } } }).__app.view.scale,
  );

/** Push the view somewhere the drawing is not, so fitting has visible work to do. */
async function wreckView(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    const app = window as unknown as {
      __app: { view: { scale: number }; requestRender: () => void };
    };
    app.__app.view.scale = 40;
    app.__app.requestRender();
  });
}

async function middlePress(page: import("@playwright/test").Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.up({ button: "middle" });
}

test("middle double-click fits the drawing; a single middle press does not", async ({ page }) => {
  await page.goto("/");
  await waitForApp(page);

  const welcome = page.locator(".welcome-backdrop");
  await expect(welcome).toBeVisible();
  await welcome.locator(".welcome-example-card", { hasText: "Keychain Tag" }).click();
  await expect(welcome).toHaveCount(0);

  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);

  const fitted = await scale(page);
  expect(fitted, "the example opens fitted, which is the value to come back to").toBeGreaterThan(0);

  // Control: one press must leave the view alone (it begins a pan).
  await wreckView(page);
  const wrecked = await scale(page);
  expect(wrecked).not.toBeCloseTo(fitted, 2);
  await middlePress(page, cx, cy);
  await page.waitForTimeout(250);
  expect(await scale(page), "a single middle press must pan, not fit").toBeCloseTo(wrecked, 2);

  // Two presses in quick succession at the same point: fit.
  await middlePress(page, cx, cy);
  await middlePress(page, cx, cy);
  await page.waitForTimeout(250);
  expect(await scale(page), "middle double-click should fit the drawing").toBeCloseTo(fitted, 2);
});

test("two slow middle presses are not a double-click", async ({ page }) => {
  // The other side of the timing window. Without this, widening the threshold to
  // something absurd would still pass the test above.
  await page.goto("/");
  await waitForApp(page);
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-example-card", { hasText: "Keychain Tag" }).click();
  await expect(welcome).toHaveCount(0);

  const canvas = page.locator("canvas").first();
  const box = (await canvas.boundingBox())!;
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);

  await wreckView(page);
  const wrecked = await scale(page);
  await middlePress(page, cx, cy);
  await page.waitForTimeout(700); // longer than the 500ms window
  await middlePress(page, cx, cy);
  await page.waitForTimeout(250);
  expect(await scale(page), "presses 700ms apart are two pans, not a fit").toBeCloseTo(wrecked, 2);
});
