/**
 * Render the desktop app's artwork into `build/`:
 *
 *   icon.png              1024×1024  the app icon, from `public/icon.svg`
 *   installerSidebar.bmp   164×314   the Windows installer's welcome/finish panel
 *   installerHeader.bmp    150×57    the Windows installer's header on inner pages
 *
 * electron-builder derives every platform's icon from `icon.png` — the macOS
 * `.icns`, the Windows `.ico` and the Linux PNG set — and it needs at least
 * 512×512; 1024 is what the macOS set is built from. The artwork is drawn at
 * 824 px inside a transparent 1024 canvas: Apple's icon grid, which is why a
 * full-bleed square looks oversized in a Mac dock next to every other app.
 *
 * The installer images replace NSIS's stock blue panel. NSIS reads only BMP, and
 * a browser cannot save one, so they are drawn on a canvas in headless Chromium,
 * the pixels are read back, and the 24-bit BMP is written here — the format is a
 * 54-byte header and bottom-up BGR rows padded to four bytes, which is less code
 * than a dependency. The wordmark is drawn in the app's own bundled Roboto, as
 * the OG card is, so a regeneration on another machine is the same image.
 *
 * Run: `npm run desktop:icon`. NOT part of `build` — the outputs are committed
 * binaries, like the OG card, re-run only when the art changes.
 * `test/desktopBuild.test.ts` guards their formats and sizes.
 */
import { chromium, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export const ICON_SIZE = 1024;
const ART_SIZE = 824;
export const SIDEBAR = { width: 164, height: 314 } as const;
export const HEADER = { width: 150, height: 57 } as const;

/**
 * The Microsoft Store package's tile images, by the names electron-builder's
 * AppX target looks for in `build/appx/`. `art` is how much of the shorter side
 * the mark fills — Windows pads tiles itself, so a full-bleed mark looks cramped.
 */
export const STORE_TILES = [
  { file: "StoreLogo.png", width: 50, height: 50, art: 0.9 },
  { file: "Square44x44Logo.png", width: 44, height: 44, art: 0.9 },
  { file: "SmallTile.png", width: 71, height: 71, art: 0.7 },
  { file: "Square150x150Logo.png", width: 150, height: 150, art: 0.66 },
  { file: "LargeTile.png", width: 310, height: 310, art: 0.66 },
  { file: "Wide310x150Logo.png", width: 310, height: 150, art: 0.66 },
] as const;

/** The brand palette — the same values as the OG card and `rapidcam-logo.svg`. */
const C = {
  ground: "#0b241d",
  mid: "#0f3329",
  glow: "#227a64",
  mint: "#5dcaa5",
  pale: "#e1f5ee",
  gold: "#fac775",
};

/** A 24-bit, bottom-up BMP from RGBA pixels (alpha dropped: the art is opaque). */
export function encodeBmp(width: number, height: number, rgba: Uint8Array): Buffer {
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowBytes * height;
  const buf = Buffer.alloc(54 + pixelBytes);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(54 + pixelBytes, 2);
  buf.writeUInt32LE(54, 10); // pixel data offset
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bits per pixel
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeInt32LE(2835, 38); // 72 dpi
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * width * 4;
    const dst = 54 + y * rowBytes;
    for (let x = 0; x < width; x++) {
      buf[dst + x * 3] = rgba[src + x * 4 + 2];
      buf[dst + x * 3 + 1] = rgba[src + x * 4 + 1];
      buf[dst + x * 3 + 2] = rgba[src + x * 4];
    }
  }
  return buf;
}

/**
 * Draw one piece of installer art on a canvas and return its pixels.
 * `layout` names where the icon goes and how the wordmark is set.
 */
