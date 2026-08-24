/**
 * Reaching the entity a click cannot get to.
 *
 * Where a line crosses a circle, clicking there always takes the topmost and
 * repeat clicks do not step past it — so the one underneath is unreachable at
 * that point, and nothing on the canvas said so. Resting the cursor there now
 * opens a small list of everything under it, Fusion-style.
 *
 * This has to be an e2e test twice over: the picker is DOM positioned against a
 * live canvas, and the timing is half the design — it must NOT appear while the
 * cursor is travelling, only when it comes to rest.
 */
import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";

const DOC = JSON.stringify({
  version: 3,
  canvas: { width: 200, height: 160 },
  displayUnit: "mm",
  layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
  activeLayerId: "layer-0",
  entities: [
    {
      type: "circle",
      id: "circ",
      center: { x: 110, y: 80 },
      radius: 40,
      isConstruction: false,
      layerId: "layer-0",
    },
    // Drawn after the circle, so it is topmost and wins a plain click.
    {
      type: "line",
      id: "thru",
      a: { x: 40, y: 60 },
      b: { x: 160, y: 60 },
      isConstruction: false,
      layerId: "layer-0",
    },
  ],
  constraints: [],
  dimensions: [],
  variables: [],
  bindings: [],
  patterns: [],
  operations: [],
});

/**
 * Where the line crosses the circle's rim. Deliberately NOT a quadrant: a
 * circle's quadrants are pickable DOF points, so a click there goes down the
 * point-pick path and selects the circle whatever is on top of it — which is a
 * different behaviour, and not the one under test.
 */
const OVERLAP: [number, number] = [75.359, 60];

async function toPx(page: Page, mm: [number, number]) {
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
const sel = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { __app: { doc: { entities: { id: string; selected?: boolean }[] } } }
    ).__app.doc.entities
      .filter((e) => e.selected)
      .map((e) => e.id),
  );
const picker = (page: Page) => page.locator(".select-other");

test("a plain click still takes the topmost — the picker changes nothing about that", async ({
  page,
}) => {
  await openDoc(page, DOC);
  const p = await toPx(page, OVERLAP);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  expect(await sel(page)).toEqual(["thru"]);
});

test("resting on overlapping geometry offers the one underneath", async ({ page }) => {
  await openDoc(page, DOC);
  const p = await toPx(page, OVERLAP);
  await page.mouse.move(p.x, p.y);

  await expect(picker(page)).toBeVisible({ timeout: 3000 });
  const rows = picker(page).locator(".select-other-row");
  await expect(rows).toHaveCount(2);
  // Topmost first, which is the same order a click would have worked through.
  await expect(rows.first()).toContainText("Line");
  await expect(rows.nth(1)).toContainText("Circle");

  await rows.nth(1).click();
  // The circle — the entity a click at this point could never reach.
  expect(await sel(page)).toEqual(["circ"]);
  await expect(picker(page)).toHaveCount(0);
});

test("stays out of the way while the cursor is moving", async ({ page }) => {
  await openDoc(page, DOC);
  // Travel ACROSS the overlap without stopping. A picker that fired here would
  // pop up every time the cursor crossed an intersection.
  const from = await toPx(page, [20, 60]);
  const to = await toPx(page, [190, 60]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.move(to.x, to.y, { steps: 40 });
  await expect(picker(page)).toHaveCount(0);
});

test("never appears where there is only one thing to pick", async ({ page }) => {
  await openDoc(page, DOC);
  // On the line, 23mm clear of the circle's rim: one candidate, no choice.
  const p = await toPx(page, [50, 60]);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(900);
  await expect(picker(page)).toHaveCount(0);
});

test("goes away when the cursor leaves", async ({ page }) => {
  await openDoc(page, DOC);
  const p = await toPx(page, OVERLAP);
  await page.mouse.move(p.x, p.y);
  await expect(picker(page)).toBeVisible({ timeout: 3000 });
  const away = await toPx(page, [30, 140]);
  await page.mouse.move(away.x, away.y);
  await expect(picker(page)).toHaveCount(0);
});

test("only the select tool offers it — every other tool is mid-gesture", async ({ page }) => {
  await openDoc(page, DOC);
  await page.locator('button.tool-btn[data-tip^="Line"]').click();
  const p = await toPx(page, OVERLAP);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(900);
  await expect(picker(page)).toHaveCount(0);
});
