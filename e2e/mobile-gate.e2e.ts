/**
 * The phone landing, in a real browser at phone size.
 *
 * It used to be a dead end. The checks here are the ones a unit test can't make:
 * that the card actually fits a 390 px screen with no sideways scroll, that the
 * buttons are big enough to hit with a thumb, that "send me the link" hands the
 * share sheet the address you are on (fragment and all), and that "continue
 * anyway" still gets you the editor.
 */
import { APP_URL, expect, test, waitForApp } from "./appFixture";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("a phone gets a landing it can use, not a dead end", async ({ page }) => {
  // Record what the share sheet is asked to share. The real sheet is native UI.
  await page.addInitScript(() => {
    (window as any).__shared = [];
    (navigator as any).share = async (data: unknown) => {
      (window as any).__shared.push(data);
    };
  });
  await page.goto(`${APP_URL}#d=shared-design`);

  const card = page.locator(".mobile-warning");
  await expect(card).toBeVisible();
  await expect(card).toContainText(/desktop CNC/i);

  // Fits the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Thumb-sized: every control on the card is at least 44 px tall.
  for (const sel of [
    ".mobile-warning-primary",
    ".mobile-warning-link",
    ".mobile-warning-continue",
  ]) {
    const h = (await page.locator(sel).boundingBox())!.height;
    expect(h, sel).toBeGreaterThanOrEqual(44);
  }

  // The hub's gallery is one tap away.
  await expect(page.locator(".mobile-warning-link")).toHaveAttribute(
    "href",
    "https://rcamhub.com/gallery",
  );

  // "Send me the link" shares THIS address, including the shared design.
  await page.locator(".mobile-warning-primary").click();
  const shared = await page.evaluate(() => (window as any).__shared);
  expect(shared).toHaveLength(1);
  expect(shared[0].url).toBe(`${APP_URL}#d=shared-design`);
});

test("'continue anyway' still opens the editor", async ({ page }) => {
  await page.goto(APP_URL);
  await page.locator(".mobile-warning-continue").click();
  await expect(page.locator(".mobile-warning")).toHaveCount(0);
  await waitForApp(page);
});
