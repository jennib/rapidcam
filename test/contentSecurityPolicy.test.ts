import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { CONTENT_SECURITY_POLICY, PLUGIN_SANDBOX_PATHS } from "../electron/contentSecurityPolicy";

/**
 * The website and the desktop app send the same Content-Security-Policy, from one source
 * (electron/contentSecurityPolicy.ts). This holds vercel.json to it, and pins the mode:
 * report-only until a run shows no violations. An enforcing header is a deliberate change
 * that this test should block.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const vercel = JSON.parse(readFileSync(join(repoRoot, "vercel.json"), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

/**
 * The headers vercel.json sends for `path`, keyed by lowercased name. A `source` is
 * read as a regular expression anchored at both ends, which is what Vercel's
 * path-to-regexp makes of every source in this file (groups, alternation, a
 * lookahead, no named parameters).
 */
function headersFor(path: string): Map<string, string> {
  return new Map(
    vercel.headers
      .filter((h) => new RegExp(`^${h.source}$`).test(path))
      .flatMap((h) => h.headers.map((x) => [x.key.toLowerCase(), x.value] as const)),
  );
}

/** Pages that must carry the app's policy: the app, its docs, a plugin file, a bundle. */
const APP_PAGES = ["/", "/index.html", "/docs/plugins.md", "/plugins/example-flange.js", "/assets/index-abc.js"];

/** A policy as directive name -> source list. */
function directivesOf(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...sources] = d.split(/\s+/);
        return [name, sources] as const;
      }),
  );
}

const directives = directivesOf(CONTENT_SECURITY_POLICY);

describe("Content-Security-Policy", () => {
  it("vercel.json sends the shared policy, as report-only, on the app's pages", () => {
    for (const path of APP_PAGES) {
      expect(headersFor(path).get("content-security-policy-report-only"), path).toBe(
        CONTENT_SECURITY_POLICY,
      );
    }
  });

  // The sandbox page enforces its own, stricter policy in a meta tag, and needs its
  // inline script and blob: workers. This policy there, once enforced, would stop
  // every plugin, and the e2e suite (on the Vite dev server) sends no headers to see it.
  it("vercel.json sends no app policy to the plugin sandbox page, at either path", () => {
    for (const path of PLUGIN_SANDBOX_PATHS) {
      const sent = headersFor(path);
      // The control: the page does match the site-wide rules, so absence means excluded.
      expect(sent.get("x-frame-options"), path).toBe("SAMEORIGIN");
      expect(sent.has("content-security-policy-report-only"), path).toBe(false);
      expect(sent.has("content-security-policy"), path).toBe(false);
    }
  });

  it("the excluded paths are the sandbox page the app really loads", () => {
    expect(existsSync(join(repoRoot, "public/plugin-sandbox.html"))).toBe(true);
    const host = readFileSync(join(repoRoot, "src/plugins/sandboxHost.ts"), "utf8");
    expect(host).toContain("plugin-sandbox.html");
    expect(PLUGIN_SANDBOX_PATHS).toContain("/plugin-sandbox.html");
    // Vercel's cleanUrls serves it at the bare name, after a redirect.
    expect((vercel as unknown as { cleanUrls?: boolean }).cleanUrls).toBe(true);
    expect(PLUGIN_SANDBOX_PATHS).toContain("/plugin-sandbox");
  });

  it("does not enforce yet: no Content-Security-Policy header anywhere in vercel.json", () => {
    const names = vercel.headers.flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
    // The control: the report-only name IS in the list, so this checks the exact name.
    expect(names).toContain("content-security-policy-report-only");
    expect(names).not.toContain("content-security-policy");
  });

  it("never allows inline or eval script", () => {
    const script = directives.get("script-src") ?? [];
    expect(script).toContain("'self'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
  });

  it("names its fallbacks: everything unnamed is the app's own origin, and no plugins", () => {
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
  });

  it("allows the image origins the app uses, and no others", () => {
    expect(directives.get("img-src")).toEqual(["'self'", "data:", "blob:", "https://cdn.buymeacoffee.com"]);
  });

  it("connect-src names every service the app calls", () => {
    const connect = directives.get("connect-src") ?? [];
    for (const origin of [
      "'self'",
      "https://kwppgbnlorfoogchthls.supabase.co", // hub sign-in and tokens
      "https://rcamhub.com", // open and save designs
      "https://us.i.posthog.com", // analytics
      "https://api.github.com", // update check fallback
      "https://cdn.jsdelivr.net", // font files for the Google catalogue; plugin files at a tag
      "https://rapidcam.app", // the plugin list, from the desktop app
    ]) {
      expect(connect, origin).toContain(origin);
    }
  });

  it("does not allow a bare wildcard host in any directive", () => {
    for (const [name, sources] of directives) {
      for (const source of sources) {
        expect(source, `${name} ${source}`).not.toBe("*");
        expect(source, `${name} ${source}`).not.toMatch(/^https?:\/\/\*$/);
      }
    }
  });
});
