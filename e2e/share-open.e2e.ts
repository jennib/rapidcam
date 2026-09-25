import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { APP_URL, expect, openDoc, test } from "./appFixture";
import { buildOpenUrl, writeRedirectPage } from "../cli/open";
import { ORIGIN_ENTITY_ID } from "../src/model/document";

/**
 * The `rapidcam open` / MCP `open_in_app` delivery path, end to end: a share
 * URL built headlessly in Node must load in the real app, both directly and
 * via the redirect page the launcher uses to dodge OS command-line limits.
 */

const here = dirname(fileURLToPath(import.meta.url));
const exampleText = readFileSync(join(here, "..", "examples", "bolt-circle.rcam"), "utf8");

/**
 * Entities the *design* contributed — excluding the implicit WCS origin point
 * CADDocument always keeps, so this reads 0 for a document that failed to load
 * rather than 1.
 */
function loadedEntityCount(page: Page): Promise<number> {
  return page.evaluate(
    (originId) =>
      (
        window as unknown as { __app?: { project?: { doc?: { entities?: { id: string }[] } } } }
      ).__app?.project?.doc?.entities?.filter((e) => e.id !== originId).length ?? 0,
    ORIGIN_ENTITY_ID,
  );
}

test("a headlessly built share URL opens the design in the app", async ({ page }) => {
  await openDoc(page, exampleText);
  await expect.poll(() => loadedEntityCount(page)).toBeGreaterThan(0);
});

test("the redirect launcher page carries the design into the app", async ({ page }) => {
  const url = await buildOpenUrl(exampleText, APP_URL);
  const redirect = pathToFileURL(writeRedirectPage(url)).href;
  await page.goto(redirect);
  await expect.poll(() => loadedEntityCount(page), { timeout: 15_000 }).toBeGreaterThan(0);
});

/**
 * The claim the whole old-domain redirect rests on, finally driven.
 *
 * `vercel.json` 308s all of app.rcamhub.com to rapidcam.app so that share links
 * copied while the app lived there keep working. (Until 2026-09-24 the redirect
 * ran the other way; the claim, and this test, are the same either way.) That only holds because of a browser
 * behaviour nobody here controls: a share link carries its design in the URL
 * **fragment**, a fragment is never sent to the server, and the browser
 * re-applies it to a redirect target that has no fragment of its own.
 *
 * That was asserted in the changelog, in docs/hosting.md and in two commit
 * messages before anything tested it. It happens to be true — but "happens to
 * be true" is not a guard, and the failure mode is silent: swap the redirect
 * for a rewrite, or give the destination a fragment of its own, and every share
 * link ever copied stops carrying its design, with nothing going red.
 *
 * No network here. The old host is intercepted and answered with the same 308
 * the real config serves.
 */
test("a share link copied before the rename survives the redirect", async ({ page }) => {
  await page.route(
    (url) => url.host === "app.rcamhub.com",
    (route) => route.fulfill({ status: 308, headers: { location: APP_URL } }),
  );

  const oldUrl = await buildOpenUrl(exampleText, "https://app.rcamhub.com/");
  await page.goto(oldUrl);

  // The design arrived, which is the only proof that matters — the app clears
  // the fragment once it has read the payload, so inspecting location.hash
  // afterwards would report a working link as broken.
  await expect.poll(() => loadedEntityCount(page), { timeout: 15_000 }).toBeGreaterThan(0);
  expect(new URL(page.url()).origin).toBe(new URL(APP_URL).origin);
});

/**
 * Negative control for the test above, and a real hazard in its own right.
 *
 * A redirect target that carries its OWN fragment wins: the browser does not
 * merge them, it drops the original. So the assertion above is only meaningful
 * if it can fail — and this is the specific edit that would break it.
 */
test("the control: a destination with its own fragment drops the design", async ({ page }) => {
  await page.route(
    (url) => url.host === "app.rcamhub.com",
    (route) => route.fulfill({ status: 308, headers: { location: `${APP_URL}#other=1` } }),
  );

  const oldUrl = await buildOpenUrl(exampleText, "https://app.rcamhub.com/");
  await page.goto(oldUrl);
  await page.waitForFunction(() => "__app" in window, undefined, { timeout: 15_000 });

  // Nothing but the implicit origin point: the payload never arrived.
  await expect.poll(() => loadedEntityCount(page)).toBe(0);
});
