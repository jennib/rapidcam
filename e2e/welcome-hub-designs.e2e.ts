/**
 * "Your designs" on the start screen — the Recent | rcamhub tabs.
 *
 * Only an e2e can see the thing most likely to go wrong: the Start column is
 * already as tall as a populated start screen can be at the smallest window (the
 * welcome-gallery spec exists because a third block there made it scroll), so the
 * rcamhub list has to SHARE Recent's slot without making anything taller, on
 * either tab. Layout is invisible to happy-dom, which is why the unit tests
 * cannot say it.
 *
 * The hub is stubbed (no network, no account); what is real is the app: its
 * layout, its sign-in state (tokens in localStorage), and the open -> linked ->
 * Save-to-rcamhub path across the start screen, ProjectManager and the dialog.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

const HUB = "https://rcamhub.com";
const EXAMPLE = JSON.parse(
  readFileSync(fileURLToPath(new URL("../examples/bolt-circle.rcam", import.meta.url)), "utf8"),
);

// As the hub's renderer writes it: with the namespace, and in currentColor.
const THUMB =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="none" stroke="currentColor"><circle cx="5" cy="5" r="3"/></svg>';
const designs = Array.from({ length: 5 }, (_, i) => ({
  slug: `design-${i + 1}`,
  title: `Hub Design ${i + 1}`,
  status: i % 2 ? "published" : "draft",
  updatedAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
  thumbnailSvg: THUMB,
}));

/** CORS for a cross-origin fetch with an Authorization header, which preflights. */
const cors = {
  "access-control-allow-origin": new URL(APP_URL).origin,
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
};

