/**
 * Tripwire for the product's positioning claims.
 *
 * RapidCAM is closed source (see LICENSE) and is no longer described as free.
 * Both claims had been spread across marketing copy, the shipped UI and even
 * the pixels of the social card, so removing them once is not the same as
 * keeping them gone — "free, open-source, browser-based CAD/CAM" is exactly the
 * phrasing anyone would reach for when rewriting a tagline.
 *
 * `free` still has a legitimate technical sense here (a free DOF; a part cut
 * free of the blank), so this guards the CLAIM, not the word: the known solver
 * and CAM senses are allow-listed by phrase and anything else on a user-facing
 * surface fails. Widening that allow-list to dodge a failure is caught by the
 * detector's own positive controls at the bottom of this file.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { llmsFullText } from "../vite.config";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

/**
 * Every surface a user or a link-preview scraper actually reads, each paired
 * with a marker that proves the read returned the real file. Without the
 * marker a moved file would read as empty and every "does not contain" below
 * would pass by saying nothing — the classic vacuous negative.
 */
const SURFACES: ReadonlyArray<{ path: string; marker: string }> = [
  { path: "index.html", marker: "<title>" },
  { path: "public/llms.txt", marker: "rcamhub.com" },
  { path: "src/ui/shareDialog.ts", marker: "SHARE_TITLE" },
  { path: "src/ui/aboutDialog.ts", marker: "about-version" },
  { path: "src/ui/welcomeScreen.ts", marker: "welcome" },
  { path: "src/docs/helpContent.ts", marker: "Fully constrained" },
  { path: "README.md", marker: "# RapidCAM" },
  // The social card's words are PIXELS in the shipped .png, so they cannot be
  // read back out. Its generator is the only text form they have — which is
  // the point: the card carried a retired "free, open-source" claim for a
  // while precisely because no check could see inside it.
  { path: "scripts/build-og-card.ts", marker: "const COPY" },
];

/** Phrases that assert the project is open source. No legitimate use here. */
const SOURCE_CLAIMS: readonly RegExp[] = [
  /open[-\s]?source/i,
  /\bAGPL\b/i,
  /GNU Affero/i,
  /\bGPL-?[23]\b/i,
  /MIT Licen[cs]e/i,
  /free software/i,
  /(source|view) on github/i,
];

/**
 * The technical senses of `free` that are NOT price claims. Each is a phrase,
 * not the bare word, so a new "RapidCAM is free" cannot hide behind one.
 */
const ALLOWED_FREE: readonly RegExp[] = [
  /\bfree DOFs?\b/i, // solver vocabulary
  /\bN free\b/, // the status-bar readout, quoted in help
  /nothing about it is free\b/i, // DOF colouring, in help
  // Cutting a workpiece loose from the blank. Enumerated rather than a broad
  // /free the .../ so this stays a machining idiom and cannot swallow a price claim.
  /\bfree the (part|finished carving)\b/i,
];

/** `free` as a price claim: the bare word, minus -free compounds and freedom. */
function priceClaims(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<!-)\bfree\b/gi)) {
    const ctx = text.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, " ");
    if (!ALLOWED_FREE.some((p) => p.test(ctx))) out.push(ctx);
  }
  return out;
}

function sourceClaims(text: string): string[] {
  const out: string[] = [];
  for (const p of SOURCE_CLAIMS) {
    const m = text.match(p);
    if (m) out.push(`${p} -> ...${text.slice(Math.max(0, m.index! - 50), m.index! + 50)}...`);
  }
  return out;
}

