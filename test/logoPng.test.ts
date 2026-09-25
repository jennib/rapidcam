import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * The logo exists twice: public/rapidcam-logo.svg (what the app draws) and
 * public/rapidcam-logo.png (the 2x raster on brand green, which /rcam-logo.png
 * redirects to). The PNG used to be made by hand; `npm run logo:png` now
 * renders it from the SVG. This pins the SVG's words and the PNG's shape. It
 * does NOT prove the PNG was regenerated after the last SVG edit: re-run the
 * script whenever the SVG changes, then look at the result.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the logo's subtitle says what the app is: CAD / CAM, not the old 'vector editor'", () => {
  const svg = readFileSync(join(repoRoot, "public", "rapidcam-logo.svg"), "utf8");
  expect(svg).not.toMatch(/vector editor/i);
  expect(svg).toMatch(/>CAD \/ CAM<\/text>/);
});

test("rapidcam-logo.png is a real PNG at 2x the SVG's 360 x 80", () => {
  const png = readFileSync(join(repoRoot, "public", "rapidcam-logo.png"));
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(png.readUInt32BE(16)).toBe(720);
  expect(png.readUInt32BE(20)).toBe(160);
});
