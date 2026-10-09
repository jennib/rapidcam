/**
 * `<html lang>` follows the interface's language, in a real browser.
 *
 * `test/documentLang.test.ts` pins the logic under happy-dom. This adds the two things only the
 * running app shows: the attribute is right on the page a user actually loads (the module's first
 * sync happens at boot, after index.html's own `lang="en"`), and it changes at once when the language
 * is switched through the real menu, not just when the function is called.
 */
import { StorageKeys } from "../src/core/storageKeys";
import { expect, test, waitForApp } from "./appFixture";

const htmlLang = (page: import("@playwright/test").Page) => page.locator("html");

for (const [saved, expected] of [
  ["en", "en"],
  ["fr", "fr"],
  ["es", "es"],
  ["zh-CN", "zh-CN"],
] as const) {
  test(`a saved ${saved} loads with <html lang="${expected}">`, async ({ page }) => {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
      StorageKeys.locale,
      saved,
    ]);
    await page.goto("/");
    await waitForApp(page);

    await expect(htmlLang(page)).toHaveAttribute("lang", expected);
  });
}

test("switching the language in the real menu changes <html lang> at once", async ({ page }) => {
  await page.goto("/");
  await waitForApp(page);
  await expect(htmlLang(page), "control: it starts English").toHaveAttribute("lang", "en");

  for (const [nativeName, expected] of [
    ["Français", "fr"],
    ["Español", "es"],
    ["简体中文", "zh-CN"],
    ["English", "en"],
  ] as const) {
    // The welcome dialog is open and covers the top bar, so use ITS language button; both menus
    // exist in the page, so take the item from whichever dropdown is showing.
    await page.locator(".welcome-backdrop .language-menu-btn").click();
    await page.locator(".lang-menu-item:visible", { hasText: nativeName }).click();
    await expect(htmlLang(page), `after choosing ${nativeName}`).toHaveAttribute("lang", expected);
  }
});
