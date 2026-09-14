/**
 * The welcome screen's examples are a gallery, not a peephole.
 *
 * Twenty-one examples shipped in a 275px-wide box two columns across, and at
 * the default desktop viewport exactly ONE of them was fully on screen — beside
 * a Quick Start column that had the wider half of the card for two buttons and
 * a large empty area. The examples are the product's tutorial surface; a user
 * who scrolls past the first row is a user who went looking.
 *
 * Only an e2e can see this. The grid's height cap, its column count and the
 * card's width are all layout, and happy-dom has none — a unit test can read
 * the CSS and still not know how many cards fit.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/** How many example cards are wholly inside the scroll box, at this size. */
async function fullyVisible(page: Page): Promise<{
  visible: number;
  total: number;
  columns: number;
  overflowX: boolean;
  clipped: boolean;
}> {
  return page.evaluate(() => {
    const grid = document.querySelector(".welcome-example-grid") as HTMLElement;
    const cards = [...document.querySelectorAll(".welcome-example-card")];
    const g = grid.getBoundingClientRect();
    const card = document.querySelector(".welcome-container")!.getBoundingClientRect();
    return {
      visible: cards.filter((c) => {
        const b = c.getBoundingClientRect();
        return b.top >= g.top - 1 && b.bottom <= g.bottom + 1;
      }).length,
      total: cards.length,
      columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      clipped: cards.some((c) => {
        const b = c.getBoundingClientRect();
        return b.right > card.right + 1 || b.left < card.left - 1;
      }),
    };
  });
}

test("a desktop window shows a screenful of examples, not one", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();

  const m = await fullyVisible(page);
  // Control: the examples have to BE there, or "8 of 8 visible" is a pass for
  // an empty gallery.
  expect(m.total, "the welcome screen lists no examples").toBeGreaterThan(15);
  expect(m.columns, "the gallery is still two columns wide").toBeGreaterThanOrEqual(3);
  expect(
    m.visible,
    `only ${m.visible} of ${m.total} examples are fully on screen`,
  ).toBeGreaterThanOrEqual(6);
  expect(m.overflowX, "the page scrolls sideways").toBe(false);
  expect(m.clipped, "an example card hangs outside the card").toBe(false);
});

/**
 * The smallest window the app will open in — below 1024x600 it shows the mobile
 * warning instead of booting. Widening the welcome card must not push it off
 * the bottom of a laptop screen.
 */
test("the card still fits the smallest window the app allows", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 620 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();

  const m = await fullyVisible(page);
  expect(m.visible, "nothing fits at the minimum size").toBeGreaterThanOrEqual(2);
  expect(m.overflowX).toBe(false);
  expect(m.clipped).toBe(false);

  const fits = await page.evaluate(() => {
    const card = document.querySelector(".welcome-container")!.getBoundingClientRect();
    return { top: card.top, bottom: card.bottom, h: innerHeight };
  });
  // The backdrop scrolls when it has to, but the card should not need it here.
  expect(fits.top).toBeGreaterThanOrEqual(-1);
  expect(fits.bottom, "the card runs past the bottom of the window").toBeLessThanOrEqual(
    fits.h + 1,
  );
});
