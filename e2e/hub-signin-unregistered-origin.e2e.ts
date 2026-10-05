import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * "Save to rcamhub" on an address the hub's OAuth client does not know.
 *
 * Supabase accepts only registered redirect URIs and answers anything else, in the sign-in popup,
 * with a bare `{"code":400,"msg":"invalid redirect_uri"}` page. Found when someone tried it on a
 * *.vercel.app deployment URL: a window of raw JSON, nothing to act on. The dialog now says so
 * before opening anything.
 *
 * This server is 127.0.0.1:5173. The registered origin is localhost:5173. To Supabase those are
 * different origins, so 127.0.0.1 is genuinely an unregistered address, with no stand-in needed.
 */

/** The hub answers signed-out, and offers its categories and licences. No real network. */
async function stubHub(page: Page): Promise<void> {
  await page.route("**/api/me", (r) => r.fulfill({ status: 401, body: "" }));
  await page.route("**/api/vocabularies**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        categories: [{ slug: "signs", label: "Signs" }],
        licenses: [{ id: "cc0", label: "CC0", commercial: true }],
      }),
    }),
  );
}

async function openSaveToHub(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await waitForApp(page);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByText("Save to rcamhub…").click();
}

test("on an address the hub does not know, the dialog says so and opens no window", async ({
  page,
}) => {
  let popups = 0;
  page.on("popup", () => popups++);
  await stubHub(page);
  await openSaveToHub(page, APP_URL);

  const signIn = page.getByRole("button", { name: "Sign in to rcamhub" });
  await expect(signIn).toBeVisible();
  await expect(signIn).toBeDisabled();
  // And it must LOOK disabled: a bright, unclickable button reads as broken.
  const opacity = Number(await signIn.evaluate((el) => getComputedStyle(el).opacity));
  expect(opacity, "a disabled button is dimmed").toBeLessThan(0.7);
  await expect(page.getByText(/not set up for this address \(127\.0\.0\.1:5173\)/)).toBeVisible();
  await expect(page.getByText(/open it at rapidcam\.app/)).toBeVisible();

  // Forcing the click past the disabled state must still open nothing.
  await signIn.click({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
  expect(popups, "no sign-in window may open from an unregistered address").toBe(0);
});

test("control: on a registered address the same dialog offers sign-in", async ({ page }) => {
  await stubHub(page);
  await openSaveToHub(page, "http://localhost:5173/");

  const signIn = page.getByRole("button", { name: "Sign in to rcamhub" });
  await expect(signIn).toBeVisible();
  await expect(signIn).toBeEnabled();
  // Control for the dimming check above: an enabled button is not dimmed. Pointer away first, or a
  // hover (which is 0.88 by design) could land on it.
  await page.mouse.move(900, 700);
  const opacity = Number(await signIn.evaluate((el) => getComputedStyle(el).opacity));
  expect(opacity).toBe(1);
  await expect(page.getByText(/not set up for this address/)).toHaveCount(0);
});
