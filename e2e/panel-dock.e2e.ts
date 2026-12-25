/**
 * Side panels moved out of the right-hand column, and the column
 * made wider: ui/panelDock.ts. All of it is dragging and layout, which only a real
 * browser has; test/panelDock.test.ts covers what is stored.
 */
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator("#npd-backdrop")).toHaveCount(0);
}

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

/** The title's text, clear of the buttons. */
async function title(page: Page, panel: string): Promise<{ x: number; y: number }> {
  const b = await box(page, `${panel} .dock-header > :first-child`);
  return { x: b.x + 20, y: b.y + b.height / 2 };
}

const placeIn = (page: Page, panel: string) =>
  page.locator(panel).evaluate((el) => el.parentElement!.id || el.parentElement!.className);

test("the column gets wider, the drawing gives up the room, and it is remembered", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  const canvasBefore = (await box(page, "#canvas-host")).width;
  const col = await box(page, "#right-panel");
  expect(col.width).toBe(250);

  await drag(page, { x: col.x + 3, y: 500 }, { x: col.x - 147, y: 500 });
  expect((await box(page, "#right-panel")).width).toBeCloseTo(400, -1);
  const wide = (await box(page, "#right-panel")).width;
  expect(canvasBefore - (await box(page, "#canvas-host")).width).toBeCloseTo(wide - 250, 0);
  // The canvas was redrawn at its new size, not stretched.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const c = document.getElementById("scene") as HTMLCanvasElement;
        return Math.round(c.width / devicePixelRatio - c.getBoundingClientRect().width);
      }),
    )
    .toBe(0);
  // The Toolpaths tab is the same column.
  await page.locator('.rtab[data-tab="cam"]').click();
  expect((await box(page, "#cambar")).width).toBeGreaterThan(380);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  expect((await box(page, "#right-panel")).width).toBe(wide);

  // A small window never lets it cover the drawing.
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.evaluate((key) => localStorage.setItem(key, '{"rightWidth":700}'), StorageKeys.panelLayout);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  await expect.poll(async () => (await box(page, "#right-panel")).width).toBeLessThan(470);
});

test("a panel floats, stays on both tabs, docks left, and goes back with one click", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  const layers = "#layersbar";
  const start = await title(page, layers);

  // Dragged about inside its own column, it stays there.
  await drag(page, start, { x: start.x + 30, y: start.y - 60 });
  expect(await placeIn(page, layers)).toContain("rtab-content");

  // Out over the drawing it floats, under the pointer.
  await drag(page, start, { x: 700, y: 300 });
  expect(await placeIn(page, layers)).toBe("float-dock");
  const at = await title(page, layers);
  expect(Math.abs(at.y - 300)).toBeLessThan(6);
  await page.locator('.rtab[data-tab="cam"]').click();
  await expect(page.locator(layers)).toBeVisible();
  await expect(page.locator("#propertiesbar")).toBeHidden();

  // It works out there.
  const rows = page.locator(`${layers} .layer-row`);
  const before = await rows.count();
  await page.locator(`${layers} .layers-content > .btn`).click();
  await expect.poll(() => rows.count()).toBeGreaterThan(before);

  // On a smaller window it is moved in, so its title can still be reached.
  await drag(page, at, { x: 1050, y: 800 });
  expect((await title(page, layers)).y).toBeGreaterThan(780);
  await page.setViewportSize({ width: 1024, height: 620 });
  await expect.poll(async () => (await title(page, layers)).y).toBeLessThan(600);
  expect((await title(page, layers)).x).toBeLessThan(1000);
  // Back on the big one, it is back where it was put.
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(async () => (await title(page, layers)).y).toBeGreaterThan(780);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  expect(await placeIn(page, layers)).toBe("float-dock");
});

test("the menu docks on the left, a drag docks on either side, and one click puts it back", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  const props = "#propertiesbar";
  await page.locator(`${props} .dock-move`).click();
  await page.locator(".ctxmenu .fmenu-item", { hasText: "On the left" }).click();
  expect(await placeIn(page, props)).toBe("left-dock-column");
  const left = await box(page, "#left-dock");
  const canvas = await box(page, "#canvas-host");
  expect(left.x + left.width).toBeLessThanOrEqual(canvas.x + 1);

  // From left to right by its title.
  const right = await box(page, "#right-panel");
  await drag(page, await title(page, props), { x: right.x + 60, y: 400 });
  expect(await placeIn(page, props)).toContain("rtab-content");
  await expect(page.locator("#left-dock")).toBeHidden();

  // And onto the drawing's left edge, with no column there yet.
  const main = await box(page, "#main-area");
  await drag(page, await title(page, props), { x: main.x + 8, y: 400 });
  expect(await placeIn(page, props)).toBe("left-dock-column");
  await page.locator(`${props} .dock-back`).click();
  expect(await placeIn(page, props)).toContain("rtab-content");
  // Still above the other two, and under the stock card.
  expect(await page.locator('.rtab-content[data-panel="draw"] > *').evaluateAll((els) => els.map((e) => e.id || e.className))).toEqual([
    "design-stock",
    "propertiesbar",
    "variablesbar",
    "layersbar",
  ]);
});

