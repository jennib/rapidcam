/**
 * Dragging a rigid block moves it from the first pixels — no "dead zone" where
 * it sticks to its own reference points. Regression for the block-drag self-snap
 * bug (fixed in #139), driven through the real select tool and drag path.
 */
/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { expect, openDoc, test } from "./appFixture";
import type { Page } from "@playwright/test";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";

function design(): string {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  const a = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 110, y: 100 }));
  const b = doc.add(new LineEntity({ x: 110, y: 100 }, { x: 110, y: 110 }));
  doc.groups.push({
    id: "blk-1",
    name: "Block",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 105, y: 105 },
    angle: 0,
  });
  return JSON.stringify(serializeDoc(doc, "block-drag"));
}

async function screenPos(page: Page, mm: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

test("a block drag moves it from the first pixels (no dead zone)", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());

  // Grid off for an exact measurement; object snap stays ON so the fix is
  // exercised — the block's own reference points must not cancel its drag.
  await page.evaluate(() => {
    (window as any).__app.snapEngine.gridEnabled = false;
  });

  const start = await screenPos(page, [105, 100]); // on line A, inside the block
  const before = await page.evaluate(() => {
    const app = (window as any).__app;
    const g = app.doc.groups.find((g: any) => g.rigid === true);
    return { ox: g.origin.x, oy: g.origin.y, scale: app.view.scale };
  });

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 30, start.y, { steps: 6 });
  await page.mouse.up();

  const after = await page.evaluate(() => {
    const app = (window as any).__app;
    const g = app.doc.groups.find((g: any) => g.rigid === true);
    return { ox: g.origin.x, oy: g.origin.y };
  });

  expect(after.ox - before.ox).toBeCloseTo(30 / before.scale, 1);
  expect(after.oy - before.oy).toBeLessThan(0.001);
});