async function stubHub(page: Page, saved: { puts: unknown[] }): Promise<void> {
  await page.route(`${HUB}/api/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });

    if (url.pathname === "/api/me") return json({ username: "jenni", displayName: null });
    if (url.pathname === "/api/vocabularies") {
      return json({
        categories: [{ slug: "signs", label: "Signs" }],
        licenses: [{ id: "CC-BY-4.0", label: "CC BY 4.0", commercial: true }],
      });
    }
    if (url.pathname === "/api/designs") return json({ username: "jenni", designs });
    const m = /^\/api\/designs\/([^/]+)$/.exec(url.pathname);
    if (m && req.method() === "GET") {
      const d = designs.find((x) => x.slug === m[1]);
      return d
        ? json({ ...d, username: "jenni", version: 3, rcam: { ...EXAMPLE, name: d.title } })
        : json({ error: "not found" }, 404);
    }
    if (m && req.method() === "PUT") {
      saved.puts.push(JSON.parse(req.postData() ?? "{}"));
      return json({ version: 4, url: `${HUB}/designs/jenni/${m[1]}` });
    }
    return json({ error: "unstubbed" }, 404);
  });
}

/** Sign in (tokens), and give the start screen some recents, before the app boots. */
async function seed(page: Page, opts: { tokens: boolean; recents: number }): Promise<void> {
  await page.addInitScript(
    ({ tokensKey, recentsKey, withTokens, n, example }) => {
      if (withTokens) {
        localStorage.setItem(
          tokensKey,
          JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3_600_000 }),
        );
      }
      if (n > 0) {
        const rows = Array.from({ length: n }, (_, i) => ({
          name: `Recent ${i + 1}`,
          savedAt: Date.now() - (i + 1) * 86_400_000,
          data: example,
        }));
        localStorage.setItem(recentsKey, JSON.stringify(rows));
      }
    },
    {
      tokensKey: StorageKeys.hubAuth,
      recentsKey: StorageKeys.recents,
      withTokens: opts.tokens,
      n: opts.recents,
      example: EXAMPLE,
    },
  );
}

/**
 * What the welcome-gallery spec measures, plus where the examples start.
 *
 * After the card's scale-in animation has finished: getBoundingClientRect() is the
 * ANIMATED size, and a measurement taken part-way through it is 1-2% small — which
 * is exactly how a first version of this spec "found" rows of 47.3px on one tab and
 * 48px on the other. Nothing in the layout differed; the clock did.
 */
async function measure(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  return page.evaluate(() => {
    const card = document.querySelector(".welcome-container")!.getBoundingClientRect();
    const scrollers = [...document.querySelectorAll<HTMLElement>(".welcome-backdrop, .welcome-backdrop *")]
      .filter((el) => {
        const o = getComputedStyle(el).overflowY;
        return (o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight + 1;
      })
      .map((el) => el.className.split(" ")[0]);
    const start = document.querySelector(".welcome-section--start") as HTMLElement;
    const stack = document.querySelector(".welcome-tab-stack")?.getBoundingClientRect();
    const link = document.querySelector<HTMLElement>(".welcome-hub-all");
    return {
      // The heading row: a link that wraps makes it two lines tall.
      headerHeight: document.querySelector(".welcome-tabs")!.getBoundingClientRect().height,
      linkHeight: link && link.offsetParent !== null ? link.getBoundingClientRect().height : null,
      top: card.top,
      bottom: card.bottom,
      h: innerHeight,
      scrollers,
      startHeight: start.getBoundingClientRect().height,
      stackHeight: stack?.height ?? 0,
      gridTop: document.querySelector(".welcome-example-grid")!.getBoundingClientRect().top,
      rowsCut: [...document.querySelectorAll(".welcome-recent-item")].filter(
        (r) => (r as HTMLElement).offsetParent !== null && r.getBoundingClientRect().bottom > card.bottom + 1,
      ).length,
    };
  });
}

test("the rcamhub tab shares Recent's slot: nothing grows, on either tab, at the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 620 });
  await stubHub(page, { puts: [] });
  await seed(page, { tokens: true, recents: 5 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await expect(page.locator(".welcome-tab")).toHaveCount(2);

  const recent = await measure(page);
  expect(recent.top, "the card's top is off-screen").toBeGreaterThanOrEqual(-1);
  expect(recent.bottom, "the card runs past the bottom").toBeLessThanOrEqual(recent.h + 1);
  expect(recent.scrollers, "something other than the gallery scrolls").toEqual(["welcome-example-grid"]);
  expect(recent.rowsCut).toBe(0);

  await page.getByRole("tab", { name: "rcamhub" }).click();
  await expect(page.locator(".welcome-hub-panel .welcome-recent-item")).toHaveCount(5);
  // The thumbnails must actually DECODE: a broken <img> is still an <img>, and this
  // layout spec cannot tell the difference by size alone (a screenshot is how a
  // missing namespace was found).
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLImageElement>(".welcome-hub-panel .welcome-recent-thumb img")].map(
          (i) => i.complete && i.naturalWidth > 0,
        ),
      ),
    )
    .toEqual([true, true, true, true, true]);
  const hub = await measure(page);
  expect(hub.bottom).toBeLessThanOrEqual(hub.h + 1);
  expect(hub.scrollers).toEqual(["welcome-example-grid"]);
  expect(hub.rowsCut, "a hub row is cut off").toBe(0);

  // Switching tabs must not move anything beside it.
  expect(hub.headerHeight, "the heading row grew (a wrapped link?)").toBeCloseTo(recent.headerHeight, 0);
  expect(hub.linkHeight, "'See all' wrapped onto a second line").toBeLessThan(20);
  expect(hub.startHeight).toBeCloseTo(recent.startHeight, 0);
  expect(hub.gridTop).toBeCloseTo(recent.gridTop, 0);
  expect(hub.stackHeight).toBeGreaterThan(0);
  expect(hub.stackHeight).toBeCloseTo(recent.stackHeight, 0);
});

test("opening a hub design from the start screen links it, so Save writes the next version", async ({ page }) => {
  const saved = { puts: [] as { baseVersion?: number; status?: string; changelog?: string }[] };
  await stubHub(page, saved);
  await seed(page, { tokens: true, recents: 2 });
  await page.goto(APP_URL);
  await waitForApp(page);

  await page.getByRole("tab", { name: "rcamhub" }).click();
  await page.locator('.welcome-hub-panel [data-slug="design-1"]').click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __app: { project: { currentFileName: string } } }).__app.project.currentFileName))
    .toBe("Hub Design 1");

  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByText("Save to rcamhub…").click();
  const dialog = page.locator(".feedback-dialog");
  await expect(dialog).toContainText("Saving over “Hub Design 1” (draft) as version 4.");

  await dialog.locator('input[type="text"]').fill("from the start screen");
  await dialog.getByRole("button", { name: "Save version 4" }).click();
  await expect(dialog).toContainText("Saved as version 4");
  expect(saved.puts).toHaveLength(1);
  expect(saved.puts[0]).toMatchObject({ baseVersion: 3, changelog: "from the start screen" });
});

test("the hub pill names who is signed in, without crowding the top bar at the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 620 });
  await stubHub(page, { puts: [] });
  // The longest handle the hub allows (32 characters), not the friendly case.
  const LONGEST = "jennifer-the-maker-of-many-thing";
  expect(LONGEST).toHaveLength(32);
  await page.route(`${HUB}/api/me`, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: cors })
      : route.fulfill({
          status: 200,
          headers: cors,
          contentType: "application/json",
          body: JSON.stringify({ username: LONGEST, displayName: null }),
        }),
  );
  await seed(page, { tokens: true, recents: 0 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-example-card", { hasText: "V-Carve Sign" }).scrollIntoViewIfNeeded();
  await page.locator(".welcome-example-card", { hasText: "V-Carve Sign" }).click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);

  const pill = page.locator("#topbar .hub-link");
  await expect(pill.locator(".hub-link-user")).toHaveText(LONGEST);
  await expect(pill).toHaveAttribute("title", new RegExp(`Signed in as ${LONGEST}\.`));
  // Capped, with an ellipsis, rather than pushing the pill (and the language menu) off the bar.
  const userBox = await pill.locator(".hub-link-user").evaluate((e) => e.getBoundingClientRect().width);
  expect(userBox).toBeLessThanOrEqual(85);

  const fit = await page.evaluate(() => {
    const bar = document.querySelector("#topbar") as HTMLElement;
    const lang = document.querySelector("#topbar .language-menu-btn")!.getBoundingClientRect();
    return { overflow: bar.scrollWidth > bar.clientWidth + 1, langRight: lang.right, w: innerWidth };
  });
  expect(fit.overflow, "the top bar overflows with the name shown").toBe(false);
  expect(fit.langRight).toBeLessThanOrEqual(fit.w);
});

test("nobody who is not signed in is offered anything new where signing in cannot work — and a first-timer never is", async ({ page }) => {
  // This server is 127.0.0.1:5173; the registered sign-in origin is localhost:5173.
  await stubHub(page, { puts: [] });
  await seed(page, { tokens: false, recents: 3 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await expect(page.locator(".welcome-recent-item")).toHaveCount(3);
  await expect(page.locator(".welcome-tabs")).toHaveCount(0);
  await expect(page.locator(".welcome-hub-panel")).toHaveCount(0);
  await expect(page.locator("#topbar .hub-link-user")).toBeHidden();
});

/**
 * The sign-in row is two sentences in a 240px column, in every language. Its title
 * and description used to be one line each, cut off with an ellipsis ("Connectez-vous
 * pour voir v…"), which hides the one thing the row exists to say. Only a browser
 * can tell: the unit tests have no layout.
 *
 * Reached here as someone who HAS a token the hub no longer accepts (a 401 on the
 * list), because that is the signed-out state that shows on this server — a
 * returning visitor with no token is offered the tab only on a registered address,
 * and this one is 127.0.0.1.
 */
for (const [code, name] of [
  ["en", "English"],
  ["fr", "French"],
  ["es", "Spanish"],
] as const) {
  test(`the sign-in row's words are not cut off, in ${name}, at the smallest window`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 620 });
    await stubHub(page, { puts: [] });
    await page.route(`${HUB}/api/designs?*`, (route) =>
      route.request().method() === "OPTIONS"
        ? route.fulfill({ status: 204, headers: cors })
        : route.fulfill({ status: 401, headers: cors, contentType: "application/json", body: "{}" }),
    );
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [StorageKeys.locale, code]);
    await seed(page, { tokens: true, recents: 5 });
    await page.goto(APP_URL);
    await waitForApp(page);

    await page.locator(".welcome-tab").last().click();
    const row = page.locator(".welcome-hub-signin");
    await expect(row).toBeVisible();
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

    const clipped = await row.evaluate((r) =>
      [...r.querySelectorAll<HTMLElement>(".welcome-recent-name, .welcome-recent-meta")].map((el) => ({
        text: el.textContent,
        cut: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
      })),
    );
    expect(clipped.length).toBe(2);
    for (const c of clipped) expect(c.cut, `cut off: "${c.text}"`).toBe(false);

    // And wrapping it must not make anything else scroll.
    const m = await measure(page);
    expect(m.bottom).toBeLessThanOrEqual(m.h + 1);
    expect(m.scrollers).toEqual(["welcome-example-grid"]);
  });
}
