import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards the link-preview card as a FILE.
 *
 * Every previous failure of this asset was silent. It shipped once as a JPEG
 * with a `.png` extension — which most scrapers reject, so the card simply did
 * not appear, and nothing anywhere said why. It later kept a retired
 * positioning claim, and at the rename it was the last surface still reading
 * the old brand, because its words are pixels and no grep reaches them.
 *
 * Nothing here can check that the card LOOKS right; that needs eyes on
 * `npm run og:card`. What it can check is the two things that failed quietly:
 * the bytes really are a PNG, and the dimensions really are the ones Open Graph
 * expects. The card's wording is policed separately, as a text surface, by
 * `positioningClaims.test.ts` reading the generator's source.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const card = readFileSync(join(repoRoot, "public", "rapidcam-og.png"));

/** The 8-byte PNG signature. A JPEG starts `FF D8 FF`, which is the bug. */
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("the Open Graph card", () => {
  it("is genuinely a PNG, not another format wearing the extension", () => {
    expect(card.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  });

  it("is 1200x630, the size Open Graph consumers expect", () => {
    // IHDR is always the first chunk: 8-byte signature, 4-byte length, the type
    // tag, then width and height as big-endian uint32s.
    expect(card.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(card.readUInt32BE(16)).toBe(1200);
    expect(card.readUInt32BE(20)).toBe(630);
  });

  it("is a plausible size for a rendered card, not a stub or a stray asset", () => {
    // A truncated or placeholder file would still pass the header checks above.
    expect(card.byteLength).toBeGreaterThan(20_000);
    expect(card.byteLength).toBeLessThan(2_000_000);
  });

  it("is the file index.html actually points at", () => {
    // The card can be perfect and still never be fetched. This is the join
    // between the asset and the tag that advertises it.
    const html = readFileSync(join(repoRoot, "index.html"), "utf8");
    expect(html).toContain('content="https://rapidcam.app/rapidcam-og.png"');
    expect(html).toContain('name="twitter:image"');
  });
});
