/**
 * The main layout's first steps, as a new user meets them.
 *
 * From the design review: after the first shape the workflow hint used to vanish,
 * leaving no map of what came next. Disabled actions looked like enabled ones. The
 * stock lived only under a collapsed section on the Toolpaths tab. And a selected
 * shape gave the Toolpaths tab no sign of what Add Toolpath would cut.
 */

import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function newProject(page: Page): Promise<void> {
  await page.locator(".welcome-card").filter({ hasText: /New Project/i }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

/** A canvas point in millimetres, in page pixels. */
async function toPx(page: Page, mm: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]) => {
    const app = (
      window as unknown as {
        __app: {
          view: { worldToScreen(p: { x: number; y: number }): { x: number; y: number } };
          canvas: HTMLElement;
        };
      }
    ).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

async function drawRectangle(page: Page): Promise<void> {
  await page.locator('button.tool-btn[data-tip^="Rectangle"]').click();
  const a = await toPx(page, [40, 40]);
  const b = await toPx(page, [140, 100]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

test("the next step stays after a shape, and Generate is dimmed until a toolpath exists", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  // A blank drawing gets the whole prompt.
  await expect(page.locator(".start-hint-title")).toBeVisible();

  await drawRectangle(page);

  // A shape with no toolpath keeps the one-line next step, and drops the rest.
  const step = page.locator(".start-hint.start-hint-next-only");
  await expect(step).toBeVisible();
  await expect(step.locator(".start-hint-next")).toContainText(/Toolpaths/);
  await expect(step.locator(".start-hint-title")).toBeHidden();

  // Until the first toolpath, Generate says it cannot run, and looks it.
  await page.locator('.rtab[data-tab="cam"]').click();
  const generate = page.locator("button.cam-gen-btn");
  await expect(generate).toBeDisabled();
  // Dimmed by losing its fill and gaining a dashed outline; the label keeps its colour.
  await expect
    .poll(() =>
      generate.evaluate((el) => {
        const s = getComputedStyle(el);
        return { border: s.borderTopStyle, fill: s.backgroundColor };
      }),
    )
    .toEqual({ border: "dashed", fill: "rgba(0, 0, 0, 0)" });
});

test("the Design tab shows the stock, and its link opens Project Settings", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  // New Project's default stock is 200 × 150 × 10 mm.
  await expect(page.locator(".design-stock-size")).toContainText("200 × 150 × 10 mm");

  // Project Settings starts collapsed on the Toolpaths tab; the link opens it.
  await expect(page.locator("#settingsbar")).toHaveClass(/collapsed/);
  await page.locator(".design-stock-link").click();
  await expect(page.locator('.rtab[data-tab="cam"]')).toHaveClass(/active/);
  await expect(page.locator("#settingsbar")).not.toHaveClass(/collapsed/);
});

test("the Toolpaths tab says what Add Toolpath will cut when shapes are picked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);
  await drawRectangle(page);

  // Select the shape the same way a pick does: the document's own flag.
  await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: { doc: { entities: { type: string; selected: boolean }[]; emitChange(): void } };
      }
    ).__app.doc;
    for (const e of doc.entities) if (e.type === "rectangle") e.selected = true;
    doc.emitChange();
  });

  await page.locator('.rtab[data-tab="cam"]').click();
  await expect(page.locator(".cam-selection-note")).toBeVisible();
  await expect(page.locator(".cam-selection-note")).toContainText("1 selected");
});
