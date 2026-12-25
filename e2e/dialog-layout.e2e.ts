/**
 * Where dialogs land, and whether what they say fits: the half only a browser knows.
 * Eight dialogs opened stretched down the top-left corner for five months, with every
 * unit test green, because happy-dom has no layout.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function start(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

const top = (page: Page, name: string | RegExp) => page.locator("#topbar").getByRole("button", { name });

/** The gaps left, right, above and below the open dialog's card, in pixels. */
const gaps = (page: Page) =>
  page.locator(".welcome-backdrop > *").evaluate((card) => {
    const r = card.getBoundingClientRect();
    return { left: r.left, right: innerWidth - r.right, top: r.top, bottom: innerHeight - r.bottom };
  });

/** A plate with four equal holes in it, and no toolpaths. */
async function drawPlate(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { RectEntity, CircleEntity } = await import("/src/model/entities.ts" as string);
    const doc = (window as any).__app.doc;
    doc.add(new RectEntity({ x: 80, y: 80 }, { x: 200, y: 160 }));
    for (const x of [90, 190]) for (const y of [90, 150]) doc.add(new CircleEntity({ x, y }, 2.75));
    doc.emitChange();
  });
  await page.locator(".rtab[data-tab=cam]").click();
}

test("dialogs open in the middle of the window", async ({ page }) => {
  await start(page);
  await drawPlate(page);
  const helpItem = (label: string) => async () => {
    await top(page, "Help").click();
    await page.locator(".fmenu-item", { hasText: label }).click();
  };
  const open: Record<string, () => Promise<void>> = {
    "Suggest Toolpaths": () => page.getByRole("button", { name: /^Suggest Toolpaths/ }).click(),
    "Machine Settings": () => top(page, /^Machine/).click(),
    "AI Assistant": () => top(page, "AI Assistant").click(),
    "Send Feedback": helpItem("Send Feedback"),
    Privacy: helpItem("Privacy"),
    Share: helpItem("Share RapidCAM"),
    About: helpItem("About RapidCAM"),
  };
  for (const [name, show] of Object.entries(open)) {
    await show();
    await expect(page.locator(".welcome-backdrop"), name).toHaveCount(1);
    const g = await gaps(page);
    expect(Math.abs(g.left - g.right), `${name}, sideways`).toBeLessThanOrEqual(2);
    expect(Math.abs(g.top - g.bottom), `${name}, up and down`).toBeLessThanOrEqual(2);
    expect(g.top, `${name} starts in view`).toBeGreaterThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".welcome-backdrop"), name).toHaveCount(0);
  }
});

test("Suggest Toolpaths is a list to read down, one row for four equal holes", async ({ page }) => {
  await start(page);
  await drawPlate(page);
  await page.getByRole("button", { name: /^Suggest Toolpaths/ }).click();
  const rows = page.locator(".suggest-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("4 holes");
  const lefts = await rows.locator("input").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
  expect(Math.max(...lefts) - Math.min(...lefts), "tick boxes line up").toBeLessThanOrEqual(1);

  await page.locator(".welcome-backdrop .btn-primary").click();
  expect(await page.evaluate(() => (window as any).__app.doc.operations.map((o: any) => o.entityIds.length))).toEqual([
    4, 1,
  ]);
});

test("every Help category can be reached with the mouse", async ({ page }) => {
  await start(page);
  await page.keyboard.press("F1");
  const bar = page.locator(".help-category-filter");
  await expect(bar).toBeVisible();
  const outside = await bar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.children].filter((c) => c.getBoundingClientRect().right > box.right + 1).map((c) => c.textContent);
  });
  expect(outside).toEqual([]);
});

const language = (page: Page, id: string) =>
  page.evaluate(async (l) => (await import("/src/i18n/index.ts" as string)).setLocaleSetting(l), id);

test("no toolpath type's name is cut off, in Spanish, which has the longest", async ({ page }) => {
  await start(page);
  await drawPlate(page);
  await language(page, "es");
  await page.locator(".cam-add-btn").first().click();
  await page.locator("[aria-haspopup=listbox]").first().click();
  const list = page.locator(".tp-type-list");
  await expect(list).toBeVisible();
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth), "names cut off").toBeLessThanOrEqual(0);
});

test("a size that follows Project Settings fits its dialog in German", async ({ page }) => {
  await start(page);
  await language(page, "de");
  await top(page, "Einfügen").click();
  await page.locator(".fmenu-item", { hasText: "…" }).first().click();
  const values = page.locator(".gen-expr-value:visible");
  await expect(values.first()).toBeVisible();
  const over = await values.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().right - e.closest(".tp-dialog")!.getBoundingClientRect().right),
  );
  for (const px of over) expect(px, "runs off the dialog").toBeLessThan(0);
});
