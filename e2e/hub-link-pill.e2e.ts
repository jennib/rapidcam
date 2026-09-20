/**
 * The way out to rcamhub is a chrome pill, and it is actually PAINTED.
 *
 * It shipped as `<a class="btn">`, and every button rule in style.css is
 * written `button.btn` — so the anchor matched none of them and rendered with
 * the browser's default link paint: blue, underlined, in a toolbar where
 * nothing else is either. Nothing caught it, because a class that styles
 * nothing looks exactly like a class that styles something to any test that
 * only reads the DOM. So these assertions are about COMPUTED STYLE, which is
 * the only place that particular defect is visible.
 *
 * The specific numbers are deliberately loose — this is not a screenshot test
 * and the finish is allowed to be retuned. What it pins is that the rules
 * reach the element at all, that the shape is a pill, and that the label still
 * clears AA against the darkest band of the metal it sits on.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

/** Open the app on a real document, so the top bar is not behind the welcome. */
async function openApp(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const card = page.locator(".welcome-example-card", { hasText: "V-Carve Sign" });
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

test("the rcamhub link is a painted pill, not a default blue link", async ({ page }) => {
  await openApp(page);
  const link = page.locator(".hub-link");
  await expect(link).toHaveCount(1);

  const paint = await link.evaluate((a) => {
    const cs = getComputedStyle(a);
    const box = a.getBoundingClientRect();
    return {
      height: box.height,
      radius: Number.parseFloat(cs.borderTopLeftRadius),
      // A gradient is a background IMAGE; `backgroundColor` stays transparent.
      gradientStops: (cs.backgroundImage.match(/rgb/g) ?? []).length,
      decoration: cs.textDecorationLine,
      bevel: cs.boxShadow,
    };
  });

  // A pill: the corner radius is at least half the height, however tall the
  // responsive mode makes it.
  expect(paint.radius).toBeGreaterThanOrEqual(paint.height / 2);
  // The chrome: a multi-stop gradient, not a flat fill, and a bevel.
  expect(paint.gradientStops).toBeGreaterThanOrEqual(3);
  expect(paint.bevel).toContain("inset");
  // The default-link tell that started all this.
  expect(paint.decoration).toBe("none");
});

test("it carries rcamhub's own mark and wordmark, and says where it goes", async ({ page }) => {
  await openApp(page);
  const link = page.locator(".hub-link");

  // The mark is the hub's target logo: two concentric rings plus the ticks.
  const mark = link.locator("svg.hub-link-mark");
  await expect(mark).toHaveCount(1);
  expect(await mark.locator("circle").count()).toBe(2);
  const size = await mark.evaluate((s) => s.getBoundingClientRect().width);
  expect(size).toBeGreaterThan(12);

  // The inner ring is painted by a CLASS, because a `var()` in a presentation
  // attribute is not portable. If that rule stops matching, the ring falls
  // back to a black stroke against dark metal and the logo loses its middle.
  const inner = await mark
    .locator(".hub-mark-inner")
    .first()
    .evaluate((e) => getComputedStyle(e).stroke);
  expect(inner).not.toBe("rgb(0, 0, 0)");
  expect(inner).toBe(
    await page.evaluate(() => {
      const el = document.createElement("span");
      el.style.color = "var(--accent)";
      document.body.appendChild(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    }),
  );

  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await expect(link).toHaveAttribute("href", /rcamhub/);
  // Visible wordmark, and a name that mentions the new tab.
  expect((await link.innerText()).replace(/\s+/g, "")).toContain("rcamhub");
  await expect(page.getByRole("link", { name: /rcamhub/i })).toHaveCount(1);
});

test("its label clears AA against the darkest band of the metal", async ({ page }) => {
  await openApp(page);

  const ratios = await page.locator(".hub-link").evaluate((a) => {
    const chan = (v: number) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    const lum = (c: number[]) => 0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
    const px = (s: string) => (s.match(/[0-9.]+/g) ?? []).map(Number);
    // Every rgb() stop in the gradient; the worst case is the darkest one.
    const stops = (getComputedStyle(a).backgroundImage.match(/rgba?\([^)]+\)/g) ?? []).map(px);
    // No gradient at all is the failure this file exists for, so fall back to
    // the panel behind it rather than throwing — a probe that crashes reports
    // a TypeError where the control below would have named the cause.
    const darkest = stops.length
      ? stops.reduce((lo, c) => (lum(c) < lum(lo) ? c : lo), stops[0])
      : px(getComputedStyle(document.querySelector("#topbar")!).backgroundColor);
    const ratio = (c: number[]) => {
      const hi = Math.max(lum(c), lum(darkest));
      const lo = Math.min(lum(c), lum(darkest));
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const of = (sel: string) => ratio(px(getComputedStyle(a.querySelector(sel)!).color));
    return { stops: stops.length, word: ratio(px(getComputedStyle(a).color)), hub: of(".hub-link-hub"), mark: of(".hub-link-mark") };
  });

  // Control: reading zero stops would make every ratio below meaningless.
  expect(ratios.stops).toBeGreaterThanOrEqual(3);
  expect(ratios.word).toBeGreaterThanOrEqual(4.5);
  expect(ratios.hub).toBeGreaterThanOrEqual(4.5);
  // The mark is a graphic, so it answers to 3:1 rather than 4.5:1.
  expect(ratios.mark).toBeGreaterThanOrEqual(3);
});

test("it shrinks with the bar in the compact height modes", async ({ page }) => {
  await openApp(page);
  const seen: number[] = [];
  for (const height of [900, 820, 680, 560]) {
    await page.setViewportSize({ width: 1400, height });
    const fit = await page.locator(".hub-link").evaluate((a) => {
      const box = a.getBoundingClientRect();
      const bar = document.querySelector("#topbar")!.getBoundingClientRect();
      return { pill: box.height, bar: bar.height, inside: box.top >= bar.top - 0.5 && box.bottom <= bar.bottom + 0.5 };
    });
    expect(fit.inside, `the pill overflows the ${fit.bar}px top bar at ${height}px`).toBe(true);
    seen.push(fit.pill);
  }
  // Control: it really does resize, rather than fitting because the bar never
  // got shorter — each mode is strictly smaller than the one before.
  for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThan(seen[i - 1]);
});
