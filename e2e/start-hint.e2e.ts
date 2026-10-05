/**
 * The prompt on an empty drawing, in a real browser: it is there on a fresh
 * project, it is gone as soon as there is a shape, and it never takes a click
 * (the unit test can only read the stylesheet; this reads what the browser
 * computed).
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

test("a fresh project says what to do first, and stops once there is a shape", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  const hint = page.locator(".start-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText(/start with a shape/i);
  await expect(hint.locator("kbd")).toHaveText(["R", "C", "L"]);
  expect(await hint.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");

  // Draw with the real rectangle tool: press R, drag on the canvas.
  const canvas = page.locator("#scene");
  const box = (await canvas.boundingBox())!;
  await page.keyboard.press("r");
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 6 });
  await page.mouse.up();

  await expect(hint).toBeHidden();
});

test("opening a design leaves no hint behind", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  // Pick the first example from the start screen.
  await page.locator(".welcome-example-card").first().click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await expect(page.locator(".start-hint")).toBeHidden();
});
