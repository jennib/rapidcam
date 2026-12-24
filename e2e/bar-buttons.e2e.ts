/**
 * Two buttons that must not get in the way of the bars they sit in: Desktop app in
 * the top bar, which gives up its room first, and Variables at the left end of the
 * constraint bar, which is there whatever is selected. Both are about layout and
 * focus, which only a real browser has.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator("#npd-backdrop")).toHaveCount(0);
}

test("Desktop app shows its words, then only its icon, then nothing, and never crowds a menu", async ({
  page,
}) => {
  await newProject(page);
  const button = page.locator(".desktop-app-btn");
  /** A menu button that had to wrap its words is taller than one line. */
  const crowded = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#topbar button.btn")]
        .filter((b) => b.offsetParent && !b.querySelector("svg") && b.offsetHeight > 34)
        .map((b) => b.textContent),
    );
  const seen: string[] = [];
  for (const width of [1600, 1500, 1400, 1300, 1200, 1100, 1024]) {
    await page.setViewportSize({ width, height: 768 });
    // The same again a frame later: the button has finished fitting itself.
    await expect
      .poll(async () => {
        const a = await button.getAttribute("data-room");
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
        return a === (await button.getAttribute("data-room")) ? "settled" : "moving";
      })
      .toBe("settled");
    const room = (await button.getAttribute("data-room"))!;
    if (seen.at(-1) !== room) seen.push(room);
    if (room !== "none") expect(await crowded(), `at ${width} px`).toEqual([]);
  }
  expect(seen[0]).toBe("words");
  expect(seen.at(-1)).toBe("none");
  await expect(button).toBeHidden();
  // The way there that is left at any width.
  await page.locator("#topbar button", { hasText: "Help" }).click();
  await expect(page.locator(".fmenu-item", { hasText: "Download the Desktop App" })).toBeVisible();
});

test("Variables opens its panel from either tab, folded or not, and keeps the selection", async ({
  page,
}) => {
  await newProject(page);
  const open = page.locator("#constraintbar .vars-btn");
  const design = page.locator('.rtab[data-tab="draw"]');
  const toolpaths = page.locator('.rtab[data-tab="cam"]');
  const add = page.locator("#variablesbar .vars-content > .btn");
  const variables = () =>
    page.evaluate(() => (window as any).__app.doc.variables.length as number);

  // None yet: the cursor goes to Add variable, and nothing is made.
  await toolpaths.click();
  await open.click();
  await expect(design).toHaveClass(/active/);
  await expect(add).toBeFocused();
  expect(await variables()).toBe(0);

  await add.click();
  await expect.poll(variables).toBe(1);
  // Adding one puts the cursor in its name, a moment later. Leave the field, or
  // the browser scrolls it back into view just when it should be out of sight.
  await expect(page.locator('#variablesbar input[data-field="name"]')).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.evaluate(async () => {
    const path = "/src/model/entities.ts";
    const { RectEntity } = await import(/* @vite-ignore */ path);
    const doc = (window as any).__app.doc;
    const rect = new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 });
    doc.add(rect);
    rect.selected = true;
    doc.emitChange();
  });
  const value = page.locator('#variablesbar input[data-field="val"]');
  // A short window, so Properties pushes the panel out of sight.
  await page.setViewportSize({ width: 1280, height: 400 });
  await value.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) p.scrollTop = 0;
  });
  await expect(value).not.toBeInViewport();
  await open.click();
  await expect(value).toBeFocused();
  await expect(value).toBeInViewport();

  // Folded away, and from the other tab.
  await page.locator("#variablesbar .vars-toggle").click();
  await expect(value).toBeHidden();
  await toolpaths.click();
  await open.click();
  await expect(value).toBeFocused();
  expect(await page.evaluate(() => (window as any).__app.doc.selected.length)).toBe(1);
});
