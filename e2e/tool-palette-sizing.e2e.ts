/**
 * The tool palette keeps one button size at every window height, and wraps into
 * another column rather than shrinking or scrolling.
 *
 * What it used to do: `#toolpalette` is a flex COLUMN, and a flex item's
 * default `flex-shrink: 1` let the browser pay for an overflowing column out of
 * its children's heights. Measured in the running app, a `.tool-btn` specified
 * `height: 40px` rendered at 37.4px at a 1200px viewport, 27.5px at 950px and
 * 26px at 860px, while the 1px `.tool-sep` — the palette's only grouping cue —
 * collapsed to 0.66px and then to 0.
 *
 * Three `@media (max-height: …)` blocks then re-laid the palette out as a grid
 * at 850/700/580px, each with its own smaller button. Because grid items don't
 * shrink, those blocks were the only place the buttons were honest, which
 * produced the tell that made this unmistakable: making the window one pixel
 * SHORTER (851px → 850px) took every button from 26px to 36px.
 *
 * Both mechanisms are gone. The palette wraps, so it adds a column when it
 * needs one and every button is 40px at every height. That is what the sizes
 * below are: not a range to stay within, one number that must not move.
 *
 * This lives in e2e because it is a layout fact and nothing else can see it —
 * happy-dom performs no layout, so every `getBoundingClientRect()` there is
 * zero and a unit test would pass against the bug it is meant to catch.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";

/** What style.css declares, in the one rule that now applies at every height. */
const SPEC_BUTTON_PX = 40;
const SPEC_ICON_PX = 22;

/**
 * Heights spanning the three retired breakpoints (850, 700, 580) and the band
 * above them where the squash was worst. 851 and 850 are the pair that used to
 * differ by 10px across a single pixel of window.
 */
const HEIGHTS = [1200, 950, 860, 851, 850, 700, 600];

