import { expect, test } from "@playwright/test";
import { acceptDisclaimer, waitForApp } from "./appFixture";

/**
 * The safety notice comes before anything else on the first launch, and nothing behind it is
 * reachable until it is agreed to. A plain `@playwright/test` `test` on purpose: this spec is
 * about the notice, so it must NOT have the fixture's agreement pre-recorded.
 */

test("a fresh launch shows the notice first; nothing is reachable until it is agreed to, and the agreement persists", async ({
  page,
}) => {
  await page.goto("/");
  await waitForApp(page);

  const gate = page.locator(".disclaimer-backdrop");
  await expect(gate).toBeVisible();
  // The welcome screen waits behind the notice, not under it.
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);

  // Escape does not dismiss it.
  await page.keyboard.press("Escape");
  await expect(gate).toBeVisible();

  // Agree stays disabled until the box is ticked.
  const agree = page.locator(".disclaimer-agree");
  await expect(agree).toBeDisabled();
  await page.locator(".disclaimer-check").check();
  await expect(agree).toBeEnabled();
  await agree.click();

  await expect(gate).toHaveCount(0);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();

  // The agreement is remembered: a relaunch goes straight to the welcome screen.
  await page.reload();
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();
  await expect(page.locator(".disclaimer-backdrop")).toHaveCount(0);
});

test("Help → Safety & Disclaimer reopens the notice read-only, with no box to tick", async ({
  page,
}) => {
  await acceptDisclaimer(page);
  await page.goto("/");
  await waitForApp(page);

  // Dismiss the welcome screen through New Project, accepting its defaults.
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);

  await page.locator("button.btn", { hasText: /^Help$/ }).click();
  await page.locator(".fmenu-item", { hasText: "Safety & Disclaimer" }).click();

  const notice = page.locator(".disclaimer-backdrop");
  await expect(notice.locator("h2")).toHaveText("Safety & Disclaimer");
  await expect(notice.locator(".disclaimer-check")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(0);
});
