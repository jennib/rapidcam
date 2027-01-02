/**
 * "Did it come out right?" (ui/partQuestion.ts) in a real browser. The start screen is a
 * native modal: whatever is outside it is under it and cannot be clicked, and a DOM test
 * has no idea of that. What the card asks and sends is test/partQuestionCard.test.ts.
 */
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test } from "./appFixture";

/**
 * A visit some hours after an export. The question only comes up where its answer can be
 * sent, and a test run has analytics off, so that one check is answered for it. Nothing is
 * sent: the library is never loaded.
 */
async function visitAfterExport(page: Page, hours: number): Promise<void> {
  const check = "return initialised && analyticsOn();";
  await page.route("**/src/analytics.ts*", async (route) => {
    const res = await route.fetch();
    const code = await res.text();
    expect(code, "the line this test answers for").toContain(check);
    await route.fulfill({ response: res, body: code.replace(check, "return true;") });
  });
  await page.addInitScript(
    ({ key, hours }) => {
      if (window !== window.top) return;
      const facts = { operations: ["pocket"], operation_count: 1, machine: "mill", to: "file", app_version: "3.5.0" };
      const part = { name: "Kitchen sign", at: Date.now() - hours * 3_600_000, facts };
      localStorage.setItem(key, JSON.stringify({ part }));
    },
    { key: StorageKeys.partQuestion, hours },
  );
  await page.goto(APP_URL);
  await expect(page.locator(".welcome-backdrop")).toBeVisible();
}

test("asked on the start screen, and carried into the drawing when that goes", async ({ page }) => {
  await visitAfterExport(page, 5);
  const card = page.locator(".part-question");
  await expect(card).toContainText("Did “Kitchen sign” come out right?");
  // It is news in a corner: Enter must still start a drawing.
  await expect(page.locator(".welcome-card").first()).toBeFocused();

  // A click is refused if anything lies over the button or the modal makes it inert.
  await card.getByRole("button", { name: "Not quite" }).click();
  await card.getByLabel("Too deep, or not deep enough").check();

  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator("#canvas-host > .part-question")).toBeVisible();
  await expect(card.getByLabel("Too deep, or not deep enough")).toBeChecked();

  // Letters are tools out there, but not in here.
  await card.getByPlaceholder("What happened?").fill("");
  await card.getByPlaceholder("What happened?").pressSequentially("rcl");
  await expect(card.getByPlaceholder("What happened?")).toHaveValue("rcl");
  await expect.poll(() => page.evaluate("window.__app.tools.active.id")).toBe("select");

  await card.getByRole("button", { name: "Send" }).click();
  await expect(card).toContainText("Every answer is read");
  await expect(card).toHaveCount(0);
});

test("not asked while the part may still be on the machine", async ({ page }) => {
  await visitAfterExport(page, 0.5);
  // Long enough for the card of the test above to be up; there is nothing to wait for here.
  await page.waitForTimeout(1500);
  await expect(page.locator(".part-question")).toHaveCount(0);
});