test("with every panel out the Design tab goes, and comes back with the first one", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  const design = page.locator('.rtab[data-tab="draw"]');
  const move = async (panel: string, to: string) => {
    await page.locator(`${panel} .dock-move`).click();
    await page.locator(".ctxmenu .fmenu-item", { hasText: to }).click();
  };
  await move("#propertiesbar", "On the left");
  await move("#variablesbar", "On the left");
  // One left: nothing changes yet.
  await expect(design).toHaveClass(/active/);
  await move("#layersbar", "Floating over the drawing");
  await expect(design).toBeHidden();
  await expect(page.locator(".design-stock")).toBeHidden();
  await expect(page.locator("#cambar")).toBeVisible();

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  await expect(design).toBeHidden();
  await expect(page.locator("#cambar")).toBeVisible();

  // Opening a design leaves the start screen; then a panel is put back, and is in view.
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await page.locator("#layersbar .dock-back").click();
  await expect(design).toHaveClass(/active/);
  await expect(page.locator(".rtab-content #layersbar")).toBeVisible();

  // Dropped on the column while it shows Toolpaths, it does not vanish behind them.
  await page.locator('.rtab[data-tab="cam"]').click();
  const right = await box(page, "#right-panel");
  await drag(page, await title(page, "#propertiesbar"), { x: right.x + 60, y: 400 });
  await expect(page.locator(".rtab-content #propertiesbar")).toBeVisible();
});

test("Project Settings and Toolpaths move too, work out there, and the empty column goes", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  const move = async (panel: string, to: string) => {
    await page.locator(`${panel} .dock-move`).click();
    await page.locator(".ctxmenu .fmenu-item", { hasText: to }).click();
  };
  const cam = page.locator('.rtab[data-tab="cam"]');
  await cam.click();
  await move("#settingsbar", "On the left");
  await move("#cambar", "Floating over the drawing");
  // The Toolpaths tab has nothing left, so Design is showing.
  await expect(cam).toBeHidden();
  await expect(page.locator("#propertiesbar")).toBeVisible();
  // The stock link opens Project Settings where it is now.
  await page.locator(".design-stock-link").click();
  await expect(page.locator("#left-dock #settingsbar .settings-content")).toBeVisible();
  await expect(page.locator("#propertiesbar")).toBeVisible();

  const canvasBefore = (await box(page, "#canvas-host")).width;
  for (const p of ["#propertiesbar", "#variablesbar", "#layersbar"]) await move(p, "On the left");
  expect((await page.locator("#right-panel").boundingBox())?.width ?? 0).toBe(0);
  await expect.poll(async () => (await box(page, "#canvas-host")).width).toBeCloseTo(canvasBefore + 250, -1);

  // Add a toolpath from the floating panel: its dialog opens on screen.
  await page.locator("#cambar button", { hasText: "Add Toolpath" }).first().click();
  const dialog = page.locator(".tp-dialog").first();
  await expect(dialog).toBeVisible();
  const d = (await dialog.boundingBox())!;
  expect(d.x).toBeGreaterThan(500);
  expect(d.x + d.width).toBeLessThanOrEqual(1400);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  expect((await page.locator("#right-panel").boundingBox())?.width ?? 0).toBe(0);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  // Dropped on the window's right edge, the column opens again, on Toolpaths.
  await drag(page, await title(page, "#cambar"), { x: 1392, y: 400 });
  expect((await box(page, "#right-panel")).width).toBe(250);
  await expect(page.locator(".rtab-content #cambar")).toBeVisible();
  await expect(page.locator('.rtab[data-tab="draw"]')).toBeHidden();
});

test("floating at the larger interface size follows the pointer, and Variables finds its panel", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.addInitScript((key) => localStorage.setItem(key, "larger"), StorageKeys.uiScale);
  await newProject(page);
  await page.locator('.rtab[data-tab="draw"]').click();
  const grab = await title(page, "#variablesbar");
  await drag(page, grab, { x: 600, y: 420 });
  const now = await title(page, "#variablesbar");
  expect(Math.abs(now.x - 600)).toBeLessThan(6);
  expect(Math.abs(now.y - 420)).toBeLessThan(8);

  // The fx button goes to the panel, without changing tabs for it.
  await page.locator('.rtab[data-tab="cam"]').click();
  await page.locator("#constraintbar .vars-btn").click();
  await expect(page.locator("#variablesbar .vars-content > .btn")).toBeFocused();
  await expect(page.locator('.rtab[data-tab="cam"]')).toHaveClass(/active/);
});

for (const size of ["normal", "larger"]) {
  test(`a floating panel is resized by its corner and keeps the size (${size})`, async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.addInitScript(([key, v]) => localStorage.setItem(key, v), [StorageKeys.uiScale, size]);
    await newProject(page);
    const vars = "#variablesbar";
    await drag(page, await title(page, vars), { x: 500, y: 300 });
    const b = await box(page, vars);
    const corner = { x: b.x + b.width - 5, y: b.y + b.height - 5 };
    await drag(page, corner, { x: corner.x + 120, y: corner.y + 90 });
    const big = await box(page, vars);
    expect(Math.abs(big.width - b.width - 120)).toBeLessThan(6);
    expect(Math.abs(big.height - b.height - 90)).toBeLessThan(6);

    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), StorageKeys.panelLayout))
      .toMatch(/"height":\d/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const after = await box(page, vars);
    expect(after.width).toBeCloseTo(big.width, 0);
    expect(after.height).toBeCloseTo(big.height, 0);
    expect(after.x).toBeCloseTo(big.x, 0);

    // Folded, it is only its title; unfolded, it has its size back.
    await page.evaluate(() => document.querySelector<HTMLButtonElement>("#variablesbar .vars-toggle")!.click());
    expect((await box(page, vars)).height).toBeLessThan(80);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>("#variablesbar .vars-toggle")!.click());
    expect((await box(page, vars)).height).toBeCloseTo(big.height, 0);
  });
}
