import { expect, test } from "@playwright/test";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import { StorageKeys } from "../src/core/storageKeys";
import { acceptDisclaimer, openDoc, waitForApp } from "./appFixture";

/**
 * The safety notice is asked for the first time a program would leave the app, not on
 * arrival: shown on launch it turned people away before they had seen anything. A plain
 * `@playwright/test` `test` on purpose: this spec is about the notice, so it must NOT have
 * the fixture's agreement pre-recorded. The consent banner is answered, as the fixture
 * does, because it is a different first-run screen.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    (key) => localStorage.setItem(key, "denied"),
    StorageKeys.analyticsConsent,
  );
  // The machine question that follows the notice is answered: it is a `.tp-backdrop`
  // too, so left open it would pass for the export screen this spec waits for.
  // e2e/machine-setup.e2e.ts is about that question.
  await page.addInitScript(
    ({ post, changer }) => {
      localStorage.setItem(post, "grbl");
      localStorage.setItem(changer, "1");
    },
    { post: StorageKeys.postMill, changer: StorageKeys.hasToolChanger },
  );
});

/** One circle with one profile: the smallest design that has a program to export. */
function oneToolpath(): string {
  const doc = new CADDocument({ width: 100, height: 100 }, "mm");
  doc.stockThickness = 10;
  const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 20));
  doc.operations.push({
    id: "op1",
    name: "outline",
    type: "profile",
    side: "outside",
    entityIds: [c.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 3,
    stepover: 0.4,
  } as never);
  return JSON.stringify(serializeDoc(doc, "one-toolpath"));
}

test("a fresh launch goes straight to the welcome screen, with no notice", async ({ page }) => {
  await page.goto("/");
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();
  await expect(page.locator(".disclaimer-backdrop")).toHaveCount(0);
});

test("a shared design opens with no notice; the first export asks, Cancel stops it, Agree lets it through and is remembered", async ({
  page,
}) => {
  await openDoc(page, oneToolpath());
  const notice = page.locator(".disclaimer-backdrop");
  const exportScreen = page.locator(".tp-backdrop");
  await expect(notice).toHaveCount(0);

  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  const generate = page.locator(".cam-gen-btn");

  // Declining (Escape) stops the export before its screen opens, and leaves the design open.
  await generate.click();
  await expect(notice).toBeVisible();
  await expect(exportScreen).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(0);
  await expect(exportScreen).toHaveCount(0);

  // It asks again, since declining is not remembered. Agree stays off until the box is ticked.
  await generate.click();
  await expect(notice).toBeVisible();
  const agree = page.locator(".disclaimer-agree");
  await expect(agree).toBeDisabled();
  await page.locator(".disclaimer-check").check();
  await agree.click();
  await expect(notice).toHaveCount(0);
  await expect(exportScreen.first()).toBeVisible();
  await exportScreen.first().locator("button", { hasText: /Cancel/i }).first().click();
  await expect(exportScreen).toHaveCount(0);

  // Remembered: a fresh page load of the same design goes straight to the export screen.
  await openDoc(page, oneToolpath());
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await generate.click();
  await expect(exportScreen.first()).toBeVisible();
  await expect(notice).toHaveCount(0);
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
