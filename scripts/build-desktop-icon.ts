/**
 * Render `build/icon.png`, the desktop app's icon, from `public/icon.svg`.
 *
 * electron-builder derives every platform's icon from this one file — the
 * macOS `.icns`, the Windows `.ico` and the Linux PNG set — and it needs at
 * least 512×512; 1024 is what the macOS set is built from.
 *
 * The artwork is drawn at 824 px inside a transparent 1024 canvas: Apple's icon
 * grid, which is why a full-bleed square looks oversized in a Mac dock next to
 * every other app. Windows and Linux icons are the same file, and the margin
 * reads as ordinary padding there.
 *
 * Run: `npm run desktop:icon`. NOT part of `build` — the output is a committed
 * binary, like the OG card, re-run only when the icon changes.
 * `test/desktopBuild.test.ts` guards its format and size.
 */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export const ICON_SIZE = 1024;
const ART_SIZE = 824;

async function main(): Promise<void> {
  const svg = readFileSync(join(repoRoot, "public", "icon.svg"), "utf8")
    .replace(/width="\d+"/, `width="${ART_SIZE}"`)
    .replace(/height="\d+"/, `height="${ART_SIZE}"`);
  const pad = (ICON_SIZE - ART_SIZE) / 2;
  const html = `<!doctype html><html><body style="margin:0;background:transparent">
<div style="width:${ICON_SIZE}px;height:${ICON_SIZE}px;padding:${pad}px;box-sizing:border-box">${svg}</div>
</body></html>`;

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: ICON_SIZE, height: ICON_SIZE } });
    await page.setContent(html);
    await page.screenshot({
      path: join(repoRoot, "build", "icon.png"),
      omitBackground: true,
      clip: { x: 0, y: 0, width: ICON_SIZE, height: ICON_SIZE },
    });
  } finally {
    await browser.close();
  }
  console.log("wrote build/icon.png");
}

void main();
