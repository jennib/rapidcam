import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards `vercel.json` against the mistakes that only show up as a failed
 * deployment.
 *
 * Vercel validates that file against a schema whose sections are all
 * `additionalProperties: false`, and a violation does not degrade — the whole
 * deployment is rejected with "Configuration error" before anything builds. So
 * the feedback arrives by email, minutes later, attached to a commit that
 * looked fine locally and passed every check here.
 *
 * That is exactly what happened: a `//` key was added to each redirect to
 * explain it, which is a trick `package.json` tolerates and this file does not.
 * The rationale now lives in `docs/hosting.md`, where prose is allowed.
 *
 * The key lists below are copied from https://openapi.vercel.sh/vercel.json
 * (read 2026-09-09). They are a duplicate of Vercel's schema and can drift —
 * but the alternative is a network fetch inside the test suite, which is worse.
 * If Vercel adds a key and you want it, add it here too; the failure direction
 * is safe (it complains about something new rather than passing something bad).
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const raw = readFileSync(join(repoRoot, "vercel.json"), "utf8");

const ALLOWED = {
  redirects: ["source", "destination", "permanent", "statusCode", "has", "missing", "env"],
  headers: ["source", "headers", "has", "missing"],
  rewrites: [
    "source",
    "destination",
    "statusCode",
    "has",
    "missing",
    "env",
    "respectOriginCacheControl",
    "transforms",
  ],
} as const;

interface VercelConfig {
  redirects?: Record<string, unknown>[];
  headers?: Record<string, unknown>[];
  rewrites?: Record<string, unknown>[];
}

