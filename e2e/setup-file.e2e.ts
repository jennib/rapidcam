/**
 * File ▸ My Setup, in two real copies of the app: what one saves, the other has
 * after loading it, and Undo puts the other back. The checks on the file itself
 * are in test/setupFile.test.ts.
 */
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/** Firefox and Safari have no save picker: every save there is a download, which a test can read. */
async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    delete (window as any).showSaveFilePicker;
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

async function mySetup(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: "My Setup" }).first().hover();
  await page.locator(".fmenu-flyout .fmenu-item", { hasText: item }).click();
}

const tools = (page: Page) =>
  page.evaluate((key) => (JSON.parse(localStorage.getItem(key) ?? "[]") as { name: string }[]).map((t) => t.name), StorageKeys.toolLibrary);

test("a setup saved in one copy loads in another, and Undo takes it back", async ({ page, browser }) => {
  await open(page);

  // The first copy: a controller, travel and start G-code set in Machine Settings, and a tool renamed.
  await page.getByRole("button", { name: /^Machine/ }).click();
  const settings = page.locator(".post-settings-dialog");
  await settings.locator("select").nth(1).selectOption("smoothie");
  await settings.locator(".post-settings-field", { hasText: "Bed travel X" }).locator("input").fill("1220");
  await settings.locator(".post-settings-field", { hasText: "Bed travel Y" }).locator("input").fill("2440");
  await page.locator(".post-settings-buttons .btn-primary").click();
  await page.evaluate(async (start) => {
    localStorage.setItem(start, "G54 ; my offset");
    const { loadLibrary, saveLibrary } = await import("/src/cam/toolLibrary.ts" as string);
    const [first, ...rest] = loadLibrary();
    saveLibrary([{ ...first, name: "My favourite bit" }, ...rest]);
  }, StorageKeys.gcodeCustomStart);
  const download = page.waitForEvent("download");
  await mySetup(page, "Save My Setup");
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^RapidCAM setup \d{4}-\d\d-\d\d\.rcamsetup$/);
  await expect(page.locator(".toast")).toContainText("Setup saved");
  const text = await readFile(await file.path(), "utf8");

  // The second copy: its own storage, as another browser or the desktop app has.
  const context = await browser.newContext();
  const other = await context.newPage();
  try {
    await open(other);
    const machine = other.getByRole("button", { name: /^Machine/ });
    await expect(machine).toContainText("GRBL");
    const chooser = other.waitForEvent("filechooser");
    await mySetup(other, "Load My Setup");
    await (await chooser).setFiles({ name: "mine.rcamsetup", mimeType: "", buffer: Buffer.from(text) });
    const dialog = other.locator(".setup-file-dialog");
    await expect(dialog).toContainText("Machine travel: not set → 1220 mm × 2440 mm");
    await expect(dialog).toContainText("Smoothieware");
    await expect(dialog.locator(".setup-file-code")).toHaveText("G54 ; my offset");
    // Nothing in the file for these, so they cannot be ticked.
    await expect(dialog.locator('input[name="laser"]')).toBeDisabled();
    await expect(dialog.locator('input[name="tools"]')).toBeChecked();
    // Both have the built-in tools, opened or not.
    const before = await tools(other);
    expect(before.length).toBeGreaterThan(1);
    expect(before, "nothing is stored before Load").not.toContain("My favourite bit");
    await expect(dialog).toContainText(`In the file: ${before.length}. Here now: ${before.length}.`);

    await dialog.getByRole("button", { name: "Load", exact: true }).click();
    await expect(dialog).toContainText("Setup loaded.");
    await expect(machine).toContainText("Smoothieware");
    expect(await tools(other)).toContain("My favourite bit");
    expect(await other.evaluate(() => (window as any).__app.project.isDirty), "the design is untouched").toBe(false);

    await dialog.getByRole("button", { name: "Undo" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(machine).toContainText("GRBL");
    expect(await tools(other)).toEqual(before);
  } finally {
    await context.close();
  }
});

test("a setup file dropped on the start screen opens the same dialog", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    const text = JSON.stringify({ format: "rapidcam-setup", version: 1, settings: { machineBed: "300x200" }, plugins: [] });
    dt.items.add(new File([text], "shop.rcamsetup"));
    for (const kind of ["dragenter", "dragover", "drop"])
      document.body.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  const dialog = page.locator(".setup-file-dialog");
  await expect(dialog).toContainText("300 mm × 200 mm");
  // Nothing can be clicked while the start screen is up, so it has to be gone.
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Load", exact: true }).click();
  await expect(dialog).toContainText("Setup loaded.");
  expect(await page.evaluate((key) => localStorage.getItem(key), StorageKeys.machineBed)).toBe("300x200");
});
