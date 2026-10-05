import type { Locator, Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test } from "./appFixture";

/**
 * The origin pickers in New Project must be wide enough to read.
 *
 * The three pickers share their row with a diagram, and a 110 px label column (sized for
 * "Project name") left each select about 66 px: the Z picker read "Top a" instead of
 * "Top of stock", and a beginner choosing where their machine's zero is could not read
 * their own choice without opening the list. Found by screenshotting the dialog for the
 * "set your zero" guide.
 *
 * happy-dom has no layout, so this has to be measured in a real browser: the widest option's
 * text, in the select's own font, plus the arrow, must fit inside the select.
 */

/** Room the native arrow takes inside a select, generously. */
const ARROW = 22;

async function widestOptionNeeds(select: Locator): Promise<{ needs: number; has: number; widest: string }> {
  return select.evaluate((el, arrow) => {
    const s = el as HTMLSelectElement;
    const cs = getComputedStyle(s);
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    let widest = "";
    let w = 0;
    for (const o of Array.from(s.options)) {
      const m = ctx.measureText(o.textContent ?? "").width;
      if (m > w) {
        w = m;
        widest = o.textContent ?? "";
      }
    }
    const pad = Number.parseFloat(cs.paddingLeft) + Number.parseFloat(cs.paddingRight);
    return { needs: Math.ceil(w + pad + arrow), has: Math.floor(s.getBoundingClientRect().width), widest };
  }, ARROW);
}

async function openNewProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project|Nouveau projet/i })
    .click();
  await expect(page.locator("#npd-backdrop")).toBeVisible();
}

/** The origin pickers are the selects whose first option is the left / front / top choice. */
function originSelects(page: Page): Locator[] {
  const sels = page.locator("#npd-backdrop select");
  return [
    sels.filter({ has: page.locator('option[value="left"]') }),
    sels.filter({ has: page.locator('option[value="front"]') }),
    sels.filter({ has: page.locator('option[value="top"]') }),
  ];
}

test("the X, Y and Z origin pickers show their longest option in full", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openNewProject(page);

  const [x, y, z] = originSelects(page);
  for (const [name, sel] of [
    ["X", x],
    ["Y", y],
    ["Z", z],
  ] as const) {
    await expect(sel, `the ${name} origin picker exists`).toHaveCount(1);
    const { needs, has, widest } = await widestOptionNeeds(sel);
    expect(has, `${name} picker is ${has}px; "${widest}" needs ${needs}px`).toBeGreaterThanOrEqual(needs);
  }
});

/** The Machine type picker has the longest options in the dialog, and French the longest of those. */
for (const locale of ["en", "fr"]) {
  test(`the Machine type picker shows its longest option in full (${locale})`, async ({ page }) => {
    await page.addInitScript(([key, loc]) => localStorage.setItem(key, loc), [StorageKeys.locale, locale]);
    await page.setViewportSize({ width: 1400, height: 860 });
    await openNewProject(page);
    const kind = page.locator("#npd-backdrop select").filter({ has: page.locator('option[value="mill-rotary"]') });
    const { needs, has, widest } = await widestOptionNeeds(kind);
    expect(has, `Machine type picker is ${has}px; "${widest}" needs ${needs}px`).toBeGreaterThanOrEqual(needs);
  });
}

test("the rotary Z0 picker shows its longest option in full too", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openNewProject(page);
  await page.locator("#npd-backdrop select").filter({ has: page.locator('option[value="mill-rotary"]') }).selectOption("mill-rotary");

  const z0 = page.locator("#npd-backdrop select").filter({ has: page.locator('option[value="surface"]') });
  await expect(z0).toBeVisible();
  const { needs, has, widest } = await widestOptionNeeds(z0);
  expect(has, `Z0 picker is ${has}px; "${widest}" needs ${needs}px`).toBeGreaterThanOrEqual(needs);
});
