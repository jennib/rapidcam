import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * The plugin sandbox page's own promises, held without a browser.
 *
 * e2e/plugins.e2e.ts drives a hostile plugin against the page in Chromium and
 * Firefox; this is the fast guard on the text that makes that pass: the
 * enforced policy, and the hash that lets the page's one inline script run.
 * Edit that script without updating the hash and the page does nothing at all
 * (the browser refuses it), which every plugin would report only as a timeout.
 */

const html = readFileSync("public/plugin-sandbox.html", "utf8");
const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? "";
const directives = new Map(
  csp
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .filter((d) => d[0])
    .map(([name, ...values]) => [name, values] as const),
);

describe("plugin-sandbox.html", () => {
  test("carries an enforced policy (a meta tag, not report-only)", () => {
    expect(csp).not.toBe("");
    expect(html).not.toMatch(/Content-Security-Policy-Report-Only/);
  });

  test("no network, no eval, nothing loaded from anywhere but blob:", () => {
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("connect-src")).toEqual(["'none'"]);
    expect(directives.get("worker-src")).toEqual(["blob:"]);
    const scriptSrc = directives.get("script-src") ?? [];
    expect(scriptSrc.filter((v) => !v.startsWith("'sha256-"))).toEqual(["blob:"]);
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline|wasm-unsafe-eval|strict-dynamic|\*/);
    for (const d of [
      "img-src",
      "style-src",
      "font-src",
      "media-src",
      "object-src",
      "frame-src",
      "base-uri",
      "form-action",
    ]) {
      expect(directives.get(d), d).toEqual(["'none'"]);
    }
  });

  test("the policy's hash is the hash of the page's one inline script", () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts).toHaveLength(1);
    expect(html.match(/<script/g)).toHaveLength(1);
    const hash = createHash("sha256").update(scripts[0]).digest("base64");
    const allowed = (directives.get("script-src") ?? []).filter((v) => v.startsWith("'sha256-"));
    expect(allowed).toEqual([`'sha256-${hash}'`]);
  });

  test("the app frames it with allow-scripts and nothing else", () => {
    const host = readFileSync("src/plugins/sandboxHost.ts", "utf8");
    const attrs = [...host.matchAll(/setAttribute\("sandbox", "([^"]*)"\)/g)].map((m) => m[1]);
    // allow-same-origin would hand the page the app's origin: its storage, its DOM.
    expect(attrs).toEqual(["allow-scripts"]);
  });
});
