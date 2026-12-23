/**
 * A stand-in for rcamhub.com for the specs that drive the real app against it: no
 * network, no account. What is real is the app — its layout, its sign-in state
 * (tokens in localStorage), and everything it does with the hub's answers.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL } from "./appFixture";

export const HUB = "https://rcamhub.com";
export const EXAMPLE = JSON.parse(
  readFileSync(fileURLToPath(new URL("../examples/bolt-circle.rcam", import.meta.url)), "utf8"),
);

// As the hub's renderer writes it: with the namespace, and in currentColor.
export const THUMB =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="none" stroke="currentColor"><circle cx="5" cy="5" r="3"/></svg>';
export const designs = Array.from({ length: 5 }, (_, i) => ({
  slug: `design-${i + 1}`,
  title: `Hub Design ${i + 1}`,
  status: i % 2 ? "published" : "draft",
  updatedAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
  thumbnailSvg: THUMB,
}));

/** CORS for a cross-origin fetch with an Authorization header, which preflights. */
export const cors = {
  "access-control-allow-origin": new URL(APP_URL).origin,
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
};

export async function stubHub(page: Page, saved: { puts: unknown[] }): Promise<void> {
  // A design list refused with a 401 makes the app renew its token, at the real
  // sign-in server unless it is answered here: how long the row under test took
  // to appear was then up to the network. The seeded token cannot be renewed.
  await page.route("**/auth/v1/oauth/token", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: cors })
      : route.fulfill({
          status: 400,
          headers: cors,
          contentType: "application/json",
          body: JSON.stringify({ error: "invalid_grant" }),
        }),
  );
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
export async function seed(page: Page, opts: { tokens: boolean; recents: number }): Promise<void> {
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

