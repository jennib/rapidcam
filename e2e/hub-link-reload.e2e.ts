/**
 * A design opened from rcamhub stays linked across a page reload.
 *
 * Its own spec (and Chromium only, unlike the layout specs beside it): this is about
 * what is stored and restored, which does not differ between engines, and a real
 * reload plus an IndexedDB write is slow enough that running it twice buys cost, not
 * signal.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";
import { seed, stubHub } from "./hubStub";

/**
 * A design opened from rcamhub is still THAT design after the page is reloaded.
 *
 * The link is kept with the autosave draft, so it comes back through "Restore
 * Unsaved Draft". Before this, a reload made the next Save a duplicate (a "-2").
 * The control matters as much: a document that was never a hub design must come
 * back UNlinked, or Save would offer to write it over one.
 */
type App = { project: { currentFileName: string; markDirty(): void; markClean(): void; flushAutosave(): Promise<void> } };
const flushDraft = (page: Page) =>
  page.evaluate(async () => {
    const p = (window as unknown as { __app: App }).__app.project;
    p.markDirty();
    await p.flushAutosave(); // the write autosave does, now rather than in 2s
    p.markClean(); // so the reload is not held by the unsaved-work prompt
  });
const currentName = (page: Page) =>
  page.evaluate(() => (window as unknown as { __app: App }).__app.project.currentFileName);
/**
 * Wait for a document to have loaded. The ceiling is explicit because the default
 * (5s) is not a decision: this is a hub fetch or an IndexedDB restore after a real
 * page reload, under two Playwright workers and a second browser, and it returns the
 * moment the name is right — so it costs a passing run nothing and only changes how
 * long a genuine failure takes to report.
 */
const loaded = (page: Page, name: string) =>
  expect.poll(() => currentName(page), { timeout: 20_000 }).toBe(name);
const openSaveDialog = async (page: Page) => {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByText("Save to rcamhub…").click();
  return page.locator(".feedback-dialog");
};

test("a hub design is still linked after a reload: Restore Unsaved Draft, then Save offers the next version", async ({ page }) => {
  await stubHub(page, { puts: [] });
  await seed(page, { tokens: true, recents: 2 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.getByRole("tab", { name: "rcamhub" }).click();
  await page.locator('.welcome-hub-panel [data-slug="design-1"]').click();
  await loaded(page, "Hub Design 1");
  await flushDraft(page);

  await page.reload();
  await waitForApp(page);
  await page.locator(".welcome-card-restore").click();
  await loaded(page, "Hub Design 1");

  const dialog = await openSaveDialog(page);
  await expect(dialog).toContainText("Saving over “Hub Design 1” (draft) as version 4.");
});

test("control: a document that was never a hub design comes back unlinked", async ({ page }) => {
  await stubHub(page, { puts: [] });
  await seed(page, { tokens: true, recents: 2 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-example-card", { hasText: "Keychain Tag" }).click();
  await loaded(page, "Keychain Tag");
  await flushDraft(page);

  await page.reload();
  await waitForApp(page);
  await page.locator(".welcome-card-restore").click();
  await loaded(page, "Keychain Tag");

  const dialog = await openSaveDialog(page);
  await expect(dialog.getByRole("button", { name: "Save to rcamhub" })).toBeVisible();
  await expect(dialog).not.toContainText("Saving over");
});
