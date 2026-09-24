/**
 * Render `public/rapidcam-og.png`, the social/link-preview card.
 *
 * This exists because the card kept rotting. It was produced by hand, so there
 * was nothing in the repo that said what it should look like or how to make
 * another one: it once shipped as a JPEG with a `.png` extension, it kept a
 * retired positioning claim in its pixels long after every text surface had
 * been corrected, and at the rename it was the one surface still reading
 * "RapidCAM" because its brand lives in PIXELS, where no grep can reach it.
 *
 * A tracked generator fixes all three the same way — the card becomes something
 * you re-run rather than something you remember to redraw.
 *
 * Run: `npm run og:card`. Deliberately NOT part of `build` — the output is a
 * committed asset, and regenerating it every build would churn a 280 KB binary
 * in every diff for no reason. Re-run it when the brand, tagline or domain
 * changes, and commit the result.
 *
 * `test/ogCard.test.ts` guards the output's format and dimensions, which is the
 * part that failed silently before.
 */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The card is drawn in the app's OWN bundled Roboto, inlined as a data URI,
 * rather than in `system-ui`.
 *
 * `system-ui` resolves to Segoe UI on Windows, SF Pro on macOS and whatever the
 * distro ships on Linux. That makes the card a different image depending on who
 * regenerates it — different glyph widths, so different line breaks and a
 * different centre — which is not a property you want in a committed binary
 * that is supposed to be reproducible. Inlining also removes the network from
 * the render, so there is no font that can arrive late and screenshot as a
 * fallback.
 */
function fontFace(family: string, weight: number, file: string): string {
  const b64 = readFileSync(join(repoRoot, "public", "fonts", file)).toString("base64");
  return (
    `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;` +
    `src:url(data:font/woff2;base64,${b64}) format('woff2');}`
  );
}

const FONTS =
  fontFace("RcamOg", 400, "roboto-regular.woff2") + fontFace("RcamOg", 700, "roboto-bold.woff2");

/** Open Graph's standard card size. Both numbers are asserted in the test. */
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/**
 * The brand palette, matching `public/rapidcam-logo.svg` exactly — these were
 * sampled back out of the previous card so the rebuild is a continuation of it
 * rather than a fresh guess.
 */
const C = {
  ground: "#0b241d",
  mid: "#0f3329",
  glow: "#227a64",
  mint: "#5dcaa5",
  mintLight: "#9fe1cb",
  mintDim: "#52b493",
  gold: "#fac775",
  pale: "#e1f5ee",
  hub: "#0f6e56",
};

/** Only the inlined face — no fallback, so a failure to load is VISIBLE. */
const SANS = "'RcamOg'";

/**
 * The logo's icon, lifted from `rapidcam-logo.svg` and drawn at 2x. Kept as literal
 * markup rather than an <img> of the SVG file so the card renders identically
 * headless, with no file:// loading to go wrong at screenshot time.
 */
const ICON = `
<svg width="200" height="160" viewBox="0 0 100 80" fill="none">
  <circle cx="50" cy="40" r="24" stroke="${C.mint}" stroke-width="2"/>
  <circle cx="50" cy="40" r="14" stroke="${C.mint}" stroke-width="1" stroke-dasharray="3 3"/>
  <line x1="50" y1="6" x2="50" y2="20" stroke="${C.mintLight}" stroke-width="2" stroke-linecap="round"/>
  <line x1="50" y1="60" x2="50" y2="74" stroke="${C.mintLight}" stroke-width="2" stroke-linecap="round"/>
  <line x1="16" y1="40" x2="30" y2="40" stroke="${C.mintLight}" stroke-width="2" stroke-linecap="round"/>
  <line x1="70" y1="40" x2="84" y2="40" stroke="${C.mintLight}" stroke-width="2" stroke-linecap="round"/>
  <path d="M32 56 Q50 16 68 56" stroke="${C.gold}" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="4 3"/>
  <circle cx="68" cy="56" r="3" fill="${C.gold}"/>
  <circle cx="50" cy="40" r="4" fill="${C.pale}"/>
  <circle cx="50" cy="40" r="1.8" fill="${C.hub}"/>
</svg>`;

/**
 * The card's copy. Kept here, in one place, so the wording that reaches link
 * previews is reviewable as text rather than buried in an image.
 *
 * Nothing here may claim the product costs nothing, or that its source is
 * published — it is neither (see LICENSE). `test/positioningClaims.test.ts`
 * polices that across the text surfaces but CANNOT read a PNG, so this file is
 * the only form of the card's words a check can reach. Note this comment states
 * the rule WITHOUT using the banned phrases: the file is itself one of those
 * policed surfaces, so spelling them out here would fail the very check it is
 * describing.
 */
const COPY = {
  subtitle: "Browser-Based CAD/CAM for CNC, Laser and Rotary 4th Axis",
  tertiary: "2D parametric sketch · constraints · toolpaths · G-code — no install, no account",
  domain: "rapidcam.app",
};

function html(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${FONTS}
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { width: ${OG_WIDTH}px; height: ${OG_HEIGHT}px; overflow: hidden; }
  .card {
    position: relative; width: ${OG_WIDTH}px; height: ${OG_HEIGHT}px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    font-family: ${SANS};
    background:
      radial-gradient(ellipse 70% 60% at 50% 30%, ${C.glow} 0%, ${C.mid} 42%, ${C.ground} 100%);
  }
  /* The faint machinist's grid, as on the app's canvas. */
  .grid {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(to right, rgba(93,202,165,0.07) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(93,202,165,0.07) 1px, transparent 1px);
    background-size: 37px 37px;
  }
  .frame {
    position: absolute; inset: 30px;
    border: 1px solid rgba(93,202,165,0.18); border-radius: 14px;
  }
  .icon { position: relative; margin-bottom: 26px; }
  .word {
    position: relative; font-size: 150px; font-weight: 700; letter-spacing: -3px;
    line-height: 1; color: ${C.pale};
  }
  .word span { color: ${C.gold}; }
  .subtitle {
    position: relative; margin-top: 30px;
    font-size: 37px; font-weight: 400; color: ${C.mintLight};
  }
  .tertiary {
    position: relative; margin-top: 20px;
    font-size: 21px; font-weight: 400; color: ${C.mintDim};
  }
  .domain {
    position: relative; margin-top: 28px;
    font-size: 26px; font-weight: 700; letter-spacing: 3px; color: ${C.gold};
  }
  </style></head><body>
    <div class="card">
      <div class="grid"></div>
      <div class="frame"></div>
      <div class="icon">${ICON}</div>
      <div class="word">Rapid<span>CAM</span></div>
      <div class="subtitle">${COPY.subtitle}</div>
      <div class="tertiary">${COPY.tertiary}</div>
      <div class="domain">${COPY.domain}</div>
    </div>
  </body></html>`;
}

export async function buildOgCard(outPath: string): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: OG_WIDTH, height: OG_HEIGHT } });
    await page.setContent(html(), { waitUntil: "load" });
    // Without this the shot can land while the inlined faces are still being
    // applied, silently capturing a fallback.
    await page.evaluate(() => document.fonts.ready);
    // Screenshot the element, not the viewport: a stray scrollbar or a rounding
    // difference in viewport sizing would otherwise shift the output by a pixel
    // and make every regeneration a diff.
    await page.locator(".card").screenshot({ path: outPath, type: "png" });
  } finally {
    await browser.close();
  }
}

const out = join(repoRoot, "public", "rapidcam-og.png");
await buildOgCard(out);
console.log(`wrote ${out} (${OG_WIDTH}x${OG_HEIGHT})`);