describe("positioning claims", () => {
  it("reads every surface it claims to check", () => {
    expect(SURFACES).toHaveLength(8);
    for (const { path, marker } of SURFACES) {
      const text = read(path);
      expect(text.length, `${path} is empty`).toBeGreaterThan(200);
      expect(text, `${path} is not the file this guard expects`).toContain(marker);
    }
  });

  it.each(SURFACES.map((s) => s.path))("%s does not claim RapidCAM is open source", (path) => {
    expect(sourceClaims(read(path))).toEqual([]);
  });

  it.each(SURFACES.map((s) => s.path))("%s does not claim RapidCAM is free", (path) => {
    // A failure here is a decision, not a typo: if the new `free` is solver or
    // CAM vocabulary, add the PHRASE to ALLOWED_FREE. If it is about price, it
    // does not belong on a user-facing surface at all.
    expect(priceClaims(read(path))).toEqual([]);
  });

  it("the generated llms-full bundle carries no licence claim", () => {
    const bundle = llmsFullText();
    expect(bundle.length).toBeGreaterThan(100_000); // the real bundle, not a stub
    expect(sourceClaims(bundle)).toEqual([]);
  });

  it("package.json and LICENSE declare proprietary terms", () => {
    const pkg = JSON.parse(read("package.json")) as { license?: string; private?: boolean };
    expect(pkg.license).toBe("UNLICENSED");
    expect(pkg.private).toBe(true);

    const license = read("LICENSE");
    expect(license).toMatch(/All rights reserved/i);
    expect(license).not.toMatch(/GNU AFFERO|Affero General Public/i);
  });

  it("names the same copyright holder everywhere it is stated", () => {
    // Tutti Studios since 2026-09-25 (also the Store listing's "Developed by").
    // Before that these disagreed three ways — LICENSE and README said "rcamhub"
    // (left by the first rename's find-and-replace), the About box said
    // "RapidCAM", the installer said "RapidCAM" — and nothing noticed.
    const HOLDER = "Tutti Studios";
    for (const [path, pattern] of [
      ["LICENSE", /Copyright \(c\) \d{4} ([^.]+)\./],
      ["README.md", /Copyright \(c\) \d{4} ([^,]+), all rights reserved/],
      ["src/ui/aboutDialog.ts", /© \d{4} ([^`]+)`/],
      ["electron-builder.config.mjs", /copyright: "Copyright © \d{4} ([^"]+)"/],
    ] as const) {
      expect(read(path).match(pattern)?.[1], path).toBe(HOLDER);
    }
  });
});

/**
 * The social card states the tagline in PIXELS, where no text search reaches.
 * What is checkable is that it is the file index.html promises: the previous
 * card was a JPEG carrying a .png name at 1024x1024 while the meta declared
 * 1200x630, so scrapers laid out a preview that never matched the artwork.
 */
describe("the social card is the file index.html declares", () => {
  const png = readFileSync(join(repoRoot, "public/rapidcam-og.png"));
  const indexHtml = read("index.html");

  const declared = (prop: "width" | "height"): number => {
    const m = indexHtml.match(new RegExp(`og:image:${prop}" content="(\\d+)"`));
    expect(m, `index.html declares no og:image:${prop}`).not.toBeNull();
    return Number(m![1]);
  };

  it("is really a PNG, not another format wearing the extension", () => {
    expect(png.length).toBeGreaterThan(10_000);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it("has the pixel dimensions the meta tags advertise", () => {
    // IHDR is the first chunk: 8-byte signature, 4-byte length, 4-byte type.
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(declared("width"));
    expect(png.readUInt32BE(20)).toBe(declared("height"));
  });
});

/**
 * Positive controls. Every assertion above is a negative — it passes when it
 * finds nothing, including when it can find nothing. These drive the detectors
 * with the copy that actually shipped before the closed-source change and
 * require them to fire, so a regex that stops matching, or an ALLOWED_FREE
 * entry widened to silence a failure, fails here instead of going quiet.
 */
describe("the detectors actually detect", () => {
  it.each([
    "**Open-source CAD/CAM for desktop CNC — right in your browser.**",
    "- **Open source** — AGPL-3.0, with a commercial license available.",
    'content="RapidCAM — open-source CAD/CAM in the browser"',
    'this.externalItem("Source on GitHub", REPO_URL);',
    "This project is licensed under the GNU Affero General Public License v3.0.",
  ])("flags the source claim %#", (shipped) => {
    expect(sourceClaims(shipped).length).toBeGreaterThan(0);
  });

  it.each([
    "RapidCAM — Free Browser-Based CAD/CAM for Desktop CNC",
    "RapidCAM is a free, open-source CAD/CAM app that runs in your browser.",
    "it's free, open-source, and runs in the browser. No install, no account:",
    "> RapidCAM (https://rcamhub.com) is a free, browser-based parametric 2D CAD",
  ])("flags the price claim %#", (shipped) => {
    expect(priceClaims(shipped).length).toBeGreaterThan(0);
  });

  it("still lets the technical senses of `free` through", () => {
    expect(priceClaims("**blue** = under-defined (free DOFs remain), **normal**")).toEqual([]);
    expect(priceClaims("a through-cut that would free the part before the flip")).toEqual([]);
    expect(priceClaims("'Under-constrained · N free' with the number of degrees")).toEqual([]);
    expect(priceClaims("soot-free cut edges")).toEqual([]);
    expect(priceClaims("how much freedom it has")).toEqual([]);
  });
});
