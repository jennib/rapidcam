import { describe, expect, it } from "vitest";
import {
  formatThumbnailBlock,
  formatThumbnailBlocks,
  insertThumbnailBlock,
} from "../src/cam/gcodeThumbnail";

/** The 8-byte PNG signature, base64-encoded. */
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG = Buffer.from(PNG_BYTES).toString("base64");

describe("formatThumbnailBlock", () => {
  it("opens with a size + exact base64-length header and closes with thumbnail end", () => {
    const block = formatThumbnailBlock({ width: 16, height: 16 }, PNG);
    const lines = block.split("\n");
    expect(lines[0]).toBe(`; thumbnail begin 16x16 ${PNG.length}`);
    expect(lines.at(-1)).toBe("; thumbnail end");
  });

  it("wraps at 76 chars and reassembles to the input base64", () => {
    const b64 = "A".repeat(200);
    const lines = formatThumbnailBlock({ width: 256, height: 256 }, b64).split("\n");
    for (const line of lines.slice(1, -1)) {
      expect(line.startsWith("; ")).toBe(true);
      expect(line.length - 2).toBeLessThanOrEqual(76);
    }
    expect(
      lines
        .slice(1, -1)
        .map((l) => l.slice(2))
        .join(""),
    ).toBe(b64);
  });

  it("decodes back to the original PNG bytes", () => {
    const lines = formatThumbnailBlock({ width: 16, height: 16 }, PNG).split("\n");
    const b64 = lines
      .slice(1, -1)
      .map((l) => l.slice(2))
      .join("");
    expect(Buffer.from(b64, "base64").toString("hex")).toBe(Buffer.from(PNG_BYTES).toString("hex"));
  });
});

describe("formatThumbnailBlocks", () => {
  it("joins multiple size blocks into one string", () => {
    const out = formatThumbnailBlocks([
      { size: { width: 16, height: 16 }, base64: PNG },
      { size: { width: 256, height: 256 }, base64: PNG },
    ]);
    expect(out.split("; thumbnail end").length - 1).toBe(2);
  });
});

describe("insertThumbnailBlock", () => {
  it("inserts before the G21 setup line", () => {
    const out = insertThumbnailBlock("; RapidCAM\nG21 ; metric\nG90\n", "THUMB");
    expect(out).toBe("; RapidCAM\nTHUMB\nG21 ; metric\nG90\n");
  });

  it("falls back to the top when there is no G21", () => {
    expect(insertThumbnailBlock("; RapidCAM\nG90\n", "THUMB")).toBe("THUMB\n; RapidCAM\nG90\n");
  });

  it("is a no-op for an empty block", () => {
    const g = "G21\n";
    expect(insertThumbnailBlock(g, "")).toBe(g);
  });

  it("leaves every motion line untouched", () => {
    const g = "G21 ; metric\nG90\nG0 Z5\nG1 X10 Y10 F600\nM30\n";
    const out = insertThumbnailBlock(g, "THUMB");
    expect(out.split("\n").filter((l) => /^G[0-3] /.test(l))).toEqual(
      g.split("\n").filter((l) => /^G[0-3] /.test(l)),
    );
  });
});
