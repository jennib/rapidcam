/**
 * The interface-size setting, measured where it actually happens.
 *
 * `test/uiScale.test.ts` covers the stored value and the custom property.
 * Everything that makes the feature worth having is layout, which happy-dom
 * cannot see at all: whether the chrome grew, whether the DRAWING stayed put,
 * and whether the overlays that are positioned from viewport coordinates still
 * land where they belong once they carry a zoom.
 *
 * That last one is the reason this file is long. Three separate things broke
 * the first time, all from the same cause — `getBoundingClientRect()` reports
 * visual pixels, while `style.left` on a zoomed element is multiplied BY the
 * zoom:
 *
 *   - The View menu opened 122px to the right of the button that opened it
 *     (button at x=405, code wrote 405.359px, menu appeared at 527).
 *   - The Add Toolpath dialog was capped at `100vh - 24px` and came out 1075px
 *     tall in an 851px window, its Apply button below the bottom edge.
 *   - Dragging that dialog moved it faster than the cursor.
 *
 * None of those is visible to a unit test, and all three are invisible at
 * scale 1 — which is exactly why they need a spec that runs at more than one.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

type ScaleId = "normal" | "large" | "larger";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
}

/** The percentage each size shows in the menu — unique, unlike the labels. */
const PERCENT: Record<ScaleId, string> = { normal: "100%", large: "115%", larger: "130%" };

/**
 * Set the size by driving the View menu, the way a person does.
 *
 * Deliberately NOT `await import("/src/core/uiScale.ts")`: Vite serves
 * HMR-versioned URLs, so a module imported that way can be a different instance
 * from the app's, and it does not typecheck either. Clicking the menu also
 * tests the wiring — a setting the menu cannot reach is not a setting.
 *
 * Matched on the percentage rather than the label because "Large" is a
 * substring of "Larger", and Playwright's text matching is substring-based.
 */
async function setScale(page: Page, id: ScaleId): Promise<void> {
  await page.locator("#topbar button", { hasText: "View" }).click();
  await page.locator(".fmenu-item", { hasText: PERCENT[id] }).click();
  // One frame for the zoom to lay out and the canvas ResizeObserver to answer.
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
}

async function chrome(page: Page) {
  return page.evaluate(() => {
    const rect = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? el.getBoundingClientRect() : null;
    };
    const canvas = document.getElementById("scene") as HTMLCanvasElement;
    return {
      statusH: Math.round(rect("#statusbar")?.height ?? 0),
      paletteW: Math.round(rect("#toolpalette")?.width ?? 0),
      rightW: Math.round(rect("#right-panel")?.width ?? 0),
      topH: Math.round(rect("#topbar")?.height ?? 0),
      // The drawing's own zoom, which must not move.
      viewScale: (window as any).__app.view.scale as number,
      canvasBackingW: canvas.width,
      canvasCssW: Math.round(canvas.getBoundingClientRect().width),
    };
  });
}

test("the chrome grows with the setting and the drawing does not", async ({ page }) => {
  await newProject(page);

  await setScale(page, "normal");
  const at100 = await chrome(page);
  await setScale(page, "larger");
  const at130 = await chrome(page);

  // Control: the panels must really be measurable, or every comparison below
  // is 0 vs 0 and passes without meaning anything.
  expect(at100.statusH, "no status bar measured").toBeGreaterThan(0);
  expect(at100.paletteW, "no tool palette measured").toBeGreaterThan(0);

  for (const key of ["statusH", "paletteW", "rightW", "topH"] as const) {
    expect(at130[key], `${key} did not grow: ${at100[key]} -> ${at130[key]}`).toBeGreaterThan(
      at100[key],
    );
  }

  // The whole point of scaling the containers rather than the page: the drawing
  // is untouched. Browser zoom would have taken it along.
  expect(at130.viewScale, "the drawing's zoom moved").toBeCloseTo(at100.viewScale, 6);

  // And the canvas is still rendered 1:1 — no resampling, which is what a
  // counter-scaled canvas would have produced.
  expect(at130.canvasBackingW).toBe(at130.canvasCssW);
});

test("clicking the canvas still hits what it points at, at every size", async ({ page }) => {
  await newProject(page);

  for (const id of ["normal", "larger"] as ScaleId[]) {
    await setScale(page, id);

    const hit = await page.evaluate(() => {
      const app = (window as any).__app;
      // Bigger panels leave a smaller drawing area, and its lower edge may now be over
      // what is clicked: fit it, as a user would.
      app.fitView();
      // A point the app's own hit test agrees is on something.
      for (const e of app.doc.entities) {
        const b = e.bounds?.();
        if (!b) continue;
        const p = { x: (b.min.x + b.max.x) / 2, y: b.min.y };
        if (app.doc.hitTest(p, 1)) {
          const s = app.view.worldToScreen(p);
          const r = app.canvas.getBoundingClientRect();
          return { x: Math.round(r.left + s.x), y: Math.round(r.top + s.y) };
        }
      }
      return null;
    });
    expect(hit, "nothing hit-testable in a new project").not.toBeNull();
    const under = await page.evaluate((p) => document.elementFromPoint(p!.x, p!.y)?.id, hit);
    expect(under, "control: the click lands on the canvas").toBe("scene");

    await page.evaluate(() => {
      const app = (window as any).__app;
      app.doc.clearSelection();
      app.doc.emitChange();
    });
    await page.mouse.click(hit!.x, hit!.y);

    const selected = await page.evaluate(() => (window as any).__app.doc.selected.length);
    expect(selected, `a click at ${id} selected nothing — canvas mapping is off`).toBeGreaterThan(
      0,
    );
  }
});