describe("vercel.json", () => {
  it("is parseable JSON", () => {
    expect(() => JSON.parse(raw)).not.toThrow();
  });

  const cfg = JSON.parse(raw) as VercelConfig;

  it.each(Object.keys(ALLOWED))("every %s entry uses only keys Vercel accepts", (section) => {
    const entries = cfg[section as keyof VercelConfig] ?? [];
    const allowed = new Set<string>(ALLOWED[section as keyof typeof ALLOWED]);
    for (const [i, entry] of entries.entries()) {
      const bad = Object.keys(entry).filter((k) => !allowed.has(k));
      expect(bad, `${section}[${i}] — Vercel rejects the whole deployment for this`).toEqual([]);
    }
  });

  /**
   * Positive control. The assertion above is "this list is empty", which passes
   * just as well when there are no entries to check at all — so prove there is
   * real content, and that a planted bad key would actually be caught.
   */
  it("the check has something to check, and would catch a stray key", () => {
    expect(cfg.redirects?.length ?? 0).toBeGreaterThan(0);
    expect(cfg.headers?.length ?? 0).toBeGreaterThan(0);

    const allowed = new Set<string>(ALLOWED.redirects);
    const planted = { source: "/x", destination: "/y", "//": "an explanation" };
    expect(Object.keys(planted).filter((k) => !allowed.has(k))).toEqual(["//"]);
  });

  /**
   * A host pattern that also matches the redirect's own destination points the
   * app at itself, and Vercel will serve that loop happily — it is valid
   * config. Only a test can say it is wrong.
   */
  it("no host pattern matches the app's own domain", () => {
    const hosts = (cfg.redirects ?? [])
      .flatMap((r) => (r.has as { type: string; value: string }[] | undefined) ?? [])
      .filter((h) => h.type === "host")
      .map((h) => h.value);

    expect(hosts.length, "no host rules found — did the redirects change?").toBeGreaterThan(0);
    for (const pattern of hosts) {
      expect(
        new RegExp(pattern).test("rapidcam.app"),
        `host pattern ${pattern} matches the app itself — infinite redirect`,
      ).toBe(false);
    }
  });

  /**
   * The two hosts that must send people to rapidcam.app, checked by what the
   * patterns MATCH rather than how they are written: an unescaped `.` matches
   * any character, and escaping has been eaten on the way into this file more
   * than once (a heredoc turned `\\.` into `.` while this very rule was being
   * written). `appXrcamhub.com` is the tell — only a sloppy pattern matches it.
   */
  it("app.rcamhub.com and www.rapidcam.app redirect, exactly those hosts", () => {
    const hosts = (cfg.redirects ?? [])
      .flatMap((r) => (r.has as { type: string; value: string }[] | undefined) ?? [])
      .filter((h) => h.type === "host")
      .map((h) => new RegExp(h.value));
    const redirected = (host: string) => hosts.some((re) => re.test(host));

    expect(redirected("app.rcamhub.com")).toBe(true);
    expect(redirected("www.rapidcam.app")).toBe(true);
    for (const host of [
      "rapidcam.app",
      "appXrcamhub.com",
      "wwwXrapidcam.app",
      "x.app.rcamhub.com",
    ]) {
      expect(redirected(host), host).toBe(false);
    }
  });

  /**
   * `/:path*` does NOT match the root on Vercel. This was measured, not
   * assumed: with the rule live, `rapidcam.app/foo` returned 308 while
   * `rapidcam.app/` returned 200 — cache-busted and with `Cache-Control:
   * no-cache`, so it was the rule and not a stale edge response.
   *
   * That is the worst path to miss. A share link is `<host>/#d=<design>`, and a
   * fragment is never sent to the server, so EVERY share link is a request for
   * `/`. Missing it left the app serving from the old origin — the two-origin
   * storage split that these redirects exist to prevent.
   *
   * So a host that redirects its paths must also redirect its root, explicitly.
   */
  it("every redirected host also redirects its own root", () => {
    const hostOf = (r: Record<string, unknown>) =>
      ((r.has as { type: string; value: string }[] | undefined) ?? [])
        .filter((h) => h.type === "host")
        .map((h) => h.value)
        .join("|");

    const redirects = cfg.redirects ?? [];
    const wildcardHosts = new Set(
      redirects
        .filter((r) => typeof r.source === "string" && (r.source as string).includes(":path"))
        .map(hostOf)
        .filter(Boolean),
    );
    const rootHosts = new Set(
      redirects
        .filter((r) => r.source === "/")
        .map(hostOf)
        .filter(Boolean),
    );

    expect(
      wildcardHosts.size,
      "no wildcard host rules found — did redirects change?",
    ).toBeGreaterThan(0);
    for (const host of wildcardHosts) {
      expect(
        rootHosts.has(host),
        `${host} redirects its paths but not "/" — every share link is a request for "/"`,
      ).toBe(true);
    }
  });

  /**
   * The old domain is gone for good, so its hop should be cached by browsers.
   *
   * There is deliberately nothing here about the apex: `rcamhub.com` is served
   * by the landing project and never reaches this one, so a rule for it would
   * be dead config. See docs/hosting.md for what to add if that ever changes.
   */
  it("the old domain's redirect is permanent", () => {
    // app.rcamhub.com since the move back to rapidcam.app (2026-09-24). Vercel
    // sends these with `max-age=0, must-revalidate`, so "permanent" does not
    // mean browsers pin it forever — the reverse move (rapidcam.app pointing
    // HERE) was undone without leaving anyone in a redirect loop.
    const oldDomain = (cfg.redirects ?? []).filter((r) =>
      ((r.has as { value: string }[] | undefined) ?? []).some((h) =>
        new RegExp(h.value).test("app.rcamhub.com"),
      ),
    );
    expect(
      oldDomain.length,
      "no app.rcamhub.com rules found — did redirects change?",
    ).toBeGreaterThan(0);
    for (const r of oldDomain) expect(r.permanent).toBe(true);
  });

  it("carries no rule for a host this project never receives", () => {
    const hosts = (cfg.redirects ?? [])
      .flatMap((r) => (r.has as { value: string }[] | undefined) ?? [])
      .map((h) => h.value);
    // Compare BEHAVIOUR, not text. An earlier version of this checked string
    // equality against "^rcamhub\.com$" — but in a TS string literal `\.`
    // collapses to `.`, so it compared against a pattern nobody writes and
    // passed against the very rule it was meant to catch.
    for (const pattern of hosts) {
      expect(
        new RegExp(pattern).test("rcamhub.com"),
        `${pattern} matches the apex, which is served by the landing project and never reaches here`,
      ).toBe(false);
    }
  });
});
