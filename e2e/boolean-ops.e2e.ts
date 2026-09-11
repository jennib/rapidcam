/**
 * Union through the Edit menu, and what CAM sees afterwards (#245).
 *
 * `test/booleanOps.test.ts` drives `booleanSelected` directly and covers the
 * geometry thoroughly. What it cannot see is the chain a person uses: select,
 * open the menu, click the row, and have the operation actually run — nor that
 * the row is reachable rather than merely present in a layout array.
 *
 * Deliberately NO `await import("/src/...")` here. Vite serves an HMR-
 * invalidated module under a versioned URL, so a second import can hand back a
 * different class object and every `instanceof` inside it fails — the trap
 * recorded after an e2e built entities that way and quietly got an empty G-code
 * program. So this reads the document the app already holds and does its own
 * arithmetic. "What CAM machines afterwards" is asserted in
 * `test/booleanOps.test.ts`, where module identity is not a question.
 */
import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";

/** Two 100×100 squares overlapping in a 50×50 corner: union = 17500mm². */
function overlappingSquares(): string {
  const d = new CADDocument({ width: 300, height: 300 }, "mm");
  d.add(new RectEntity({ x: 30, y: 30 }, { x: 130, y: 130 }));
  d.add(new RectEntity({ x: 80, y: 80 }, { x: 180, y: 180 }));
  return JSON.stringify(serializeDoc(d, "overlap"));
}

/**
 * Areas of the closed, NON-construction shapes in the document — i.e. what a
 * toolpath would be built from.
 *
 * Shoelace in the page, over each entity's own `outlinePoints()`, rather than
 * importing `collectClosedLoops`. Same question, no second module instance.
 */
const machinableAreas = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const closed = doc.entities.filter((e: any) => {
      if (e.isConstruction || e.id === "__origin__") return false;
      return e.type === "rectangle" || e.type === "circle" || (e.type === "polyline" && e.closed);
    });
    return closed
      .map((e: any) => {
        const p: { x: number; y: number }[] = e.outlinePoints();
        let a = 0;
        for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
          a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
        }
        return Math.round(Math.abs(a / 2));
      })
      .sort((x: number, y: number) => x - y);
  });

const selectAllRects = (page: Page) =>
  page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.type === "rectangle";
    app.doc.emitChange();
  });

test("live: Union from the Edit menu leaves CAM one outline, not three", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, overlappingSquares());

  // CONTROL: two separate squares to begin with, so the single loop below is a
  // change and not the fixture having failed to load.
  expect(await machinableAreas(page)).toEqual([10000, 10000]);

  await selectAllRects(page);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const union = page.locator(".fmenu-dropdown .fmenu-item", { hasText: /^Union$/ });
  await expect(union).toBeVisible();
  await union.click();

  // One outline, and it is the UNION's area — not either input, and not both.
  await expect.poll(() => machinableAreas(page), { timeout: 5000 }).toEqual([17500]);

  const state = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const real = doc.entities.filter((e: { id: string }) => e.id !== "__origin__");
    return {
      kept: real.filter((e: { type: string }) => e.type === "rectangle").length,
      construction: real.filter((e: { isConstruction: boolean }) => e.isConstruction).length,
      selected: doc.selected.map((e: { type: string }) => e.type),
    };
  });

  // Non-destructive: both inputs are still there, as construction.
  expect(state.kept).toBe(2);
  expect(state.construction).toBe(2);
  // And the result is selected and ready to keep working on.
  expect(state.selected).toEqual(["polyline"]);
});

test("live: the menu says why when the selection holds nothing closed", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, overlappingSquares());

  // Turn both squares into construction so nothing closed is MACHINABLE, then
  // select them: the command is enabled (two entities) but has no work to do.
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) {
      if (e.type === "rectangle") {
        e.isConstruction = true;
        e.selected = true;
      }
    }
    app.doc.emitChange();
  });

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-dropdown .fmenu-item", { hasText: /^Union$/ }).click();

  // Speaks rather than doing nothing — the silent-refusal class this codebase
  // keeps paying for.
  await expect(page.locator(".status-item", { hasText: /closed shapes/i })).toBeVisible();
});