for (const height of HEIGHTS) {
  test(`tool buttons are ${SPEC_BUTTON_PX}px at a ${height}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height });
    await page.goto(APP_URL);
    await waitForApp(page);

    const buttons = page.locator("#toolpalette .tool-btn");
    await expect(buttons.first()).toBeVisible();

    // Control. Every size assertion below would pass vacuously against an
    // empty list, so prove there is a real palette before measuring it.
    const count = await buttons.count();
    expect(count, "the palette should have built a button per tool").toBeGreaterThan(10);

    // Every button, not a sample: shrink was distributed across the column, so
    // one button could sit at spec while its neighbours did not.
    for (let i = 0; i < count; i++) {
      const box = await buttons.nth(i).boundingBox();
      expect(box, `tool button ${i} should have a layout box`).not.toBeNull();
      expect(box?.height, `tool button ${i} is not ${SPEC_BUTTON_PX}px`).toBeCloseTo(
        SPEC_BUTTON_PX,
        0,
      );
    }

    // The icon is a second, independent witness: it is sized by its own rule,
    // and the retired media blocks used to shrink it to 20px, 18px and 17px.
    const iconBox = await buttons.first().locator("svg").boundingBox();
    expect(iconBox?.height, "the tool icon should not shrink either").toBeCloseTo(SPEC_ICON_PX, 0);

    // Group separators are what make the palette read as bands rather than one
    // undifferentiated run, and they were the first thing the shrink spent.
    const seps = page.locator("#toolpalette .tool-sep");
    const sepCount = await seps.count();
    expect(sepCount, "the palette should draw group separators").toBeGreaterThan(0);
    for (let i = 0; i < sepCount; i++) {
      const box = await seps.nth(i).boundingBox();
      expect(box?.height, `separator ${i} collapsed to nothing`).toBeGreaterThanOrEqual(1);
    }
  });
}

test("the palette wraps into another column instead of shrinking or scrolling", async ({
  page,
}) => {
  // A short window is what makes the palette wrap, and with flyouts it takes a
  // shorter window than it used to. 600 px is the shortest the app opens in
  // without its mobile warning, so this is the lowest height the test can use.
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(APP_URL);
  await waitForApp(page);

  const shape = await page.evaluate(() => {
    const p = document.getElementById("toolpalette");
    if (!p) return null;
    const btns = [...document.querySelectorAll<HTMLElement>(".tool-btn")];
    // Distinct left offsets = distinct columns.
    const columns = new Set(btns.map((b) => Math.round(b.getBoundingClientRect().left)));
    const right = p.getBoundingClientRect().right;
    return {
      columns: columns.size,
      scrollHeight: p.scrollHeight,
      clientHeight: p.clientHeight,
      scrollWidth: p.scrollWidth,
      clientWidth: p.clientWidth,
      // The widest button edge must stay inside the palette: a wrapping column
      // container that mis-computes its own width overflows silently, and the
      // extra column then sits on top of the canvas.
      overflowPx: Math.max(...btns.map((b) => b.getBoundingClientRect().right)) - right,
    };
  });

  expect(shape, "#toolpalette should exist").not.toBeNull();
  expect(shape?.columns, "the palette fits one column here, so it never wraps").toBeGreaterThan(1);
  expect(shape?.scrollHeight, "the palette should not scroll vertically").toBeLessThanOrEqual(
    shape?.clientHeight ?? 0,
  );
  expect(shape?.scrollWidth, "the palette should not scroll horizontally").toBeLessThanOrEqual(
    shape?.clientWidth ?? 0,
  );
  expect(shape?.overflowPx, "a wrapped column is overflowing the palette box").toBeLessThanOrEqual(
    0,
  );
});

test("a tool tooltip clears the palette rather than covering its other column", async ({
  page,
}) => {
  // 600 px, not 900: a flyout is one button, so the palette now has about half
  // the buttons it had. In Chromium it lays out in one column at 900 px, and the
  // control below fails there. 600 is the wrap test's height, where it has two.
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(APP_URL);
  await waitForApp(page);

  // The welcome screen is a modal <dialog>, so it swallows the hover below.
  // Unlike the sizing tests above — which only measure, and can measure
  // through it — this one needs a real pointer on a real button.
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);

  // Anchoring the tip to the BUTTON put it at x=54 with the palette's right
  // edge at x=97, i.e. on top of the second column's buttons.
  // Select is the first slot, so it is always in the palette's first column. A
  // flyout's button is not a candidate: it shows no tooltip (test/toolTooltips).
  const select = page.locator('#toolpalette .tool-btn[data-tool="select"]');

  // Control. The placement check below can only fail if there is a second
  // column for the tip to cover, and the hovered button sits left of it.
  const geometry = await page.evaluate(() => {
    const p = document.getElementById("toolpalette");
    const btn = document.querySelector<HTMLElement>('#toolpalette .tool-btn[data-tool="select"]');
    if (!p || !btn) return null;
    const btns = [...p.querySelectorAll<HTMLElement>(".tool-btn")];
    return {
      columns: new Set(btns.map((b) => Math.round(b.getBoundingClientRect().left))).size,
      buttonRight: btn.getBoundingClientRect().right,
      paletteRight: p.getBoundingClientRect().right,
    };
  });
  expect(geometry, "#toolpalette and the select button should exist").not.toBeNull();
  expect(
    geometry?.columns,
    "the palette has one column here, so there is nothing to cover",
  ).toBeGreaterThan(1);
  expect(
    geometry?.buttonRight,
    "select is in the last column, so the tip could not land on another one",
  ).toBeLessThan(geometry?.paletteRight ?? 0);

  await select.hover();

  const tip = page.locator(".ui-tooltip");
  await expect(tip).toBeVisible();

  const placement = await page.evaluate(() => {
    const t = document.querySelector(".ui-tooltip");
    const p = document.getElementById("toolpalette");
    if (!t || !p) return null;
    return {
      tipLeft: t.getBoundingClientRect().left,
      paletteRight: p.getBoundingClientRect().right,
    };
  });

  expect(placement).not.toBeNull();
  expect(
    placement?.tipLeft,
    "the tooltip is sitting on top of the palette instead of beside it",
  ).toBeGreaterThanOrEqual(placement?.paletteRight ?? 0);
});
