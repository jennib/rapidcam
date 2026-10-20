import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../electron/contentSecurityPolicy";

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

/** Every header vercel.json sends on every path, keyed by lowercased name. */
const sentEverywhere = new Map(
  vercel.headers
    .filter((h) => h.source === "/(.*)")
    .flatMap((h) => h.headers.map((x) => [x.key.toLowerCase(), x.value] as const)),
);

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
  it("vercel.json sends the shared policy, as report-only, on every path", () => {
    expect(sentEverywhere.get("content-security-policy-report-only")).toBe(
      CONTENT_SECURITY_POLICY,
    );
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
      "https://cdn.jsdelivr.net", // font files for the Google catalogue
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
