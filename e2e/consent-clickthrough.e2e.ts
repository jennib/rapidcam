import { expect, test } from "@playwright/test";
import { acceptDisclaimer } from "./appFixture";

/**
 * The analytics banner is a top-layer popover, so it paints above every dialog that is not itself
 * top-layer. At 1366x768 (the commonest laptop screen) it covered New Project's Cancel and Create
 * Project: a first-time user opened the dialog and could not press its button. It used to be
 * tested the other way round ("the banner is visible with New Project open, and answering it must
 * not dismiss the dialog"), which pinned the overlap as the intended design.
 *
 * It now steps aside while any dialog is open and returns when the last one closes. This plain
 * `@playwright/test` `test` (not appFixture's) is deliberate: the banner is the thing under test.
 */

test("the analytics banner never sits on a dialog's buttons, and is answerable once the dialog closes", async ({
  page,
}) => {
  // The laptop size where it went wrong, and the one most people have.
  await page.setViewportSize({ width: 1366, height: 768 });
  // The safety notice is a different first-run screen; this spec is about the banner.
  await acceptDisclaimer(page);
  await page.goto("/");

  await expect
    .poll(() =>
      page.evaluate(
        () => "__app" in window && Boolean((window as unknown as { __app: unknown }).__app),
      ),
    )
    .toBe(true);

  // Welcome screen -> New Project
  const welcome = page.locator(".welcome-backdrop");
  await expect(welcome).toBeVisible();
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();

  const newProjectDialog = page.locator("#npd-backdrop");
  await expect(newProjectDialog).toBeVisible();

  // The banner exists (the user has not answered it) but must not be showing over the dialog.
  const consentBanner = page.locator("#analytics-consent-banner");
  await expect(consentBanner).toHaveCount(1);
  await expect(consentBanner).toBeHidden();

  // The control that matters: the centre of Create Project is the button, not the banner. Asserting
  // only "the banner is hidden" would pass just as well if the banner were removed altogether.
  const create = newProjectDialog.locator(".tp-apply-btn");
  await expect(create).toBeVisible();
  const hit = await create.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return top === el || el.contains(top);
  });
  expect(hit, "the Create Project button is the topmost thing at its own centre").toBe(true);

  await create.click();
  await expect(newProjectDialog).toHaveCount(0);

  // With the dialog gone the banner is back, and answering it works.
  await expect(consentBanner).toBeVisible();
  await consentBanner.getByRole("button", { name: "No thanks" }).click();
  await expect(consentBanner).toHaveCount(0);
});