test("a menu opens under its own button at every size", async ({ page }) => {
  await newProject(page);

  for (const id of ["normal", "large", "larger"] as ScaleId[]) {
    await setScale(page, id);
    await page.locator("#topbar button", { hasText: "View" }).click();

    const placement = await page.evaluate(() => {
      const btn = [...document.querySelectorAll("#topbar button")].find(
        (b) => b.textContent?.trim() === "View",
      );
      // The OPEN one: every menu bar keeps its own hidden dropdown in <body>,
      // so a bare querySelector returns whichever was created first.
      const dd = [...document.querySelectorAll(".fmenu-dropdown")].find(
        (d) => d.getBoundingClientRect().width > 0,
      );
      if (!btn || !dd) return null;
      const b = btn.getBoundingClientRect();
      const d = dd.getBoundingClientRect();
      return {
        dx: d.left - b.left,
        dy: d.top - b.bottom,
        onScreen: d.right <= window.innerWidth && d.bottom <= window.innerHeight,
      };
    });

    expect(placement, `the View menu did not open at ${id}`).not.toBeNull();
    expect(
      Math.abs(placement!.dx),
      `menu is ${placement!.dx}px off its button at ${id}`,
    ).toBeLessThan(2);
    expect(placement!.dy, `menu is ${placement!.dy}px below its button at ${id}`).toBeLessThan(12);
    expect(placement!.onScreen, `menu ran off screen at ${id}`).toBe(true);
    await page.keyboard.press("Escape");
  }
});

test("the toolpath dialog stays on screen at every size", async ({ page }) => {
  await newProject(page);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();

  for (const id of ["normal", "larger"] as ScaleId[]) {
    await setScale(page, id);
    await page.locator(".cam-add-btn", { hasText: "Add Toolpath" }).click();

    const dlg = page.locator(".tp-dialog");
    await expect(dlg).toBeVisible();

    const fit = await page.evaluate(() => {
      const d = document.querySelector(".tp-dialog")!.getBoundingClientRect();
      return {
        h: Math.round(d.height),
        bottom: Math.round(d.bottom),
        right: Math.round(d.right),
        vh: window.innerHeight,
        vw: window.innerWidth,
      };
    });

    expect(
      fit.bottom,
      `dialog runs ${fit.bottom - fit.vh}px below the window at ${id}`,
    ).toBeLessThanOrEqual(fit.vh);
    expect(fit.right, `dialog runs past the right edge at ${id}`).toBeLessThanOrEqual(fit.vw);

    // Apply is the control: a dialog can "fit" while its footer is clipped by
    // an inner scroller, and a commit button you cannot reach is the failure
    // this test is really about.
    await expect(dlg.getByRole("button", { name: "Apply" })).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).click();
  }
});

test("a CSS-sized dialog stays on screen at every size", async ({ page }) => {
  // The toolpath dialog above sets its own height in JS, which overrides the
  // stylesheet — so it does NOT exercise the `--vh` change. Mutation-testing
  // proved that: reverting `.tp-dialog`'s cap to raw `100vh` left that test
  // green. The Help dialog is capped at `88vh` in CSS and nothing else, so it
  // is what actually holds the viewport-unit fix.
  await newProject(page);
  await setScale(page, "larger");

  await page.keyboard.press("F1");
  const help = page.locator(".help-dialog");
  await expect(help).toBeVisible();

  const fit = await page.evaluate(() => {
    const d = document.querySelector(".help-dialog")!.getBoundingClientRect();
    return {
      h: Math.round(d.height),
      bottom: Math.round(d.bottom),
      right: Math.round(d.right),
      vh: window.innerHeight,
      vw: window.innerWidth,
    };
  });

  expect(
    fit.bottom,
    `the help dialog runs ${fit.bottom - fit.vh}px below the window at 130%`,
  ).toBeLessThanOrEqual(fit.vh);
  expect(fit.right, "the help dialog runs past the right edge at 130%").toBeLessThanOrEqual(fit.vw);
});

test("the chosen size survives a reload", async ({ page }) => {
  await newProject(page);
  await setScale(page, "larger");
  const before = await chrome(page);

  await page.reload();
  await waitForApp(page);

  const after = await chrome(page);
  expect(after.statusH, "the saved size was not restored on load").toBe(before.statusH);
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim(),
    ),
  ).toBe("1.3");
});
