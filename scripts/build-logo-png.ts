/**
 * Render public/rapidcam-logo.png from public/rapidcam-logo.svg.
 *
 *   npm run logo:png
 *
 * The PNG is the SVG on the brand green, rounded, at 2x (720 x 160): the form
 * that can be pasted where an SVG can't, and what `/rcam-logo.png` redirects
 * to. It used to be made by hand, so when the SVG's subtitle changed ("VECTOR
 * EDITOR" → "CAD / CAM") nothing regenerated it. Same pattern as the OG card
 * (build-og-card.ts): a committed binary, rebuilt by a script, guarded by a test.
 *
 * The SVG says `system-ui`, which is a different face on every OS. Here its
 * text is drawn in the app's bundled Roboto, inlined, so the PNG comes out the
 * same whoever regenerates it and no font can arrive late.
 */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The logo SVG's own box, and the scale the PNG is drawn at. */
const LOGO_WIDTH = 360;
const LOGO_HEIGHT = 80;
const LOGO_SCALE = 2;

/** Brand green: `appx.backgroundColor`, the OG card and the desktop icon use it too. */
const GREEN = "#0F6E56";

function fontFace(weight: number, file: string): string {
  const b64 = readFileSync(join(repoRoot, "public", "fonts", file)).toString("base64");
  return (
    `@font-face{font-family:'RcamLogo';font-weight:${weight};font-style:normal;` +
    `src:url(data:font/woff2;base64,${b64}) format('woff2');}`
  );
}

function html(): string {
  const svg = readFileSync(join(repoRoot, "public", "rapidcam-logo.svg"), "utf8");
  return `<!doctype html><html><head><style>
    ${fontFace(400, "roboto-regular.woff2")}${fontFace(700, "roboto-bold.woff2")}
    html,body{margin:0;background:transparent}
    .logo{width:${LOGO_WIDTH}px;height:${LOGO_HEIGHT}px;background:${GREEN};border-radius:12px;overflow:hidden}
    .logo svg{display:block}
    .logo text{font-family:'RcamLogo' !important}
  </style></head><body><div class="logo">${svg}</div></body></html>`;
}

async function buildLogoPng(outPath: string): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: LOGO_WIDTH, height: LOGO_HEIGHT },
      deviceScaleFactor: LOGO_SCALE,
    });
    await page.setContent(html(), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    // The element, transparent outside its rounded corners.
    await page.locator(".logo").screenshot({ path: outPath, type: "png", omitBackground: true });
  } finally {
    await browser.close();
  }
}

const out = join(repoRoot, "public", "rapidcam-logo.png");
await buildLogoPng(out);
console.log(`wrote ${out} (${LOGO_WIDTH * LOGO_SCALE}x${LOGO_HEIGHT * LOGO_SCALE})`);