async function drawArt(
  page: Page,
  size: { width: number; height: number },
  layout: "sidebar" | "header",
): Promise<Uint8Array> {
  const iconSvg = readFileSync(join(repoRoot, "public", "icon.svg"), "utf8");
  const bold = readFileSync(join(repoRoot, "public", "fonts", "roboto-bold.woff2")).toString("base64");
  const regular = readFileSync(join(repoRoot, "public", "fonts", "roboto-regular.woff2")).toString(
    "base64",
  );
  const data = await page.evaluate(
    async ({ size, layout, iconSvg, bold, regular, C }) => {
      const faces = [
        new FontFace("RcamArt", `url(data:font/woff2;base64,${bold})`, { weight: "700" }),
        new FontFace("RcamArt", `url(data:font/woff2;base64,${regular})`, { weight: "400" }),
      ];
      for (const f of faces) document.fonts.add(await f.load());

      const cv = document.createElement("canvas");
      cv.width = size.width;
      cv.height = size.height;
      const g = cv.getContext("2d")!;

      const bg = g.createRadialGradient(
        size.width / 2,
        size.height * 0.3,
        0,
        size.width / 2,
        size.height * 0.3,
        size.height,
      );
      bg.addColorStop(0, C.glow);
      bg.addColorStop(0.42, C.mid);
      bg.addColorStop(1, C.ground);
      g.fillStyle = bg;
      g.fillRect(0, 0, size.width, size.height);

      const img = new Image();
      img.src = `data:image/svg+xml;base64,${btoa(iconSvg)}`;
      await img.decode();

      /** "Rapid" pale, "CAM" gold, as the wordmark is everywhere else. */
      const wordmark = (x: number, y: number, px: number, align: "center" | "left") => {
        g.font = `700 ${px}px RcamArt`;
        g.textBaseline = "alphabetic";
        const a = g.measureText("Rapid").width;
        const b = g.measureText("CAM").width;
        const left = align === "center" ? x - (a + b) / 2 : x;
        g.fillStyle = C.pale;
        g.fillText("Rapid", left, y);
        g.fillStyle = C.gold;
        g.fillText("CAM", left + a, y);
      };

      if (layout === "sidebar") {
        const s = 96;
        g.drawImage(img, (size.width - s) / 2, 58, s, s);
        wordmark(size.width / 2, 190, 26, "center");
        g.font = "400 11px RcamArt";
        g.fillStyle = C.mint;
        g.textAlign = "center";
        g.fillText("Parametric CAD/CAM", size.width / 2, 212);
        g.fillText("for desktop CNC", size.width / 2, 227);
      } else {
        const s = 41;
        g.drawImage(img, 8, (size.height - s) / 2, s, s);
        wordmark(56, 35, 19, "left");
      }
      return Array.from(g.getImageData(0, 0, size.width, size.height).data);
    },
    { size, layout, iconSvg, bold, regular, C },
  );
  return Uint8Array.from(data);
}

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
    console.log("wrote build/icon.png");

    // Microsoft Store tiles (build/appx/). Without these electron-builder packs
    // its own "SampleAppx" placeholders, and the Store shows those as the app's
    // icon. Transparent, so the tile colour set in the Store config
    // (`appx.backgroundColor`) shows around the mark, as Windows expects.
    for (const t of STORE_TILES) {
      const box = Math.round(Math.min(t.width, t.height) * t.art);
      await page.setViewportSize({ width: t.width, height: t.height });
      await page.setContent(
        `<!doctype html><html><body style="margin:0;background:transparent;width:${t.width}px;height:${t.height}px;display:flex;align-items:center;justify-content:center">${svg
          .replace(/width="\d+"/, `width="${box}"`)
          .replace(/height="\d+"/, `height="${box}"`)}</body></html>`,
      );
      await page.screenshot({
        path: join(repoRoot, "build", "appx", t.file),
        omitBackground: true,
        clip: { x: 0, y: 0, width: t.width, height: t.height },
      });
      console.log(`wrote build/appx/${t.file} (${t.width}×${t.height})`);
    }

    await page.setContent("<!doctype html><html><body></body></html>");
    // tsx compiles with esbuild's keepNames, which wraps named functions in a
    // `__name(fn, "name")` helper that exists in Node but not in the page that
    // page.evaluate ships the drawing code to.
    await page.evaluate("globalThis.__name = (fn) => fn");
    for (const [name, size, layout] of [
      ["installerSidebar.bmp", SIDEBAR, "sidebar"],
      ["installerHeader.bmp", HEADER, "header"],
    ] as const) {
      const rgba = await drawArt(page, size, layout);
      writeFileSync(join(repoRoot, "build", name), encodeBmp(size.width, size.height, rgba));
      console.log(`wrote build/${name} (${size.width}×${size.height})`);
    }
  } finally {
    await browser.close();
  }
}

// Only when run as a script: the test imports encodeBmp and the sizes.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
