/**
 * A control is painted the colour of the thing it creates.
 *
 * `view/colors.ts` is a properly considered semantic palette — eight meanings
 * users learn by using the app — and until now every one of them stopped at the
 * edge of the canvas. The chrome around it was four greys and one blue that
 * meant six different things.
 *
 * Two mappings are exact and are the whole of this rule:
 *
 *   - a constraint badge is drawn in `--constraint-glyph`, so the buttons that
 *     create constraints carry it;
 *   - dimensions are drawn in `--dimension`, and are the only geometry in the
 *     app with a colour of their own, so Dimension is the only TOOL that takes
 *     one.
 *
 * That last point is the discipline, not an exception to it: every other tool
 * draws `--entity` geometry, so every other tool stays neutral. The rule is
 * "carry the meaning that already exists", which is why this spec also asserts
 * the negatives — the align buttons and an ordinary drawing tool must NOT be
 * tinted, or the rule has decayed into decoration.
 *
 * `test/paletteContrast.test.ts` holds the token values and their agreement
 * with the canvas palette. This holds what actually reaches the screen.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

const AA = 4.5;

/** Read a computed colour and its contrast against the first opaque backdrop. */
async function paint(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) return null;
    const chan = (v: number) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    const lum = (c: number[]) => 0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
    const parse = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
    const backdrop = (from: Element): number[] => {
      let e: Element | null = from;
      while (e) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.length < 4 || c[3] > 0.5) return c.slice(0, 3);
        e = e.parentElement;
      }
      return [30, 31, 36];
    };
    const fg = parse(getComputedStyle(el).color).slice(0, 3);
    const bg = backdrop(el);
    const hi = Math.max(lum(fg), lum(bg));
    const lo = Math.min(lum(fg), lum(bg));
    const token = (name: string) =>
      getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return {
      color: getComputedStyle(el).color,
      contrast: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      constraintToken: token("--constraint-glyph"),
      dimensionToken: token("--dimension"),
      disabled: (el as HTMLButtonElement).disabled ?? false,
    };
  }, selector);
}

/** "#ffd98a" -> "rgb(255, 217, 138)", so a token can be compared with a computed colour. */
function hexToRgb(hex: string): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const n = Number.parseInt(full, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

async function openExample(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const card = page.locator(".welcome-example-card", { hasText: "Mounting Plate + CAM" });
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

test("an applicable constraint button carries the constraint colour", async ({ page }) => {
  await openExample(page);

  // Constraints need a selection to be applicable at all; with none, no button
  // is shown.
  await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) e.selected = true;
    doc.emitChange();
  });

  const enabled = await page.evaluate(() => {
    const btns = [...document.querySelectorAll<HTMLButtonElement>("#constraintbar button.cbtn")];
    const live = btns.filter((b) => b.offsetWidth > 0);
    if (live.length) live[0].id = "e2e-live-constraint";
    return { total: btns.length, live: live.length };
  });

  // Control: the bar must exist and some button must be applicable, or the
  // assertion below is about a button that was never in the enabled state.
  expect(enabled.total, "no constraint bar found").toBeGreaterThan(5);
  expect(enabled.live, "no constraint is applicable to a whole-drawing selection").toBeGreaterThan(
    0,
  );

  const got = await paint(page, "#e2e-live-constraint");
  expect(got).not.toBeNull();
  expect(got!.disabled).toBe(false);
  expect(got!.color, "an applicable constraint button should be the constraint colour").toBe(
    hexToRgb(got!.constraintToken),
  );
  expect(got!.contrast, `constraint glyph is ${got!.contrast}:1`).toBeGreaterThanOrEqual(AA);
});

test("align buttons and ordinary drawing tools stay neutral", async ({ page }) => {
  await openExample(page);
  await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) e.selected = true;
    doc.emitChange();
  });

  // Align does not create constraints, so it must not borrow their colour.
  await page.evaluate(() => {
    const b = document.querySelector("#alignbar button.cbtn");
    if (b) b.id = "e2e-align";
  });
  const align = await paint(page, "#e2e-align");
  expect(align, "no align bar found").not.toBeNull();
  expect(align!.color, "an align button borrowed the constraint colour").not.toBe(
    hexToRgb(align!.constraintToken),
  );

  // And a tool that draws ordinary geometry is not tinted either.
  const line = await paint(page, '.tool-btn[data-tool="line"]');
  expect(line, "no line tool found").not.toBeNull();
  expect(line!.color).not.toBe(hexToRgb(line!.dimensionToken));
  expect(line!.color).not.toBe(hexToRgb(line!.constraintToken));
});

test("the Dimension tool carries the dimension colour", async ({ page }) => {
  await openExample(page);

  const dim = await paint(page, '.tool-btn[data-tool="dimension"]');
  expect(dim, "no dimension tool found — did data-tool go away?").not.toBeNull();
  expect(dim!.color, "the Dimension tool should be the colour dimensions are drawn in").toBe(
    hexToRgb(dim!.dimensionToken),
  );
  expect(dim!.contrast, `dimension tool icon is ${dim!.contrast}:1`).toBeGreaterThanOrEqual(AA);
});

test("with nothing selected the bar is one readable line, and no buttons", async ({ page }) => {
  await openExample(page);
  const shown = (ids: "all" | "none") =>
    page.evaluate((which) => {
      const doc = (window as any).__app.doc;
      doc.clearSelection();
      if (which === "all") for (const e of doc.entities) e.selected = true;
      doc.emitChange();
      // Real layout, not the `hidden` attribute: `display: inline-flex` on the
      // buttons outranks it unless the stylesheet says otherwise.
      return [
        ...document.querySelectorAll<HTMLElement>("#constraintbar .cbtn, #alignbar .cbtn"),
      ].filter((b) => b.offsetWidth > 0).length;
    }, ids);

  // Control: the same count does find buttons when something is selected.
  expect(await shown("all")).toBeGreaterThan(0);
  expect(await shown("none")).toBe(0);

  await expect(page.locator("#constraintbar .cb-hint")).toBeVisible();
  const hint = await paint(page, "#constraintbar .cb-hint");
  expect(hint!.contrast, `the hint is ${hint!.contrast}:1`).toBeGreaterThanOrEqual(AA);
});
